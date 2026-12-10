import type { Database } from "better-sqlite3";

export interface LiveEvent {
  played_at: number;
  user: string;
  nd_track_id: string;
}

export class EventStore {
  constructor(private readonly db: Database) {}

  insertLive(e: LiveEvent): boolean {
    const exists = this.db
      .prepare(
        "SELECT 1 FROM play_events WHERE source='live' AND user=? AND nd_track_id=? AND played_at=? LIMIT 1",
      )
      .get(e.user, e.nd_track_id, e.played_at);
    if (exists) return false;
    this.db
      .prepare(
        "INSERT INTO play_events (played_at,user,nd_track_id,source) VALUES (?,?,?,'live')",
      )
      .run(e.played_at, e.user, e.nd_track_id);
    return true;
  }

  insertImport(events: { played_at: number; nd_track_id: string }[], user: string): number {
    const exists = this.db.prepare("SELECT 1 FROM play_events WHERE source='import' AND user=? AND nd_track_id=? AND played_at=? LIMIT 1");
    const ins = this.db.prepare("INSERT INTO play_events (played_at,user,nd_track_id,source) VALUES (?,?,?,'import')");
    const run = this.db.transaction((evs: { played_at: number; nd_track_id: string }[]) => {
      let n = 0;
      for (const e of evs) {
        if (!exists.get(user, e.nd_track_id, e.played_at)) {
          ins.run(e.played_at, user, e.nd_track_id);
          n++;
        }
      }
      return n;
    });
    return run(events);
  }

  replaceImport(events: { played_at: number; nd_track_id: string }[], user: string, playedAts: number[]): { removed: number; inserted: number } {
    const del = this.db.prepare("DELETE FROM play_events WHERE source='import' AND user=? AND played_at=?");
    return this.db.transaction(() => {
      let removed = 0;
      for (const at of new Set(playedAts)) removed += del.run(user, at).changes;
      return { removed, inserted: this.insertImport(events, user) };
    })();
  }

  count(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM play_events").get() as { n: number }).n;
  }

  hasBaseline(): boolean {
    const row = this.db
      .prepare("SELECT 1 FROM play_events WHERE source='baseline' LIMIT 1")
      .get();
    return !!row;
  }

  users(): string[] {
    const rows = this.db
      .prepare("SELECT DISTINCT user FROM play_events ORDER BY user")
      .all() as { user: string }[];
    return rows.map((r) => r.user);
  }
}
