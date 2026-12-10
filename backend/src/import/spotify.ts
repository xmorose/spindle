import type { Database } from "better-sqlite3";
import { matchKey, normTitle, normArtist, fuzzyTitleKey, isVersion } from "./normalize.js";

export interface SpotifyPlay { ts: string; ms_played: number; track: string | null; artist: string | null; album: string | null; uri: string | null; }
export interface NavTrack { id: string; title: string; artist: string; duration: number; path?: string; }
export interface ImportEvent { played_at: number; nd_track_id: string; }
export interface Agg { artist: string; title: string; plays: number; }
export interface NavIndex { byKey: Map<string, NavTrack>; byTitle: Map<string, NavTrack[]>; byFuzzyTitle: Map<string, NavTrack[]>; }
export interface ImportReport {
  totalRecords: number;
  nonMusic: number;
  tooShort: number;
  counted: number;
  matched: number;
  matchedExact: number;
  matchedByTitle: number;
  unmatched: number;
  events: ImportEvent[];
  matchedAgg: Agg[];
  byTitleAgg: Agg[];
  unmatchedAgg: Agg[];
  firstTs: number | null;
  lastTs: number | null;
  matchedSeconds: number;
}

export function playedAt(ts: string): number { return Math.floor(Date.parse(ts) / 1000); }

export function loadNavTracks(db: Database, withPath = false): NavTrack[] {
  const cols = (db.prepare("PRAGMA table_info(media_file)").all() as { name: string }[]).map((c) => c.name);
  const subtitle = cols.includes("tags") ? "COALESCE(json_extract(tags,'$.subtitle[0].value'),'')" : "''";
  const rows = db.prepare(`SELECT id, title, artist, duration${withPath ? ", path" : ""}, ${subtitle} AS subtitle FROM media_file`)
    .all() as (NavTrack & { subtitle: string })[];
  return rows.map(({ subtitle: sub, ...t }) => (sub && isVersion(sub) ? { ...t, title: `${t.title} (${sub})` } : t));
}

function firstArtist(s: string): string { return s.split(",")[0]; }

function artistForms(s: string): Set<string> {
  const forms = new Set([normArtist(s), normArtist(firstArtist(s))]);
  for (const part of s.split(/[,;•&]+|\sfeat\.?\s|\sft\.?\s|\swith\s/i)) {
    const a = normArtist(part);
    if (a) forms.add(a);
  }
  forms.delete("");
  return forms;
}

