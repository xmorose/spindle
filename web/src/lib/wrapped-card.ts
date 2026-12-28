import { formatHour, formatNumber, is12Hour } from "./format";
import { pickPalette, rgbToOklch, type Oklch } from "./accent";

export type CardFormat = "feed" | "story";

export interface CardTrack { title: string; artist: string; plays: number; cover: string | null }

export interface WrappedCardData {
  year: number;
  plays: number;
  seconds: number;
  distinctArtists: number;
  topArtist: string;
  artistImage: string | null;
  paletteCover: string | null;
  wall: string[];
  tracks: CardTrack[];
  genre: string | null;
  hourly: number[];
  peakHour: number | null;
  peakDay: string | null;
  loudestMonth: { month: string; artist: string } | null;
  longest: { duration: string; date: string } | null;
}

export const CARD_SIZE: Record<CardFormat, { w: number; h: number }> = {
  feed: { w: 1080, h: 1350 },
  story: { w: 1080, h: 1920 },
};

const PAD = 72;
const TAU = Math.PI * 2;

type Img = HTMLImageElement | null;
type Rgb = [number, number, number];
type Ctx = CanvasRenderingContext2D;
interface Box { x: number; y: number; w: number; h: number }

interface Scheme {
  light: boolean;
  base: Oklch;
  ink: string;
  accent: Oklch;
  accents: Oklch[];
  muted: number;
  faint: number;
}

interface Moment { text: string; clock: boolean }

function css(o: Oklch, alpha = 1): string {
  return `oklch(${o.l.toFixed(3)} ${o.c.toFixed(3)} ${o.h.toFixed(1)}${alpha < 1 ? ` / ${alpha.toFixed(3)}` : ""})`;
}

function font(weight: number, size: number): string {
  return `${weight} ${size}px "Hanken Grotesk", system-ui, sans-serif`;
}

async function loadFonts(text: string): Promise<void> {
  await Promise.all([500, 600, 700, 800, 900].map((w) => document.fonts.load(font(w, 64), text).catch(() => [])));
}

const imageCache = new Map<string, Promise<Img>>();

