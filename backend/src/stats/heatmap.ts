import type { Database } from "better-sqlite3";
import type { Timeframe } from "./timeframe.js";
import { registerTzFunction, type TzArg } from "./tz.js";

export interface HeatCell { weekday: number; hour: number; plays: number; }

export function computeHeatmap(db: Database, tf: Timeframe, user: string, tz: TzArg = 0): HeatCell[] {
  registerTzFunction(db);
  const rows = db
    .prepare(
      `SELECT CAST(strftime('%w', local_at, 'unixepoch') AS INTEGER) AS weekday,
              CAST(strftime('%H', local_at, 'unixepoch') AS INTEGER) AS hour,
              COUNT(*) AS plays
       FROM (SELECT played_at + tzoff(played_at, ?) AS local_at
             FROM counted_plays
             WHERE user=? AND source<>'baseline' AND played_at BETWEEN ? AND ?)
       GROUP BY weekday, hour`,
    )
    .all(tz, user, tf.fromTs, tf.toTs) as HeatCell[];
  return rows;
}
