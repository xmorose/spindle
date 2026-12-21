import type { Database } from "better-sqlite3";

export type TzArg = number | string;

const MAX_OFFSET = 14 * 3600;
const STEP = 900;

const formatters = new Map<string, Intl.DateTimeFormat | null>();
const offsetCache = new Map<string, Map<number, number>>();

function formatter(zone: string): Intl.DateTimeFormat | null {
  let f = formatters.get(zone);
  if (f === undefined) {
    try {
      f = new Intl.DateTimeFormat("en-US", {
        timeZone: zone,
        hourCycle: "h23",
        year: "numeric", month: "numeric", day: "numeric",
        hour: "numeric", minute: "numeric", second: "numeric",
      });
    } catch {
      f = null;
    }
    formatters.set(zone, f);
  }
  return f;
}

export function isValidZone(zone: string): boolean {
  return zone.length > 0 && zone.length <= 64 && formatter(zone) !== null;
}

function rawOffset(f: Intl.DateTimeFormat, at: number): number {
  const p: Record<string, number> = {};
  for (const part of f.formatToParts(new Date(at * 1000))) {
    if (part.type !== "literal") p[part.type] = Number(part.value);
  }
  const wall = Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) / 1000;
  return Math.max(-MAX_OFFSET, Math.min(MAX_OFFSET, wall - at));
}

const DAY = 86400;
const dayCache = new Map<string, Map<number, number>>();

function zoneOffset(zone: string, ts: number): number {
  const f = formatter(zone);
  if (!f) return 0;
  let days = dayCache.get(zone);
  if (!days) dayCache.set(zone, (days = new Map()));
  const day = Math.floor(ts / DAY);
  let whole = days.get(day);
  if (whole === undefined) {
    const a = rawOffset(f, day * DAY);
    whole = a === rawOffset(f, (day + 1) * DAY - 1) ? a : NaN;
    if (days.size > 100_000) days.clear();
    days.set(day, whole);
  }
  if (!Number.isNaN(whole)) return whole;

  let slots = offsetCache.get(zone);
  if (!slots) offsetCache.set(zone, (slots = new Map()));
  const slot = Math.floor(ts / STEP);
  let off = slots.get(slot);
  if (off === undefined) {
    off = rawOffset(f, slot * STEP);
    if (slots.size > 100_000) slots.clear();
    slots.set(slot, off);
  }
  return off;
}

export function offsetAt(tz: TzArg, ts: number): number {
  return typeof tz === "number" ? tz : zoneOffset(tz, ts);
}

export function wallToUtc(tz: TzArg, wall: number): number {
  if (typeof tz === "number") return wall - tz;
  let ts = wall - offsetAt(tz, wall);
  ts = wall - offsetAt(tz, ts);
  return ts + offsetAt(tz, ts) < wall ? wall - offsetAt(tz, wall - DAY) : ts;
}

const registered = new WeakSet<Database>();

export function registerTzFunction(db: Database): void {
  if (registered.has(db)) return;
  db.function("tzoff", { deterministic: true }, (ts: unknown, tz: unknown) => {
    const t = Number(ts);
    if (typeof tz === "string") return offsetAt(tz, t);
    const n = Number(tz);
    return Number.isFinite(n) ? n : 0;
  });
  registered.add(db);
}