function loadImage(src: string): Promise<Img> {
  const hit = imageCache.get(src);
  if (hit) return hit;
  const job = new Promise<Img>((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    const timer = setTimeout(() => resolve(null), 15_000);
    img.onload = () => { clearTimeout(timer); resolve(img.naturalWidth > 0 ? img : null); };
    img.onerror = () => { clearTimeout(timer); resolve(null); };
    img.src = src;
  });
  if (imageCache.size > 400) imageCache.clear();
  imageCache.set(src, job);
  void job.then((img) => { if (!img) imageCache.delete(src); });
  return job;
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function schemeFor(img: Img, seed: string): Scheme {
  let accents: Oklch[] | null = null;
  let light = false;
  if (img) {
    try {
      const size = 40;
      const c = document.createElement("canvas");
      c.width = size; c.height = size;
      const x = c.getContext("2d", { willReadFrequently: true });
      if (x) {
        x.drawImage(img, 0, 0, size, size);
        const data = x.getImageData(0, 0, size, size);
        accents = pickPalette(data, 3);
        let sum = 0;
        for (let i = 0; i < data.data.length; i += 4) sum += rgbToOklch(data.data[i], data.data[i + 1], data.data[i + 2]).l;
        light = sum / (data.data.length / 4) > 0.72;
      }
    } catch {
      accents = null;
    }
  }
  if (!accents) {
    const h = hash(seed) % 360;
    accents = [{ l: 0.76, c: 0.15, h }, { l: 0.72, c: 0.14, h: (h + 48) % 360 }, { l: 0.7, c: 0.13, h: (h + 300) % 360 }];
    light = false;
  }
  const lead = accents[0];
  if (light) {
    return {
      light, accents,
      base: { l: 0.93, c: Math.min(0.045, lead.c * 0.35), h: lead.h },
      ink: css({ l: 0.2, c: 0.03, h: lead.h }),
      accent: { l: 0.5, c: Math.min(0.17, lead.c + 0.02), h: lead.h },
      muted: 0.8, faint: 0.68,
    };
  }
  return {
    light, accents,
    base: { l: 0.2, c: Math.min(0.06, lead.c * 0.5), h: lead.h },
    ink: css({ l: 0.97, c: 0.012, h: lead.h }),
    accent: { ...lead },
    muted: 0.74, faint: 0.58,
  };
}

let probe: CanvasRenderingContext2D | null | undefined;

function rgbOf(color: string): Rgb {
  if (probe === undefined) {
    const c = document.createElement("canvas");
    c.width = 1; c.height = 1;
    probe = c.getContext("2d", { willReadFrequently: true });
  }
  if (!probe) return [128, 128, 128];
  probe.clearRect(0, 0, 1, 1);
  probe.fillStyle = "#000";
  probe.fillStyle = color;
  probe.fillRect(0, 0, 1, 1);
  const d = probe.getImageData(0, 0, 1, 1).data;
  return [d[0], d[1], d[2]];
}

function channel(c: number): number {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function luminance([r, g, b]: Rgb): number {
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function ratio(a: number, b: number): number {
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function sample(ctx: Ctx, box: Box): { lo: number; hi: number } | null {
  const x = Math.max(0, Math.floor(box.x));
  const y = Math.max(0, Math.floor(box.y));
  const w = Math.min(ctx.canvas.width - x, Math.ceil(box.w));
  const h = Math.min(ctx.canvas.height - y, Math.ceil(box.h));
  if (w <= 0 || h <= 0) return null;
  try {
    const d = ctx.getImageData(x, y, w, h).data;
    const ls: number[] = [];
    for (let i = 0; i < d.length; i += 4 * 5) ls.push(luminance([d[i], d[i + 1], d[i + 2]]));
    ls.sort((a, b) => a - b);
    return { lo: ls[Math.floor(ls.length * 0.04)], hi: ls[Math.floor(ls.length * 0.96)] };
  } catch {
    return null;
  }
}

function worst(lum: number, r: { lo: number; hi: number }): number {
  return Math.min(ratio(lum, r.lo), ratio(lum, r.hi));
}

function scrim(ctx: Ctx, box: Box, color: string): void {
  ctx.save();
  ctx.shadowColor = color;
  ctx.shadowBlur = 110;
  ctx.shadowOffsetX = 30000;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(box.x - 30000, box.y, box.w, box.h, 60);
  ctx.fill();
  ctx.restore();
}

function settle(ctx: Ctx, box: Box, s: Scheme): void {
  const ink = luminance(rgbOf(s.ink));
  for (let i = 0; i < 6; i++) {
    const r = sample(ctx, box);
    if (!r || worst(ink, r) >= 7) return;
    scrim(ctx, box, css(s.base, 0.6));
  }
}

function fitAccent(ctx: Ctx, boxes: Box[], s: Scheme, min: number): void {
  const regions = boxes.map((b) => sample(ctx, b)).filter((r): r is { lo: number; hi: number } => !!r);
  if (!regions.length) return;
  const step = s.light ? -0.03 : 0.03;
  for (let i = 0; i < 16; i++) {
    const lum = luminance(rgbOf(css(s.accent)));
    if (regions.every((r) => worst(lum, r) >= min)) return;
    const l = s.accent.l + step;
    if (l < 0.25 || l > 0.95) return;
    s.accent = { ...s.accent, l };
  }
}

interface Type { size: number; weight: number; tracking?: number }

function setType(ctx: Ctx, t: Type): void {
  ctx.font = font(t.weight, t.size);
  ctx.letterSpacing = `${t.tracking ?? 0}px`;
}

function width(ctx: Ctx, s: string, t: Type): number {
  ctx.save();
  setType(ctx, t);
  const w = ctx.measureText(s).width;
  ctx.restore();
  return w;
}

function descent(ctx: Ctx, s: string, t: Type): number {
  ctx.save();
  setType(ctx, t);
  const d = ctx.measureText(s).actualBoundingBoxDescent;
  ctx.restore();
  return Math.max(0, d || 0);
}

function truncate(ctx: Ctx, s: string, max: number, t: Type): string {
  if (width(ctx, s, t) <= max) return s;
  let out = s;
  while (out.length > 1 && width(ctx, out + "…", t) > max) out = out.slice(0, -1);
  return out.trimEnd() + "…";
}

function wrap(ctx: Ctx, s: string, max: number, t: Type, lines: number): string[] {
  const words = s.split(" ").filter(Boolean);
  const out: string[] = [];
  let cur = "";
  for (let i = 0; i < words.length; i++) {
    const next = cur ? `${cur} ${words[i]}` : words[i];
    if (width(ctx, next, t) <= max || !cur) { cur = next; continue; }
    out.push(cur);
    cur = words[i];
    if (out.length === lines - 1) { cur = words.slice(i).join(" "); break; }
  }
  if (cur) out.push(cur);
  return out.slice(0, lines).map((l) => truncate(ctx, l, max, t));
}

function put(ctx: Ctx, s: string, x: number, y: number, t: Type, color: string, alpha = 1, align: CanvasTextAlign = "left"): void {
  ctx.save();
  setType(ctx, t);
  ctx.fillStyle = color;
  ctx.globalAlpha = alpha;
  ctx.textAlign = align;
  ctx.fillText(s, x, y);
  ctx.restore();
}

function drawCover(ctx: Ctx, img: HTMLImageElement, x: number, y: number, size: number, radius: number): void {
  const side = Math.min(img.naturalWidth, img.naturalHeight);
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, size, size, radius);
  ctx.clip();
  ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, x, y, size, size);
  ctx.restore();
}

function drawRecordTile(ctx: Ctx, x: number, y: number, size: number, radius: number, s: Scheme, seed: number): void {
  const a = s.accents[seed % s.accents.length];
  const b = s.accents[(seed + 1) % s.accents.length];
  const t = ((seed * 137.5) % 360) * (Math.PI / 180);
  const cx = x + size / 2;
  const cy = y + size / 2;
  const g = ctx.createLinearGradient(cx - Math.cos(t) * size / 2, cy - Math.sin(t) * size / 2, cx + Math.cos(t) * size / 2, cy + Math.sin(t) * size / 2);
  g.addColorStop(0, css(a));
  g.addColorStop(1, css({ ...b, l: b.l * 0.55 }));
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, size, size, radius);
  ctx.clip();
  ctx.fillStyle = g;
  ctx.fillRect(x, y, size, size);
  ctx.strokeStyle = "rgba(255,255,255,0.16)";
  ctx.lineWidth = Math.max(1, size * 0.012);
  for (const f of [0.2, 0.28, 0.36]) {
    ctx.beginPath();
    ctx.arc(cx, cy, size * f, 0, TAU);
    ctx.stroke();
  }
  ctx.fillStyle = css(s.base);
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.05, 0, TAU);
  ctx.fill();
  ctx.restore();
}

