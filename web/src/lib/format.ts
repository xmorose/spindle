import type { TimeFormat } from "@/api/types";

let timeFormat: TimeFormat = "24h";

export function setTimeFormat(f: TimeFormat): void {
  timeFormat = f;
}

export function is12Hour(): boolean {
  return timeFormat === "12h";
}

function meridiem(hour: number): string {
  return `\u00a0${hour < 12 ? "AM" : "PM"}`;
}

export function formatHour(hour: number): string {
  if (is12Hour()) return `${hour % 12 || 12}${meridiem(hour)}`;
  return `${String(hour).padStart(2, "0")}:00`;
}

export function formatHourShort(hour: number): string {
  if (is12Hour()) return `${hour % 12 || 12}${hour < 12 ? "a" : "p"}`;
  return String(hour).padStart(2, "0");
}

export function formatDuration(seconds: number): string {
  const totalMin = Math.floor(seconds / 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export function formatClock(seconds: number): string {
  const s = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

export function formatNumber(n: number): string {
  return n.toLocaleString("en-US");
}

export const NO_VALUE = "None";

export function formatDate(unixSeconds: number | null): string {
  if (!unixSeconds) return NO_VALUE;
  return new Date(unixSeconds * 1000).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}

export function formatTimeOfDay(unixSeconds: number): string {
  const d = new Date(unixSeconds * 1000);
  const minutes = String(d.getMinutes()).padStart(2, "0");
  if (is12Hour()) return `${d.getHours() % 12 || 12}:${minutes}${meridiem(d.getHours())}`;
  return `${String(d.getHours()).padStart(2, "0")}:${minutes}`;
}

export function formatDayLabel(unixSeconds: number, nowMs: number = Date.now()): string {
  const d = new Date(unixSeconds * 1000);
  const now = new Date(nowMs);
  const startOfDay = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((startOfDay(now) - startOfDay(d)) / 86_400_000);
  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  const opts: Intl.DateTimeFormatOptions = { weekday: "long", month: "long", day: "numeric" };
  if (d.getFullYear() !== now.getFullYear()) opts.year = "numeric";
  return d.toLocaleDateString("en-US", opts);
}

export function cleanArtist(name: string): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of name.split(",").map((s) => s.trim()).filter(Boolean)) {
    if (!seen.has(part)) { seen.add(part); out.push(part); }
  }
  return out.join(", ");
}

export function formatRangeLabel(from: number, to: number): string {
  const a = new Date(from * 1000);
  const b = new Date(to * 1000);
  const crossYear = a.getFullYear() !== b.getFullYear();
  const fmt = (d: Date) =>
    d.toLocaleDateString("en-US", crossYear
      ? { month: "short", day: "numeric", year: "2-digit" }
      : { month: "short", day: "numeric" });
  return `${fmt(a)} - ${fmt(b)}`;
}