function featForms(title: string): Set<string> {
  const forms = new Set<string>();
  const re = /[([]\s*(?:feat|ft|featuring|with)\.?\s+([^)\]]+)[)\]]|\s(?:feat|ft|featuring)\.?\s+(.+?)(?=\s-\s|[([]|$)/gi;
  for (const m of title.matchAll(re)) for (const a of artistForms(m[1] ?? m[2])) forms.add(a);
  return forms;
}

export function buildIndex(tracks: NavTrack[]): NavIndex {
  const byKey = new Map<string, NavTrack>();
  const byTitle = new Map<string, NavTrack[]>();
  const byFuzzyTitle = new Map<string, NavTrack[]>();
  const add = (map: Map<string, NavTrack[]>, tk: string, t: NavTrack) => {
    if (!tk) return;
    const arr = map.get(tk) ?? [];
    if (!arr.some((x) => x.id === t.id)) arr.push(t);
    map.set(tk, arr);
  };
  for (const t of tracks) {
    const artists = artistForms(t.artist);
    const nt = normTitle(t.title);
    const titles = new Set([nt]);
    for (const a of artists) if (a && nt.startsWith(a + " ")) titles.add(nt.slice(a.length + 1));
    for (const tt of titles) {
      for (const a of artists) {
        const k = `${a} ${tt}`;
        if (!byKey.has(k)) byKey.set(k, t);
      }
      add(byTitle, tt, t);
      add(byFuzzyTitle, fuzzyTitleKey(tt), t);
    }
  }
  for (const t of tracks) {
    const nt = normTitle(t.title);
    for (const a of featForms(t.title)) {
      const k = `${a} ${nt}`;
      if (!byKey.has(k)) byKey.set(k, t);
    }
  }
  for (const t of tracks) {
    const nt = normTitle(t.title);
    if (nt && !byKey.has(nt)) byKey.set(nt, t);
  }
  return { byKey, byTitle, byFuzzyTitle };
}

export type MatchTier = "exact" | "title" | "fuzzy";

export function matchDetailed(index: NavIndex, artist: string, title: string): { track: NavTrack; tier: MatchTier } | null {
  const exact = index.byKey.get(matchKey(artist, title));
  if (exact) return { track: exact, tier: "exact" };
  const cands = index.byTitle.get(normTitle(title));
  if (cands && cands.length === 1) return { track: cands[0], tier: "title" };
  const fk = fuzzyTitleKey(title);
  if (!fk) return null;
  const fuzzy = index.byFuzzyTitle.get(fk);
  if (!fuzzy) return null;
  const wanted = artistForms(artist);
  const hit = fuzzy.find((t) => {
    for (const a of [...artistForms(t.artist), ...featForms(t.title)]) if (wanted.has(a)) return true;
    return false;
  });
  return hit ? { track: hit, tier: "fuzzy" } : null;
}

export function matchOne(index: NavIndex, artist: string, title: string): NavTrack | null {
  return matchDetailed(index, artist, title)?.track ?? null;
}

export interface PlaylistMatch { matchedPaths: string[]; matched: number; total: number; unmatched: { artist: string; title: string }[]; }

export function matchPlaylist(items: { artist: string; title: string }[], index: NavIndex): PlaylistMatch {
  const matchedPaths: string[] = [];
  const unmatched: { artist: string; title: string }[] = [];
  for (const it of items) {
    const nav = matchOne(index, it.artist, it.title);
    if (nav?.path) matchedPaths.push(nav.path);
    else unmatched.push(it);
  }
  return { matchedPaths, matched: matchedPaths.length, total: items.length, unmatched };
}

export function classify(plays: SpotifyPlay[], index: NavIndex, thresholdMs: number): ImportReport {
  const r: ImportReport = { totalRecords: 0, nonMusic: 0, tooShort: 0, counted: 0, matched: 0, matchedExact: 0, matchedByTitle: 0, unmatched: 0,
    events: [], matchedAgg: [], byTitleAgg: [], unmatchedAgg: [], firstTs: null, lastTs: null, matchedSeconds: 0 };
  const matchedMap = new Map<string, Agg>();
  const byTitleMap = new Map<string, Agg>();
  const unmatchedMap = new Map<string, Agg>();

  const bump = (map: Map<string, Agg>, key: string, artist: string, title: string) => {
    const a = map.get(key) ?? { artist, title, plays: 0 };
    a.plays++; map.set(key, a);
  };
  const record = (nav: NavTrack, ts: string) => {
    const at = playedAt(ts);
    r.events.push({ played_at: at, nd_track_id: nav.id });
    r.matchedSeconds += nav.duration;
    if (r.firstTs === null || at < r.firstTs) r.firstTs = at;
    if (r.lastTs === null || at > r.lastTs) r.lastTs = at;
  };

  for (const p of plays) {
    r.totalRecords++;
    if (!p.track || !p.artist) { r.nonMusic++; continue; }
    if (p.ms_played < thresholdMs) { r.tooShort++; continue; }
    r.counted++;
    const key = matchKey(p.artist, p.track);
    const hit = matchDetailed(index, p.artist, p.track);
    if (!hit) {
      r.unmatched++;
      bump(unmatchedMap, key, p.artist, p.track);
      continue;
    }
    r.matched++;
    record(hit.track, p.ts);
    bump(matchedMap, key, p.artist, p.track);
    if (hit.tier === "exact") {
      r.matchedExact++;
    } else {
      r.matchedByTitle++;
      bump(byTitleMap, key, p.artist, p.track);
    }
  }

  const desc = (m: Map<string, Agg>) => [...m.values()].sort((a, b) => b.plays - a.plays);
  r.matchedAgg = desc(matchedMap);
  r.byTitleAgg = desc(byTitleMap);
  r.unmatchedAgg = desc(unmatchedMap);
  return r;
}