function tile(ctx: Ctx, img: Img, x: number, y: number, size: number, radius: number, s: Scheme, seed: number): void {
  if (img) drawCover(ctx, img, x, y, size, radius);
  else drawRecordTile(ctx, x, y, size, radius, s, seed);
}

function drawAvatar(ctx: Ctx, img: Img, cx: number, cy: number, r: number, s: Scheme, name: string): void {
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, TAU);
  ctx.clip();
  if (img) {
    drawCover(ctx, img, cx - r, cy - r, r * 2, 0);
  } else {
    const g = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
    g.addColorStop(0, css(s.accents[0]));
    g.addColorStop(1, css({ ...s.accents[1], l: s.accents[1].l * 0.55 }));
    ctx.fillStyle = g;
    ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
    put(ctx, (name.trim()[0] ?? "·").toUpperCase(), cx, cy + r * 0.36, { size: r, weight: 900 }, "rgba(255,255,255,0.92)", 1, "center");
  }
  ctx.restore();
}

function drawClock(ctx: Ctx, cx: number, cy: number, r: number, hourly: number[], peak: number | null, s: Scheme): void {
  const max = Math.max(1, ...hourly);
  const inner = r * 0.4;
  ctx.save();
  ctx.strokeStyle = s.ink;
  ctx.globalAlpha = 0.22;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(cx, cy, inner * 0.78, 0, TAU);
  ctx.stroke();
  ctx.lineCap = "round";
  ctx.lineWidth = Math.max(3, r * 0.085);
  for (let h = 0; h < 24; h++) {
    const v = hourly[h] ?? 0;
    const a = (h / 24) * TAU - Math.PI / 2;
    const len = (r - inner) * (0.1 + 0.9 * (v / max));
    ctx.strokeStyle = h === peak ? css(s.accent) : s.ink;
    ctx.globalAlpha = h === peak ? 1 : 0.22 + 0.5 * (v / max);
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner);
    ctx.lineTo(cx + Math.cos(a) * (inner + len), cy + Math.sin(a) * (inner + len));
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  ctx.fillStyle = css(s.accent);
  ctx.beginPath();
  ctx.arc(cx, cy, Math.max(3, r * 0.07), 0, TAU);
  ctx.fill();
  ctx.restore();
}

