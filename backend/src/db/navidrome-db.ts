import Database from "better-sqlite3";
import type { Database as DB, Statement } from "better-sqlite3";
import { canonicalId } from "./id-heal.js";

const ID_CHUNK = 500;
const IDLE_CLOSE_MS = 1000;

export interface ArtistRef {
  id: string;
  name: string;
}

export interface TrackMeta {
  id: string;
  title: string;
  artist: string;
  artistName: string;
  artistId: string;
  artists: ArtistRef[];
  album: string;
  albumId: string;
  duration: number;
  genre: string;
  hasCoverArt: boolean;
}

interface CoverSql {
  select: string;
  join: string;
}

export interface BaselineRow {
  user: string;
  nd_track_id: string;
  play_count: number;
}

export class NavidromeReader {
  private readonly path: string | null;
  private conn: DB | null;
  private idleTimer: NodeJS.Timeout | null = null;
  private readonly metaStmts = new Map<number, Statement>();
  /** ARTIST_IMAGES=true: offer Navidrome's artist images next to album covers. */
  artistImages = false;
  private coverSqlCache: CoverSql | null = null;

  constructor(source: string | DB) {
    this.path = typeof source === "string" ? source : null;
    this.conn = typeof source === "string" ? null : source;
    if (this.path) this.db();
  }

  private db(): DB {
    if (!this.path) return this.conn!;
    this.conn ??= new Database(this.path, { readonly: true, fileMustExist: true });
    this.idleTimer ??= setTimeout(() => this.release(), IDLE_CLOSE_MS).unref();
    this.idleTimer.refresh();
    return this.conn;
  }

  private release(): void {
    this.idleTimer = null;
    this.metaStmts.clear();
    this.coverSqlCache = null;
    this.conn?.close();
    this.conn = null;
  }

