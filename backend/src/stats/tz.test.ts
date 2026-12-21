import { test } from "node:test";
import assert from "node:assert/strict";
import { openStatsDb } from "../db/stats-db.js";
import { computeHeatmap } from "./heatmap.js";
import { flowBucketStart, nextFlowBucket } from "./flow.js";
import { isValidZone, offsetAt, wallToUtc } from "./tz.js";

const MADRID = "Europe/Madrid";
const utc = (iso: string) => Date.parse(iso) / 1000;

test("offsets follow daylight saving per date", () => {
  assert.equal(offsetAt(MADRID, utc("2025-07-15T20:30:00Z")), 7200);
  assert.equal(offsetAt(MADRID, utc("2025-01-15T20:30:00Z")), 3600);
  // Clocks went forward at 01:00 UTC on 30 March 2025.
  assert.equal(offsetAt(MADRID, utc("2025-03-30T00:59:00Z")), 3600);
  assert.equal(offsetAt(MADRID, utc("2025-03-30T01:00:00Z")), 7200);
  assert.equal(offsetAt(3600, utc("2025-07-15T20:30:00Z")), 3600);
});

test("zone validation", () => {
  assert.equal(isValidZone(MADRID), true);
  assert.equal(isValidZone("Not/AZone"), false);
  assert.equal(isValidZone(""), false);
});

test("wallToUtc inverts the offset on both sides of the change", () => {
  assert.equal(wallToUtc(MADRID, utc("2025-07-15T00:00:00Z")), utc("2025-07-14T22:00:00Z"));
  assert.equal(wallToUtc(MADRID, utc("2025-01-15T00:00:00Z")), utc("2025-01-14T23:00:00Z"));
});

test("heatmap puts summer and winter plays on their own local hour", () => {
  const db = openStatsDb(":memory:");
  const insert = db.prepare("INSERT INTO play_events (played_at, user, nd_track_id, source) VALUES (?, 'u', 't', 'live')");
  insert.run(utc("2025-07-15T20:30:00Z")); // 22:30 in Madrid (summer)
  insert.run(utc("2025-01-15T21:30:00Z")); // 22:30 in Madrid (winter)
  const tf = { fromTs: 0, toTs: utc("2026-01-01T00:00:00Z") } as Parameters<typeof computeHeatmap>[1];

  const zoned = computeHeatmap(db, tf, "u", MADRID);
  assert.deepEqual(zoned.map((c) => c.hour), [22, 22]); // a Tuesday and a Wednesday, both at 22:00
  assert.equal(zoned.reduce((n, c) => n + c.plays, 0), 2);

  // The old fixed winter offset splits them across 21:00 and 22:00.
  const fixed = computeHeatmap(db, tf, "u", 3600);
  assert.deepEqual(fixed.map((c) => c.hour).sort(), [21, 22]);
});

test("flow day buckets start at local midnight across the spring change", () => {
  const start = flowBucketStart(utc("2025-03-30T12:00:00Z"), "day", MADRID);
  assert.equal(start, utc("2025-03-29T23:00:00Z"));
  const next = nextFlowBucket(start, "day", MADRID);
  assert.equal(next, utc("2025-03-30T22:00:00Z")); // a 23-hour day
  const month = flowBucketStart(utc("2025-07-20T12:00:00Z"), "month", MADRID);
  assert.equal(month, utc("2025-06-30T22:00:00Z"));
});

test("flow day buckets stay on local days when the clock jumps at midnight", () => {
  const santiago = "America/Santiago";
  const before = flowBucketStart(utc("2026-09-05T12:00:00Z"), "day", santiago);
  const jump = nextFlowBucket(before, "day", santiago);
  const after = nextFlowBucket(jump, "day", santiago);
  assert.equal(before, utc("2026-09-05T04:00:00Z"));
  assert.equal(jump, utc("2026-09-06T04:00:00Z"));
  assert.equal(after, utc("2026-09-07T03:00:00Z"));
  assert.equal(flowBucketStart(utc("2026-09-06T12:00:00Z"), "day", santiago), jump);
  assert.equal(flowBucketStart(wallToUtc(santiago, utc("2026-09-06T00:00:00Z")), "day", santiago), jump);

  const azores = "Atlantic/Azores";
  const spring = flowBucketStart(utc("2026-03-29T12:00:00Z"), "day", azores);
  assert.equal(spring, utc("2026-03-29T01:00:00Z"));
  assert.equal(nextFlowBucket(spring, "day", azores), utc("2026-03-30T00:00:00Z"));
});