function buildWall(w: number, h: number, imgs: Img[], s: Scheme, size: number, seed: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  ctx.fillStyle = css(s.base);
  ctx.fillRect(0, 0, w, h);
  const step = size + Math.round(size * 0.055);
  const angle = (-7 * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const fx = w / 2;
  const fy = h * 0.4;
  const n = Math.ceil(Math.hypot(w, h) / step / 2) + 2;
  const cells: { x: number; y: number; d: number }[] = [];
  for (let row = -n; row <= n; row++) {
    for (let col = -n; col <= n; col++) {
      const lx = col * step;
      const ly = row * step;
      const sx = fx + lx * cos - ly * sin;
      const sy = fy + lx * sin + ly * cos;
      if (sx < -size || sx > w + size || sy < -size || sy > h + size) continue;
      cells.push({ x: lx, y: ly, d: Math.hypot(sx - fx, (sy - fy) * 1.25) });
    }
  }
  cells.sort((a, b) => a.d - b.d);
  const pool = imgs.filter((i): i is HTMLImageElement => !!i);
  const rand = seeded(seed);
  ctx.translate(fx, fy);
  ctx.rotate(angle);
  let last = -1;
  cells.forEach((cell, i) => {
    const x = cell.x - size / 2;
    const y = cell.y - size / 2;
    if (!pool.length) { drawRecordTile(ctx, x, y, size, size * 0.05, s, seed + i); return; }
    let k = i < pool.length ? i : Math.floor(rand() * pool.length);
    if (k === last && pool.length > 1) k = (k + 1) % pool.length;
    last = k;
    drawCover(ctx, pool[k], x, y, size, size * 0.05);
  });
  return canvas;
}

function paintField(ctx: Ctx, w: number, h: number, wall: HTMLCanvasElement, fadeFrom: number, fadeTo: number, s: Scheme): void {
  ctx.fillStyle = css(s.base);
  ctx.fillRect(0, 0, w, h);

  const tiny = document.createElement("canvas");
  tiny.width = 12;
  tiny.height = Math.max(4, Math.round((12 * wall.height) / w));
  const t = tiny.getContext("2d");
  if (t) {
    t.imageSmoothingQuality = "high";
    t.drawImage(wall, 0, 0, tiny.width, tiny.height);
    ctx.save();
    ctx.imageSmoothingQuality = "high";
    ctx.globalAlpha = s.light ? 0.4 : 0.55;
    ctx.translate(w, fadeFrom);
    ctx.scale(-1, 1);
    ctx.drawImage(tiny, -w * 0.15, 0, w * 1.3, h - fadeFrom + h * 0.1);
    ctx.restore();
  }

  const calm = ctx.createLinearGradient(0, fadeTo - 200, 0, h);
  calm.addColorStop(0, css(s.base, 0.3));
  calm.addColorStop(1, css(s.base, s.light ? 0.55 : 0.7));
  ctx.fillStyle = calm;
  ctx.fillRect(0, fadeFrom, w, h - fadeFrom);

  const bloom = (x: number, y: number, r: number, color: Oklch, alpha: number) => {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, css(color, alpha));
    g.addColorStop(1, css(color, 0));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  };
  bloom(w * 0.92, fadeTo + (h - fadeTo) * 0.25, w * 0.62, s.accents[1], s.light ? 0.22 : 0.3);
  bloom(w * 0.04, h * 0.98, w * 0.7, s.accents[2], s.light ? 0.18 : 0.24);

  const masked = document.createElement("canvas");
  masked.width = wall.width;
  masked.height = wall.height;
  const m = masked.getContext("2d");
  if (!m) return;
  m.drawImage(wall, 0, 0);
  m.globalCompositeOperation = "destination-in";
  const fade = m.createLinearGradient(0, fadeFrom, 0, fadeTo);
  fade.addColorStop(0, "rgba(0,0,0,1)");
  fade.addColorStop(0.32, "rgba(0,0,0,0.5)");
  fade.addColorStop(0.68, "rgba(0,0,0,0.13)");
  fade.addColorStop(1, "rgba(0,0,0,0)");
  m.fillStyle = fade;
  m.fillRect(0, 0, masked.width, masked.height);
  ctx.drawImage(masked, 0, 0);
}