  private coverSql(): CoverSql {
    if (this.coverSqlCache) return this.coverSqlCache;
    const cols = (table: string): string[] => {
      try {
        return (this.db().prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
      } catch {
        return [];
      }
    };
    const conds = ["mf.has_cover_art=1"];
    const joins: string[] = [];
    const ia = cols("item_artwork");
    if (ia.includes("item_kind") && ia.includes("hash")) {
      conds.push("EXISTS (SELECT 1 FROM item_artwork ia WHERE ia.item_kind='al' AND ia.item_id=mf.album_id AND ia.hash<>'')");
    } else {
      if (cols("media_file").includes("folder_id") && cols("folder").includes("image_files")) {
        joins.push("LEFT JOIN folder cf ON cf.id=mf.folder_id");
        conds.push("COALESCE(cf.image_files,'[]') NOT IN ('','[]')");
      }
      const al = cols("album").filter((c) => c === "image_files" || c === "embed_art_path");
      if (al.length) {
        joins.push("LEFT JOIN album cal ON cal.id=mf.album_id");
        for (const c of al) conds.push(`COALESCE(cal.${c},'')<>''`);
      }
    }
    this.coverSqlCache = {
      select: conds.length > 1 ? `(${conds.join(" OR ")}) AS has_cover_art` : "mf.has_cover_art",
      join: joins.map((j) => ` ${j}`).join(""),
    };
    return this.coverSqlCache;
  }

  // Artists for which Navidrome has its own image (artist.jpg, or fetched from an agent such as
  // Deezer or Last.fm). Navidrome 0.64+ records resolved artwork in item_artwork; an empty hash
  // means nothing was found. Older schemas have no such table, so the set stays empty.
  // Off unless ARTIST_IMAGES=true, so by default artists keep showing album covers.
  artistsWithImage(ids: string[]): Set<string> {
    const out = new Set<string>();
    if (!this.artistImages || !ids.length) return out;
    try {
      for (let i = 0; i < ids.length; i += 500) {
        const chunk = ids.slice(i, i + 500);
        const rows = this.db()
          .prepare(`SELECT item_id FROM item_artwork WHERE item_kind='ar' AND hash<>'' AND item_id IN (${chunk.map(() => "?").join(",")})`)
          .all(...chunk) as { item_id: string }[];
        for (const r of rows) out.add(r.item_id);
      }
    } catch {
      // no item_artwork table (Navidrome < 0.64)
    }
    return out;
  }

  private artistsForTracks(ids: string[]): Map<string, ArtistRef[]> {
    const out = new Map<string, ArtistRef[]>();
    try {
      for (let i = 0; i < ids.length; i += ID_CHUNK) {
        const chunk = ids.slice(i, i + ID_CHUNK);
        const rows = this.db()
          .prepare(
            `SELECT mfa.media_file_id AS track_id, a.id AS id, a.name AS name
             FROM media_file_artists mfa JOIN artist a ON a.id=mfa.artist_id
             WHERE mfa.role='artist' AND mfa.media_file_id IN (${chunk.map(() => "?").join(",")})
             ORDER BY mfa.rowid`,
          )
          .all(...chunk) as { track_id: string; id: string; name: string }[];
        for (const r of rows) {
          const list = out.get(r.track_id) ?? [];
          if (!list.some((x) => x.id === r.id)) list.push({ id: r.id, name: r.name });
          out.set(r.track_id, list);
        }
      }
    } catch {}
    return out;
  }

  private mapTrackRows(rows: any[]): TrackMeta[] {
    const credited = this.artistsForTracks(rows.map((r) => r.id));
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      artist: r.artist,
      artistName: r.artist_name ?? r.artist,
      artistId: r.artist_id,
      artists: credited.get(r.id) ?? [{ id: r.artist_id, name: r.artist_name ?? r.artist }],
      album: r.album,
      albumId: r.album_id,
      duration: r.duration,
      genre: r.genre ?? "",
      hasCoverArt: !!r.has_cover_art,
    }));
  }

  private metaStmt(count: number): Statement {
    const cached = this.metaStmts.get(count);
    if (cached) return cached;
    const stmt = this.db().prepare(
      `SELECT mf.id,mf.title,mf.artist,mf.artist_id,mf.album,mf.album_id,mf.duration,COALESCE(json_extract(mf.tags,'$.genre[0].value'),'') AS genre,${this.coverSql().select},
              COALESCE(a.name, mf.artist) AS artist_name
       FROM media_file mf LEFT JOIN artist a ON a.id=mf.artist_id${this.coverSql().join}
       WHERE mf.id IN (${new Array(count).fill("?").join(",")})`,
    );
    this.metaStmts.set(count, stmt);
    return stmt;
  }

  tracksById(ids: string[]): Map<string, TrackMeta> {
    const result = new Map<string, TrackMeta>();
    for (let i = 0; i < ids.length; i += ID_CHUNK) {
      const chunk = ids.slice(i, i + ID_CHUNK);
      const rows = this.metaStmt(chunk.length).all(...chunk) as any[];
      for (const m of this.mapTrackRows(rows)) result.set(m.id, m);
    }
    return result;
  }

  albumTrackMetas(albumId: string): TrackMeta[] {
    const rows = this.db()
      .prepare(
        `SELECT mf.id,mf.title,mf.artist,mf.artist_id,mf.album,mf.album_id,mf.duration,COALESCE(json_extract(mf.tags,'$.genre[0].value'),'') AS genre,${this.coverSql().select},
                COALESCE(a.name, mf.artist) AS artist_name
         FROM media_file mf LEFT JOIN artist a ON a.id=mf.artist_id${this.coverSql().join}
         WHERE mf.album_id=? ORDER BY mf.disc_number, mf.track_number, mf.title`,
      )
      .all(albumId) as any[];
    return this.mapTrackRows(rows);
  }

  artistTrackMetas(artistId: string): TrackMeta[] {
    const rows = this.db()
      .prepare(
        `SELECT mf.id,mf.title,mf.artist,mf.artist_id,mf.album,mf.album_id,mf.duration,COALESCE(json_extract(mf.tags,'$.genre[0].value'),'') AS genre,${this.coverSql().select},
                COALESCE(a.name, mf.artist) AS artist_name
         FROM media_file mf LEFT JOIN artist a ON a.id=mf.artist_id${this.coverSql().join}
         WHERE (mf.artist_id=? OR mf.id IN (SELECT media_file_id FROM media_file_artists WHERE artist_id=? AND role='artist')) ORDER BY mf.album, mf.disc_number, mf.track_number, mf.title`,
      )
      .all(artistId, artistId) as any[];
    return this.mapTrackRows(rows);
  }

  albumTracks(albumId: string): { id: string; title: string; artist: string; duration: number; hasCover: boolean }[] {
    const rows = this.db()
      .prepare(
        `SELECT mf.id,mf.title,mf.artist,mf.duration,${this.coverSql().select}
         FROM media_file mf${this.coverSql().join} WHERE mf.album_id=? ORDER BY mf.disc_number, mf.track_number, mf.title`,
      )
      .all(albumId) as any[];
    return rows.map((r) => ({
      id: r.id, title: r.title, artist: r.artist, duration: r.duration, hasCover: !!r.has_cover_art,
    }));
  }

  search(q: string, perKind: number): {
    artists: { id: string; name: string }[];
    albums: { id: string; name: string; artist: string; artistId: string }[];
    tracks: { id: string; title: string; artist: string; artistId: string; artists: ArtistRef[]; hasCoverArt: boolean }[];
  } {
    const like = `%${q.replace(/[\\%_]/g, (m) => "\\" + m)}%`;
    const artists = this.db()
      .prepare("SELECT id, name FROM artist WHERE name<>'' AND name LIKE ? ESCAPE '\\' ORDER BY name LIMIT ?")
      .all(like, perKind) as { id: string; name: string }[];
    const albums = this.db()
      .prepare("SELECT DISTINCT album_id AS id, album AS name, artist, artist_id AS artistId FROM media_file WHERE album<>'' AND album LIKE ? ESCAPE '\\' ORDER BY album LIMIT ?")
      .all(like, perKind) as { id: string; name: string; artist: string; artistId: string }[];
    const trackRows = this.db()
      .prepare(`SELECT mf.id, mf.title, mf.artist, mf.artist_id, ${this.coverSql().select} FROM media_file mf${this.coverSql().join} WHERE mf.title LIKE ? ESCAPE '\\' ORDER BY mf.title LIMIT ?`)
      .all(like, perKind) as any[];
    const credited = this.artistsForTracks(trackRows.map((r) => r.id));
    const tracks = trackRows.map((r) => ({
      id: r.id, title: r.title, artist: r.artist, artistId: r.artist_id,
      artists: credited.get(r.id) ?? [{ id: r.artist_id, name: r.artist }], hasCoverArt: !!r.has_cover_art,
    }));
    return { artists, albums, tracks };
  }

  existingIds(ids: string[]): Set<string> {
    const found = new Set<string>();
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      const rows = this.db()
        .prepare(`SELECT id FROM media_file WHERE id IN (${chunk.map(() => "?").join(",")})`)
        .all(...chunk) as { id: string }[];
      for (const r of rows) found.add(r.id);
    }
    return found;
  }

  idsMigrated(): boolean {
    try {
      const applied = this.db()
        .prepare("SELECT 1 AS ok FROM goose_db_version WHERE version_id=? AND is_applied=1")
        .get(20260720015443) as { ok: number } | undefined;
      if (applied) return true;
    } catch {}
    const rows = this.db().prepare("SELECT id FROM media_file").all() as { id: string }[];
    return rows.length > 0 && !rows.some((r) => canonicalId(r.id) !== r.id);
  }

  baselinePlayCounts(): BaselineRow[] {
    return this.db()
      .prepare(
        `SELECT u.user_name AS user, a.item_id AS nd_track_id, a.play_count AS play_count
         FROM annotation a
         JOIN user u ON u.id = a.user_id
         WHERE a.item_type='media_file' AND a.play_count > 0`,
      )
      .all() as BaselineRow[];
  }

  static empty(): NavidromeReader {
    const db = new Database(":memory:");
    db.exec(`
      CREATE TABLE IF NOT EXISTS media_file (
        id TEXT PRIMARY KEY, title TEXT, album TEXT, artist TEXT,
        artist_id TEXT, album_artist TEXT, album_id TEXT,
        has_cover_art INTEGER DEFAULT 0, duration REAL DEFAULT 0,
        tags TEXT DEFAULT '{}', year INTEGER DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS artist (id TEXT PRIMARY KEY, name TEXT);
      CREATE TABLE IF NOT EXISTS media_file_artists (
        media_file_id TEXT, artist_id TEXT, role TEXT DEFAULT '', sub_role TEXT DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS annotation (
        user_id TEXT, item_id TEXT, item_type TEXT,
        play_count INTEGER DEFAULT 0, play_date TEXT
      );
      CREATE TABLE IF NOT EXISTS user (id TEXT PRIMARY KEY, user_name TEXT);
    `);
    return new NavidromeReader(db);
  }
}
