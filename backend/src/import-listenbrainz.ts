import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { buildIndex, classify } from "./import/spotify.js";
import type { NavTrack, SpotifyPlay } from "./import/spotify.js";
import { matchKey } from "./import/normalize.js";
import { openStatsDb } from "./db/stats-db.js";
import { EventStore } from "./events/store.js";

interface Listen {
  listened_at?: number;
  track_metadata?: {
    artist_name?: string;
    track_name?: string;
    release_name?: string;
  };
}

function readSources(path: string): string[] {
  if (path.toLowerCase().endsWith(".zip")) {
    throw new Error("Unzip the export first and pass the folder.");
  }

  if (statSync(path).isDirectory()) {
    const root = existsSync(join(path, "listens")) ? join(path, "listens") : path;
    return readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => readFileSync(join(root, f), "utf8"));
  }

  return [readFileSync(path, "utf8")];
}

function parseListens(text: string): Listen[] {
  const body = text.trimStart();
  if (body.startsWith("[")) return JSON.parse(body) as Listen[];
  return body
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as Listen);
}

function loadListenBrainz(path: string): { plays: SpotifyPlay[]; skipped: number } {
  const plays: SpotifyPlay[] = [];
  let skipped = 0;

  for (const text of readSources(path)) {
    for (const listen of parseListens(text)) {
      const at = Number(listen.listened_at);
      if (!Number.isFinite(at)) {
        skipped++;
        continue;
      }
      const meta = listen.track_metadata ?? {};
      plays.push({
        ts: new Date(Math.floor(at) * 1000).toISOString(),
        ms_played: 240000,
        track: meta.track_name || null,
        artist: meta.artist_name || null,
        album: meta.release_name || null,
        uri: null,
      });
    }
  }

  return { plays, skipped };
}

function parseArgs(argv: string[]) {
  return {
    input: argv.slice(2).find((a) => !a.startsWith("--")) ?? "",
    commit: argv.includes("--commit"),
    missingFile: argv.find((a) => a.startsWith("--missing-file="))?.slice(15) ?? null,
    user: process.env.DEFAULT_USER ?? "",
    navidrome: process.env.NAVIDROME_DB_PATH ?? "",
    stats: process.env.STATS_DB_PATH ?? "",
  };
}

async function main() {
  const cfg = parseArgs(process.argv);

  if (!cfg.input) {
    console.error(
      "Usage: import-listenbrainz <export-folder|listens.json> [--commit] [--missing-file=<path.csv>]"
    );
    process.exit(1);
  }

  if (!cfg.user) {
    console.error("Error: DEFAULT_USER env var required.");
    process.exit(1);
  }

  if (!cfg.navidrome) {
    console.error("Error: NAVIDROME_DB_PATH env var required.");
    process.exit(1);
  }

  if (cfg.commit && !cfg.stats) {
    console.error("Error: STATS_DB_PATH env var required for --commit.");
    process.exit(1);
  }

  console.log("Loading ListenBrainz export...");

  const { plays, skipped } = loadListenBrainz(cfg.input);

  console.log(`Loaded ${plays.length} ListenBrainz listens`);
  if (skipped > 0) {
    console.log(`Skipped ${skipped} ${skipped === 1 ? "entry" : "entries"} without a timestamp`);
  }

  console.log("Opening Navidrome database...");

  const navDb = new Database(cfg.navidrome, {
    readonly: true,
    fileMustExist: true,
  });

  const tracks = navDb
    .prepare("SELECT id, title, artist, duration FROM media_file")
    .all() as NavTrack[];

  navDb.close();

  console.log(`Loaded ${tracks.length} Navidrome tracks`);

  console.log("Matching ListenBrainz listens...");

  const report = classify(plays, buildIndex(tracks), 30000);

  console.log("");
  console.log("Import summary:");
  console.log(`  Counted: ${report.counted}`);
  console.log(`  Matched: ${report.matched}`);
  console.log(`  Exact: ${report.matchedExact}`);
  console.log(`  Title only: ${report.matchedByTitle}`);
  console.log(`  Missing: ${report.unmatched}`);

  if (cfg.missingFile) {
    const escape = (s: string) => `"${s.replace(/"/g, '""')}"`;

    const unmatched = new Set(
      report.unmatchedAgg.map((t) => matchKey(t.artist, t.title))
    );

    const missingRows = plays.filter(
      (p) => p.artist && p.track && unmatched.has(matchKey(p.artist, p.track))
    );

    const csv = [
      "date,artist,title,album",
      ...missingRows.map((p) =>
        [escape(p.ts), escape(p.artist!), escape(p.track!), escape(p.album ?? "")].join(",")
      ),
    ].join("\n");

    writeFileSync(cfg.missingFile, csv + "\n", "utf8");

    console.log(`Wrote ${missingRows.length} missing plays to ${cfg.missingFile}`);
  }

  if (!cfg.commit) {
    console.log("");
    console.log("DRY RUN - rerun with --commit to import");
    return;
  }

  console.log("Writing events...");

  const statsDb = openStatsDb(cfg.stats);
  const store = new EventStore(statsDb);
  const inserted = store.insertImport(report.events, cfg.user);

  console.log(`Inserted ${inserted}, skipped ${report.events.length - inserted} duplicates`);

  statsDb.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