function glue(s: string): string {
  return s.replace(/ /g, String.fromCharCode(160));
}

function clockMoment(hour: number): string {
  const an = is12Hour() && (hour % 12 === 8 || hour % 12 === 11);
  return `${an ? "An" : "A"} ${formatHour(hour)} listener`;
}

function pickMoments(d: WrappedCardData): Moment[] {
  const out: Moment[] = [];
  if (d.peakHour !== null && d.hourly.some((v) => v > 0)) out.push({ text: clockMoment(d.peakHour), clock: true });
  if (d.peakDay) out.push({ text: `Peaked on ${glue(d.peakDay)}`, clock: false });
  if (d.loudestMonth) out.push({ text: `Loudest in ${d.loudestMonth.month}, with ${d.loudestMonth.artist}`, clock: false });
  if (d.longest) out.push({ text: `${glue(d.longest.duration)} straight on ${glue(d.longest.date)}`, clock: false });
  return out;
}

function timeLabel(seconds: number): string {
  const hours = Math.round(seconds / 3600);
  if (hours >= 2) return `${formatNumber(hours)} hours`;
  if (hours === 1) return "1 hour";
  const minutes = Math.max(1, Math.round(seconds / 60));
  return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
}

interface Spec {
  number: number;
  kicker: Type;
  sub: Type;
  label: Type;
  rowH: number;
  cover: number;
  title: Type;
  artist: Type;
  plays: Type;
  moment: Type;
  momentLine: number;
  clockR: number;
  footer: Type;
  wallTile: number;
  bottom: number;
}

const SPECS: Record<CardFormat, Spec> = {
  feed: {
    number: 196,
    kicker: { size: 24, weight: 800, tracking: 5 },
    sub: { size: 34, weight: 600 },
    label: { size: 20, weight: 800, tracking: 4 },
    rowH: 80,
    cover: 60,
    title: { size: 28, weight: 800 },
    artist: { size: 22, weight: 500 },
    plays: { size: 24, weight: 700 },
    moment: { size: 30, weight: 800, tracking: -0.3 },
    momentLine: 37,
    clockR: 28,
    footer: { size: 23, weight: 700 },
    wallTile: 192,
    bottom: 60,
  },
  story: {
    number: 248,
    kicker: { size: 28, weight: 800, tracking: 6 },
    sub: { size: 40, weight: 600 },
    label: { size: 22, weight: 800, tracking: 4.5 },
    rowH: 92,
    cover: 70,
    title: { size: 33, weight: 800 },
    artist: { size: 26, weight: 500 },
    plays: { size: 27, weight: 700 },
    moment: { size: 31, weight: 800, tracking: -0.3 },
    momentLine: 40,
    clockR: 34,
    footer: { size: 26, weight: 700 },
    wallTile: 216,
    bottom: 132,
  },
};

export async function renderWrappedCard(data: WrappedCardData, format: CardFormat): Promise<HTMLCanvasElement> {
  const { w: W, h: H } = CARD_SIZE[format];
  const story = format === "story";
  const sp = SPECS[format];
  const tracks = data.tracks.slice(0, 5);
  const moments = pickMoments(data).slice(0, story ? 3 : 2);
  const footerRight = data.genre ? `mostly ${data.genre}` : `${formatNumber(data.distinctArtists)} ${data.distinctArtists === 1 ? "artist" : "artists"}`;
  const sub = `${data.plays === 1 ? "play" : "plays"} · ${timeLabel(data.seconds)}`;
  const kicker = `WRAPPED ${data.year}`;

  const [, paletteImg, artistImg, wallImgs, trackImgs] = await Promise.all([
    loadFonts([data.topArtist, footerRight, sub, kicker, ...tracks.flatMap((t) => [t.title, t.artist]), ...moments.map((m) => m.text), "0123456789,· Spindle TOP ARTIST ON REPEAT"].join(" ")),
    data.paletteCover ? loadImage(data.paletteCover) : Promise.resolve(null),
    data.artistImage ? loadImage(data.artistImage) : Promise.resolve(null),
    Promise.all(data.wall.slice(0, 48).map(loadImage)),
    Promise.all(tracks.map((t) => (t.cover ? loadImage(t.cover) : Promise.resolve(null)))),
  ]);

  const scheme = schemeFor(paletteImg ?? wallImgs.find((i) => !!i) ?? null, data.topArtist);
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  ctx.textBaseline = "alphabetic";

  const footerY = H - sp.bottom;
  const ruleY = footerY - (story ? 56 : 50);
  const innerW = W - PAD * 2;
  const nameType: Type = story ? { size: 70, weight: 900, tracking: -1.5 } : { size: 44, weight: 900, tracking: -0.8 };

  let artistTop = 0;
  let artistH = 0;
  let avatarR = 0;
  let nameLines: string[] = [];
  let colTop = 0;
  let leftW = 0;
  let rightX = 0;
  let tracksTop = 0;
  let momentsTop = 0;
  const momentLines: string[][] = [];
  let momentRowH = 0;
  const cellX: number[] = [];
  const cellW: number[] = [];
  const clockW = sp.clockR * 2 + 18;
  const momentH = (lines: string[], m: Moment) => Math.max(m.clock ? sp.clockR * 2 : 0, lines.length * sp.momentLine);

  if (story) {
    const gap = 40;
    const natural = moments.map((m) => (m.clock ? clockW : 0) + width(ctx, m.text, sp.moment) + 4);
    const span = () => natural.reduce((a, b) => a + b, 0) + gap * Math.max(0, moments.length - 1);
    while (moments.length > 2 && span() > innerW) { moments.pop(); natural.pop(); }
    const total = span();
    if (total <= innerW) {
      const extra = (innerW - total) / Math.max(1, moments.length);
      natural.forEach((w) => cellW.push(w + extra));
    } else {
      const floor = natural.map((_, i) => (moments[i].clock ? clockW + 170 : 170));
      const give = natural.map((w, i) => Math.max(0, w - floor[i]));
      const giveSum = give.reduce((a, b) => a + b, 0) || 1;
      natural.forEach((w, i) => cellW.push(w - ((total - innerW) * give[i]) / giveSum));
    }
    let cx = PAD;
    moments.forEach((m, i) => {
      cellX.push(cx);
      cx += cellW[i] + gap;
      const lines = wrap(ctx, m.text, cellW[i] - (m.clock ? clockW : 0), sp.moment, 2);
      momentLines.push(lines);
      momentRowH = Math.max(momentRowH, momentH(lines, m));
    });
    momentsTop = moments.length ? ruleY - 52 - momentRowH : ruleY;
    const tracksH = tracks.length ? 46 + tracks.length * sp.rowH : 0;
    tracksTop = (moments.length ? momentsTop - 64 : ruleY - 48) - tracksH;
    avatarR = 64;
    nameLines = wrap(ctx, data.topArtist, innerW - avatarR * 2 - 32, nameType, 2);
    artistH = Math.max(avatarR * 2, 32 + 74 + (nameLines.length - 1) * 70 + 4);
    artistTop = (tracks.length ? tracksTop - 60 : momentsTop - 64) - artistH;
    colTop = artistTop;
  } else {
    leftW = 372;
    rightX = PAD + leftW + 52;
    avatarR = 44;
    nameLines = wrap(ctx, data.topArtist, leftW - avatarR * 2 - 22, nameType, 2);
    for (const m of moments) {
      const lines = wrap(ctx, m.text, leftW - (m.clock ? clockW : 0), sp.moment, 2);
      momentLines.push(lines);
      momentRowH += momentH(lines, m) + 26;
    }
    momentRowH = Math.max(0, momentRowH - 26);
    const leftH = 44 + avatarR * 2 + (moments.length ? 44 + momentRowH : 0);
    const rightH = tracks.length ? 44 + tracks.length * sp.rowH - 10 : 0;
    const colH = Math.max(leftH, rightH);
    colTop = ruleY - 46 - colH;
    momentsTop = colTop + 44 + avatarR * 2 + 44;
  }

  const subY = colTop - (story ? 64 : 52);
  let numberSize = sp.number;
  const numberText = formatNumber(data.plays);
  const numberType = (): Type => ({ size: numberSize, weight: 900, tracking: -numberSize * 0.032 });
  while (width(ctx, numberText, numberType()) > innerW + numberSize * 0.05 && numberSize > 90) numberSize -= 6;
  const numberDrop = descent(ctx, numberText, numberType());
  const numberY = subY - Math.max(sp.sub.size * 1.45, sp.sub.size * 1.15 + numberDrop);
  const capTop = numberY - numberSize * 0.72;
  const kickerY = capTop - (story ? 44 : 36);
  const wallH = Math.min(H, Math.ceil(subY + 60));
  const fadeFrom = Math.max(story ? 280 : 200, kickerY - (story ? 300 : 230));
  const fadeTo = subY + 30;

  const wall = buildWall(W, wallH, wallImgs, scheme, sp.wallTile, hash(`${data.year}:${data.topArtist}`));
  paintField(ctx, W, H, wall, fadeFrom, fadeTo, scheme);

  const numberBox: Box = { x: PAD - 30, y: kickerY - sp.kicker.size - 26, w: innerW + 60, h: subY + 26 - (kickerY - sp.kicker.size - 26) };
  const fieldBox: Box = { x: 0, y: colTop - 10, w: W, h: H - colTop + 10 };
  settle(ctx, numberBox, scheme);
  settle(ctx, fieldBox, scheme);
  fitAccent(ctx, [{ x: PAD, y: capTop, w: width(ctx, numberText, numberType()), h: numberY + numberDrop - capTop }], scheme, 3);
  fitAccent(ctx, [fieldBox], scheme, 4.5);

  const ink = scheme.ink;
  const accent = css(scheme.accent);

  put(ctx, kicker, PAD, kickerY, sp.kicker, ink, scheme.muted);
  put(ctx, numberText, PAD - numberSize * 0.035, numberY, numberType(), accent);
  put(ctx, sub, PAD, subY, sp.sub, ink, scheme.muted);

  const drawMoment = (m: Moment, lines: string[], x: number, y: number, h: number) => {
    let tx = x;
    if (m.clock) {
      drawClock(ctx, x + sp.clockR, y + h / 2, sp.clockR, data.hourly, data.peakHour, scheme);
      tx = x + clockW;
    }
    const top = y + (h - lines.length * sp.momentLine) / 2;
    lines.forEach((line, i) => put(ctx, line, tx, top + (sp.momentLine + sp.moment.size * 0.7) / 2 + i * sp.momentLine, sp.moment, ink));
  };

  const drawTrack = (t: CardTrack, img: Img, i: number, x: number, y: number, right: number, playsText: string) => {
    const cy = y + sp.rowH / 2;
    put(ctx, String(i + 1), x + 22, cy + sp.title.size * 0.36, { size: sp.title.size - 2, weight: 900 }, accent, 1, "right");
    const coverX = x + 40;
    tile(ctx, img, coverX, cy - sp.cover / 2, sp.cover, sp.cover * 0.12, scheme, i + 3);
    const tx = coverX + sp.cover + 20;
    const pw = width(ctx, playsText, sp.plays);
    put(ctx, playsText, right, cy - 4, sp.plays, ink, scheme.faint, "right");
    put(ctx, truncate(ctx, t.title, right - pw - 18 - tx, sp.title), tx, cy - 4, sp.title, ink);
    put(ctx, truncate(ctx, t.artist, right - tx, sp.artist), tx, cy + sp.artist.size + 6, sp.artist, ink, scheme.muted);
  };

  if (story) {
    const ay = artistTop + artistH / 2;
    drawAvatar(ctx, artistImg, PAD + avatarR, ay, avatarR, scheme, data.topArtist);
    const nx = PAD + avatarR * 2 + 32;
    const blockH = 32 + 74 + (nameLines.length - 1) * 70;
    const by = ay - blockH / 2;
    put(ctx, "TOP ARTIST", nx, by + 24, sp.label, ink, scheme.faint);
    nameLines.forEach((line, i) => put(ctx, line, nx, by + 32 + 62 + i * 70, nameType, ink));

    if (tracks.length) {
      put(ctx, "ON REPEAT", PAD, tracksTop + 24, sp.label, ink, scheme.faint);
      tracks.forEach((t, i) => drawTrack(t, trackImgs[i], i, PAD, tracksTop + 46 + i * sp.rowH, W - PAD, `${formatNumber(t.plays)} ${t.plays === 1 ? "play" : "plays"}`));
    }
    moments.forEach((m, i) => drawMoment(m, momentLines[i], cellX[i], momentsTop, momentRowH));
  } else {
    put(ctx, "TOP ARTIST", PAD, colTop + 22, sp.label, ink, scheme.faint);
    const ay = colTop + 44 + avatarR;
    drawAvatar(ctx, artistImg, PAD + avatarR, ay, avatarR, scheme, data.topArtist);
    const nx = PAD + avatarR * 2 + 22;
    if (nameLines.length === 1) put(ctx, nameLines[0], nx, ay + nameType.size * 0.36, nameType, ink);
    else nameLines.forEach((line, i) => put(ctx, line, nx, ay - 6 + i * 46, nameType, ink));

    let my = momentsTop;
    moments.forEach((m, i) => {
      const h = momentH(momentLines[i], m);
      drawMoment(m, momentLines[i], PAD, my, h);
      my += h + 26;
    });

    if (tracks.length) {
      put(ctx, "ON REPEAT", rightX, colTop + 22, sp.label, ink, scheme.faint);
      tracks.forEach((t, i) => drawTrack(t, trackImgs[i], i, rightX, colTop + 44 + i * sp.rowH, W - PAD, formatNumber(t.plays)));
    }
  }

  ctx.save();
  ctx.strokeStyle = ink;
  ctx.globalAlpha = 0.16;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(PAD, ruleY);
  ctx.lineTo(W - PAD, ruleY);
  ctx.stroke();
  ctx.restore();

  const markR = sp.footer.size * 0.42;
  ctx.save();
  ctx.strokeStyle = accent;
  ctx.lineWidth = markR * 0.48;
  ctx.beginPath();
  ctx.arc(PAD + markR, footerY - sp.footer.size * 0.34, markR, 0, TAU);
  ctx.stroke();
  ctx.restore();
  put(ctx, "Spindle", PAD + markR * 2 + 12, footerY, sp.footer, ink);
  const footType: Type = { ...sp.footer, weight: 600 };
  put(ctx, truncate(ctx, footerRight, innerW / 2, footType), W - PAD, footerY, footType, ink, scheme.muted, "right");

  return canvas;
}

export function cardBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("card export failed"))), "image/png");
  });
}

export function cardFileName(year: number, format: CardFormat): string {
  return `spindle-wrapped-${year}${format === "story" ? "-story" : ""}.png`;
}

export function downloadCard(blob: Blob, year: number, format: CardFormat): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = cardFileName(year, format);
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
