<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount, nextTick } from "vue";
import { storeToRefs } from "pinia";
import { useRouter, useRoute } from "vue-router";
import { api, coverUrl, dayWindow, tzOffsetSeconds } from "@/api/client";
import { useUserStore } from "@/stores/user";
import { usePlayerStore } from "@/stores/player";
import { useCoverAccent } from "@/composables/useCoverAccent";
import { formatNumber, formatDuration, cleanArtist, NO_VALUE } from "@/lib/format";
import { hourlyFromHeatmap, peakHour } from "@/lib/stats";
import { renderWrappedCard, downloadCard, cardBlob, cardFileName, type CardFormat, type WrappedCardData } from "@/lib/wrapped-card";
import type { Totals, ArtistTop, TrackTop, GenreTop, TimePoint, Session, EntityDetail } from "@/api/types";
import CoverArt from "@/components/CoverArt.vue";
import CoverBackdrop from "@/components/CoverBackdrop.vue";
import VinylHero from "@/components/VinylHero.vue";
import RadialClock from "@/components/charts/RadialClock.vue";
import LineArea from "@/components/charts/LineArea.vue";

const router = useRouter();
const player = usePlayerStore();

const route = useRoute();
const nowTs = Math.floor(Date.now() / 1000);
const onGrid = (ts: number) => new Date((ts + tzOffsetSeconds) * 1000);
const gridStart = (y: number, m: number) => Date.UTC(y, m, 1) / 1000 - tzOffsetSeconds;
const gridDay = (ts: number, opts: Intl.DateTimeFormatOptions) => onGrid(ts).toLocaleDateString("en-US", { ...opts, timeZone: "UTC" });
const thisYear = onGrid(nowTs).getUTCFullYear();
const year = computed(() => {
  const y = Number(route.params.year);
  return Number.isInteger(y) && y >= 1970 && y <= thisYear ? y : thisYear;
});
const isThisYear = computed(() => year.value === thisYear);
const yearStart = computed(() => gridStart(year.value, 0));
const yearEnd = computed(() => Math.min(nowTs, gridStart(year.value + 1, 0)));
const P = computed(() => ({ from: yearStart.value, to: yearEnd.value }));
const curMonth = computed(() => (isThisYear.value ? onGrid(nowTs).getUTCMonth() : 11));
const availableYears = ref<number[]>([]);

const totals = ref<Totals | null>(null);
const artists = ref<ArtistTop[]>([]);
const tracks = ref<TrackTop[]>([]);
const genres = ref<GenreTop[]>([]);
const days = ref<TimePoint[]>([]);
const hourly = ref<number[]>([]);
const longest = ref<Session | null>(null);
const monthTops = ref<(ArtistTop | null)[]>([]);
const mosaic = ref<string[]>([]);
const bigDayCovers = ref<string[]>([]);
const details = ref<Record<string, EntityDetail>>({});
const loading = ref(true);
const cards = ref<Partial<Record<CardFormat, { blob: Blob; url: string }>>>({});
const cardFormat = ref<CardFormat>("feed");
const rendering = ref(false);
let cardGen = -1;
let cardJob: Promise<void> = Promise.resolve();
const { user } = storeToRefs(useUserStore());

let loadGen = 0;
async function load() {
  const gen = ++loadGen;
  loading.value = true;
  dropCards();
  const p = P.value;
  const monthRanges = Array.from({ length: curMonth.value + 1 }, (_, m) => ({
    from: gridStart(year.value, m),
    to: Math.min(gridStart(year.value, m + 1), nowTs),
  }));
  const [t, ar, tr, ge, ds, heat, se, al, ...months] = await Promise.all([
    api.totals(p),
    api.topArtists({ ...p, limit: 5 }),
    api.topTracks({ ...p, limit: 5 }),
    api.topGenres({ ...p, limit: 6 }),
    api.timeseries({ ...p, bucket: "day" }),
    api.heatmap(p),
    api.sessions({ ...p, sort: "time", limit: 1 }),
    api.topAlbums({ ...p, limit: 64 }),
    ...monthRanges.map((r) => api.topArtists({ ...r, limit: 1 })),
  ]);
  if (gen !== loadGen) return;
  totals.value = t; artists.value = ar; tracks.value = tr; genres.value = ge; days.value = ds;
  hourly.value = hourlyFromHeatmap(heat);
  longest.value = se[0] ?? null;
  monthTops.value = months.map((m) => m[0] ?? null);
  mosaic.value = al.filter((a) => a.hasCoverArt).slice(0, 48).map((a) => a.albumId);
  loading.value = false;
  activeCover.value = heroCover.value;
  void loadBiggestDayArt();
  void loadArtistDetails();
  void nextTick(observeChapters);
  void makeCards();
}

async function loadArtistDetails() {
  details.value = {};
  const out: Record<string, EntityDetail> = {};
  await Promise.all(
    artists.value.map(async (a) => {
      try { out[a.artistId] = await api.entity("artist", a.artistId, P.value); } catch {}
    }),
  );
  details.value = out;
}
async function loadYears() {
  try {
    const all = await api.timeseries({ range: "all", bucket: "day" });
    const ys = new Set<number>([thisYear]);
    for (const pt of all) if (pt.plays > 0 && pt.bucket > 0) ys.add(new Date(pt.bucket * 86_400_000).getUTCFullYear());
    availableYears.value = [...ys].sort((a, b) => b - a);
  } catch {
    availableYears.value = [thisYear];
  }
}
const yearsOpen = ref(false);
const yearsWrap = ref<HTMLElement | null>(null);
function onYearsDocClick(e: MouseEvent) {
  if (yearsWrap.value && !yearsWrap.value.contains(e.target as Node)) closeYears();
}
function onYearsKey(e: KeyboardEvent) {
  if (e.key === "Escape") closeYears();
}
function closeYears() {
  yearsOpen.value = false;
  document.removeEventListener("mousedown", onYearsDocClick);
  document.removeEventListener("keydown", onYearsKey);
}
function toggleYears() {
  if (yearsOpen.value) { closeYears(); return; }
  yearsOpen.value = true;
  document.addEventListener("mousedown", onYearsDocClick);
  document.addEventListener("keydown", onYearsKey);
}
function goYear(y: number) {
  closeYears();
  void router.push(y === thisYear ? "/wrapped" : `/wrapped/${y}`);
}

watch([user, year], load, { immediate: true });
watch(user, loadYears, { immediate: true });

const isEmpty = computed(() => !loading.value && (totals.value?.plays ?? 0) === 0);
const topArtist = computed(() => artists.value[0] ?? null);
const topTrack = computed(() => tracks.value[0] ?? null);
const artistArt = (a: ArtistTop | null | undefined) => a?.image ?? a?.coverArt ?? null;
const heroCover = computed(() => (topTrack.value?.hasCoverArt ? topTrack.value.id : null) ?? artistArt(topArtist.value));

const activeCover = ref<string | null>(null);
useCoverAccent(() => activeCover.value);

const monthPlays = computed(() => {
  const out = Array.from({ length: curMonth.value + 1 }, () => 0);
  for (const p of days.value) {
    const d = new Date(p.bucket * 86_400_000);
    if (d.getUTCFullYear() === year.value && d.getUTCMonth() <= curMonth.value) out[d.getUTCMonth()] += p.plays;
  }
  return out;
});
const monthMax = computed(() => Math.max(1, ...monthPlays.value));
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthCells = computed(() =>
  MONTHS.map((name, m) => ({
    name,
    future: m > curMonth.value,
    plays: monthPlays.value[m] ?? 0,
    artist: monthTops.value[m] ?? null,
  })),
);
const loudestMonth = computed(() => {
  const i = monthPlays.value.indexOf(monthMax.value);
  return i < 0 || !monthTops.value[i] ? null : { name: MONTHS[i], artist: monthTops.value[i]! };
});

const biggestDay = computed(() => {
  let best: TimePoint | null = null;
  for (const p of days.value) if (!best || p.plays > best.plays) best = p;
  if (!best || best.plays === 0) return null;
  return {
    label: new Date(best.bucket * 86_400_000).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" }),
    plays: best.plays,
    ...dayWindow(best.bucket),
  };
});

async function loadBiggestDayArt() {
  bigDayCovers.value = [];
  const d = biggestDay.value;
  if (!d) return;
  try {
    const top = await api.topTracks({ from: d.from, to: d.to, limit: 3 });
    bigDayCovers.value = top.filter((t) => t.hasCoverArt).map((t) => t.id);
  } catch {
    bigDayCovers.value = [];
  }
}

const sessionCovers = computed(() =>
  (longest.value?.tracks ?? []).filter((t) => t.hasCoverArt).slice(0, 3).map((t) => t.id),
);
const peak = computed(() => (hourly.value.some((v) => v > 0) ? peakHour(hourly.value) : null));
const PLACEHOLDER_GENRES = new Set(["music", "other", "others", "unknown", "misc", "miscellaneous", "none"]);
const cardGenre = computed(() => {
  const total = totals.value?.plays ?? 0;
  const g = genres.value.find((x) => !PLACEHOLDER_GENRES.has(x.genre.trim().toLowerCase()));
  return g && total > 0 && g.plays * 4 >= total ? g.genre : null;
});
const longestLabel = computed(() => {
  if (!longest.value) return null;
  return { dur: formatDuration(longest.value.seconds), tracks: longest.value.trackCount, date: gridDay(longest.value.startedAt, { month: "long", day: "numeric" }) };
});

const countdown = computed(() => artists.value.slice().reverse());
const COUNT_BASE = 5;
const countIdx = ref(0);
const countActive = computed(() => countdown.value[Math.min(countIdx.value, countdown.value.length - 1)] ?? null);
const countRank = computed(() => countdown.value.length - Math.min(countIdx.value, countdown.value.length - 1));
const countEl = ref<HTMLElement | null>(null);
watch(() => artistArt(countActive.value), (c) => { if (c) activeCover.value = c; });
const finaleIdx = computed(() => COUNT_BASE + 1);
const chapterCount = computed(() => COUNT_BASE + Math.max(1, countdown.value.length) + 1);

const SPAN_WORDS = ["One month", "Two months", "Three months", "Four months", "Five months", "Six months", "Seven months", "Eight months", "Nine months", "Ten months", "Eleven months", "Twelve months"];
const introLine = computed(() => {
  const active = days.value.filter((p) => p.plays > 0);
  const spanDays = active.length ? active[active.length - 1].bucket - active[0].bucket + 1 : 0;
  const span = spanDays >= 28 ? SPAN_WORDS[Math.max(1, Math.min(12, Math.round(spanDays / 30.44))) - 1] : null;
  const n = totals.value?.distinctArtists ?? 0;
  if (n === 1) return span ? `${span}, one artist on repeat.` : "One artist on repeat.";
  const artistsText = `${formatNumber(n)} artists, and one of them mattered more than the rest.`;
  return span ? `${span}, ${artistsText}` : artistsText;
});

const yearValues = computed(() => days.value.map((p) => p.plays));
const yearLabels = computed(() =>
  days.value.map((p) => new Date(p.bucket * 86_400_000).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })),
);

const scrollEl = ref<HTMLElement | null>(null);
const active = ref(0);
let observer: IntersectionObserver | null = null;

const reduceMotion = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
let parallaxRaf = 0;
function updateParallax() {
  parallaxRaf = 0;
  const root = scrollEl.value;
  if (!root) return;
  const h = root.clientHeight || 1;
  if (!reduceMotion) {
    for (const el of root.querySelectorAll<HTMLElement>("[data-chapter]")) {
      const r = el.getBoundingClientRect();
      const p = (r.top + r.height / 2 - h / 2) / h;
      el.style.setProperty("--p", String(Math.max(-1.5, Math.min(1.5, p)).toFixed(3)));
    }
  }
  const c = countEl.value;
  if (c && countdown.value.length) {
    const top = c.getBoundingClientRect().top;
    const step = Math.floor((-top + h * 0.5) / h);
    countIdx.value = Math.max(0, Math.min(countdown.value.length - 1, step));
  }
}
function onScroll() {
  updateActiveDot();
  if (parallaxRaf) return;
  parallaxRaf = requestAnimationFrame(updateParallax);
}
function updateActiveDot() {
  const root = scrollEl.value;
  if (!root) return;
  const h = root.clientHeight || 1;
  const c = countEl.value;
  if (c) {
    const top = c.getBoundingClientRect().top;
    if (top <= h * 0.5 && top + c.offsetHeight > h * 0.5) {
      active.value = COUNT_BASE + Math.max(0, Math.min(countdown.value.length - 1, Math.floor((-top + h * 0.5) / h)));
      return;
    }
    if (top + c.offsetHeight <= h * 0.5) {
      active.value = COUNT_BASE + Math.max(1, countdown.value.length);
      return;
    }
  }
  active.value = Math.max(0, Math.min(COUNT_BASE - 1, Math.round(root.scrollTop / h)));
}

onMounted(() => {
  void useUserStore().init();
  if (!loading.value) void nextTick(observeChapters);
});
onBeforeUnmount(() => {
  dropCards();
  resetTilt();
  observer?.disconnect();
  if (parallaxRaf) cancelAnimationFrame(parallaxRaf);
  closeYears();
});

function observeChapters() {
  observer?.disconnect();
  if (!scrollEl.value) return;
  observer = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      const el = e.target as HTMLElement;
      el.classList.add("seen");
      const cover = el.dataset.cover;
      if (cover !== undefined) activeCover.value = cover || null;
    }
  }, { root: scrollEl.value, threshold: 0.4 });
  for (const s of scrollEl.value.querySelectorAll<HTMLElement>("[data-chapter]")) observer.observe(s);
  updateParallax();
  updateActiveDot();
}

function goTo(i: number) {
  const root = scrollEl.value;
  if (!root) return;
  const h = root.clientHeight || 1;
  const n = Math.max(1, countdown.value.length);
  if (i >= COUNT_BASE && i < COUNT_BASE + n && countEl.value) {
    root.scrollTo({ top: countEl.value.offsetTop + (i - COUNT_BASE) * h, behavior: "smooth" });
    return;
  }
  if (i >= COUNT_BASE + n) {
    root.querySelector<HTMLElement>("[data-finale]")?.scrollIntoView({ behavior: "smooth" });
    return;
  }
  root.querySelector<HTMLElement>(`[data-idx="${i}"]`)?.scrollIntoView({ behavior: "smooth" });
}
function shareOfYear(plays: number): string {
  const total = totals.value?.plays ?? 0;
  if (!total) return "";
  const pct = (plays / total) * 100;
  return pct >= 1 ? `${pct.toFixed(1)}%` : `${pct.toFixed(2)}%`;
}
function runOfListening(d: EntityDetail | undefined): string | null {
  if (!d || d.firstPlayedAt === null || d.lastPlayedAt === null) return null;
  const f = (ts: number) => gridDay(ts, { month: "short", day: "numeric" });
  return `${f(d.firstPlayedAt)} → ${f(d.lastPlayedAt)}`;
}
function playArtistTrack(artistId: string, i: number) {
  const rel = details.value[artistId]?.related ?? [];
  if (!rel.length) return;
  player.playQueue(
    rel.map((r) => ({ id: r.id, title: r.title, artist: r.artist, coverId: r.hasCoverArt ? r.id : null, artistId: r.artistId, artists: r.artists })),
    i,
  );
}
function playYear() {
  if (!tracks.value.length) return;
  player.playQueue(
    tracks.value.map((t) => ({ id: t.id, title: t.title, artist: t.artist, coverId: t.hasCoverArt ? t.id : null, artistId: t.artistId, artists: t.artists })),
    0,
  );
}

const CARD_FORMATS: { id: CardFormat; label: string; ratio: string }[] = [
  { id: "feed", label: "Post", ratio: "4:5" },
  { id: "story", label: "Story", ratio: "9:16" },
];
function dropCards() {
  for (const c of Object.values(cards.value)) if (c) URL.revokeObjectURL(c.url);
  cards.value = {};
  cardGen = -1;
  rendering.value = false;
}
function cardData(): WrappedCardData | null {
  const t = totals.value;
  if (!t) return null;
  const art = topArtist.value;
  const artImage = artistArt(art);
  const loud = loudestMonth.value;
  return {
    year: year.value,
    plays: t.plays,
    seconds: t.seconds,
    distinctArtists: t.distinctArtists,
    topArtist: art ? cleanArtist(art.name) : NO_VALUE,
    artistImage: artImage ? coverUrl(artImage, 300) : null,
    paletteCover: heroCover.value ? coverUrl(heroCover.value, 64) : null,
    wall: mosaic.value.map((id) => coverUrl(id, 300)),
    tracks: tracks.value.map((tr) => ({ title: tr.title, artist: cleanArtist(tr.artist), plays: tr.plays, cover: tr.hasCoverArt ? coverUrl(tr.id, 160) : null })),
    genre: cardGenre.value,
    hourly: hourly.value,
    peakHour: peak.value,
    peakDay: biggestDay.value?.label ?? null,
    loudestMonth: loud && monthPlays.value.filter((v) => v > 0).length > 1 ? { month: loud.name, artist: cleanArtist(loud.artist.name) } : null,
    longest: longestLabel.value ? { duration: longestLabel.value.dur, date: longestLabel.value.date } : null,
  };
}
function makeCards(): Promise<void> {
  const data = cardData();
  if (cardGen === loadGen || !data) return cardJob;
  const gen = loadGen;
  cardGen = gen;
  rendering.value = true;
  const order: CardFormat[] = cardFormat.value === "story" ? ["story", "feed"] : ["feed", "story"];
  cardJob = (async () => {
    try {
      for (const format of order) {
        if (cards.value[format]) continue;
        const blob = await cardBlob(await renderWrappedCard(data, format));
        if (gen !== loadGen) return;
        cards.value = { ...cards.value, [format]: { blob, url: URL.createObjectURL(blob) } };
      }
    } catch {
      if (gen === loadGen) cardGen = -1;
    } finally {
      if (gen === loadGen) rendering.value = false;
    }
  })();
  return cardJob;
}
async function download() {
  await makeCards();
  const c = cards.value[cardFormat.value];
  if (c) downloadCard(c.blob, year.value, cardFormat.value);
}
const canShareFiles = (() => {
  try {
    return typeof navigator !== "undefined" && typeof navigator.canShare === "function"
      && navigator.canShare({ files: [new File([""], "card.png", { type: "image/png" })] });
  } catch {
    return false;
  }
})();
function shareCard() {
  const c = cards.value[cardFormat.value];
  if (!c) return;
  const file = new File([c.blob], cardFileName(year.value, cardFormat.value), { type: "image/png" });
  navigator.share({ files: [file], title: `My ${year.value} in sound` }).catch(() => {});
}
const backdropUrl = computed(() => cards.value.feed?.url ?? cards.value.story?.url ?? null);
const tilt = ref({ rx: 0, ry: 0, gx: 50, gy: 50, on: false });
let tiltRaf = 0;
let tiltAt: { el: HTMLElement; x: number; y: number } | null = null;
const tiltStyle = computed(() => ({
  "--rx": `${tilt.value.rx.toFixed(2)}deg`,
  "--ry": `${tilt.value.ry.toFixed(2)}deg`,
  "--gx": `${tilt.value.gx.toFixed(1)}%`,
  "--gy": `${tilt.value.gy.toFixed(1)}%`,
  "--shine": tilt.value.on ? "1" : "0",
}));
function applyTilt() {
  tiltRaf = 0;
  if (!tiltAt) return;
  const r = tiltAt.el.getBoundingClientRect();
  const px = Math.min(1, Math.max(0, (tiltAt.x - r.left) / (r.width || 1)));
  const py = Math.min(1, Math.max(0, (tiltAt.y - r.top) / (r.height || 1)));
  tilt.value = { rx: (0.5 - py) * 9, ry: (px - 0.5) * 11, gx: px * 100, gy: py * 100, on: true };
}
function onPrintMove(e: PointerEvent, id: CardFormat) {
  if (reduceMotion || e.pointerType !== "mouse" || id !== cardFormat.value) return;
  tiltAt = { el: e.currentTarget as HTMLElement, x: e.clientX, y: e.clientY };
  if (!tiltRaf) tiltRaf = requestAnimationFrame(applyTilt);
}
function resetTilt() {
  tiltAt = null;
  if (tiltRaf) { cancelAnimationFrame(tiltRaf); tiltRaf = 0; }
  tilt.value = { rx: 0, ry: 0, gx: 50, gy: 50, on: false };
}
function pickFormat(id: CardFormat) {
  if (id === cardFormat.value) return;
  resetTilt();
  cardFormat.value = id;
}
</script>

<template>
  <div class="fixed inset-0 bg-bg text-text">
    <div v-if="loading" class="grid h-full place-items-center">
      <div class="text-center">
        <div class="label-wide">{{ year }}</div>
        <div class="mt-4 text-sm text-faint">Counting your year…</div>
      </div>
    </div>

    <div v-else-if="isEmpty" class="grid h-full place-items-center px-6 text-center">
      <div>
        <h1 class="text-3xl font-black tracking-tight">Wrapped</h1>
        <p class="mx-auto mt-3 max-w-[42ch] text-sm text-muted">{{ isThisYear ? "Not enough listening this year yet. Your year in review fills in as Spindle tracks more plays." : `No tracked listening in ${year}.` }}</p>
        <button class="mt-7 rounded-full border border-line px-5 py-2 text-sm font-semibold text-muted transition-colors hover:text-text" @click="router.push('/')">Back to Spindle</button>
      </div>
    </div>

    <template v-else>
      <div class="fixed right-5 top-5 z-30 flex items-center gap-2">
        <div v-if="availableYears.length > 1" class="hidden items-center gap-0.5 rounded-full border border-[oklch(0.97_0.02_80/0.22)] bg-[oklch(0.12_0.02_50/0.5)] p-1 backdrop-blur lg:flex">
          <button v-for="y in availableYears" :key="y" @click="goYear(y)"
            class="tabular flex-none rounded-full px-2.5 py-1 text-xs font-bold transition-colors"
            :class="y === year ? '' : 'text-[oklch(0.97_0.02_80/0.6)] hover:bg-[oklch(0.97_0.02_80/0.1)] hover:text-white'"
            :style="y === year ? { background: 'var(--accent)', color: 'oklch(0.22 0.03 55)' } : {}">{{ y }}</button>
        </div>

        <div v-if="availableYears.length > 1" ref="yearsWrap" class="relative lg:hidden">
          <button
            class="tabular flex h-10 items-center gap-1.5 rounded-full border border-[oklch(0.97_0.02_80/0.25)] bg-[oklch(0.12_0.02_50/0.45)] pl-4 pr-3 text-sm font-bold text-white backdrop-blur transition-colors hover:bg-[oklch(0.12_0.02_50/0.75)]"
            aria-haspopup="menu" :aria-expanded="yearsOpen" @click="toggleYears">
            {{ year }}
            <svg viewBox="0 0 24 24" class="h-3.5 w-3.5 text-[oklch(0.97_0.02_80/0.65)] transition-transform duration-200" :class="yearsOpen ? 'rotate-180' : ''"
              fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
          </button>
          <div v-if="yearsOpen" class="year-pop absolute right-0 top-[calc(100%+8px)] grid max-h-[min(60vh,22rem)] w-52 grid-cols-3 gap-1 overflow-y-auto overscroll-contain rounded-2xl border border-[oklch(0.97_0.02_80/0.2)] bg-[oklch(0.1_0.02_50/0.86)] p-1.5 shadow-2xl backdrop-blur-xl" role="menu">
            <button v-for="y in availableYears" :key="y" role="menuitem" @click="goYear(y)"
              class="tabular rounded-xl px-3 py-2 text-sm font-bold transition-colors"
              :class="y === year ? '' : 'text-[oklch(0.97_0.02_80/0.62)] hover:bg-[oklch(0.97_0.02_80/0.1)] hover:text-white'"
              :style="y === year ? { background: 'var(--accent)', color: 'oklch(0.22 0.03 55)' } : {}">{{ y }}</button>
          </div>
        </div>
        <button
          class="grid h-10 w-10 flex-none place-items-center rounded-full border border-[oklch(0.97_0.02_80/0.25)] bg-[oklch(0.12_0.02_50/0.45)] text-white backdrop-blur transition-colors hover:bg-[oklch(0.12_0.02_50/0.75)]"
          aria-label="Close Wrapped" @click="router.push('/')">
          <svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      </div>

      <nav class="fixed right-6 top-1/2 z-30 hidden -translate-y-1/2 flex-col gap-2.5 sm:flex" aria-label="Chapters">
        <button v-for="i in chapterCount" :key="i" class="h-2 w-2 rounded-full transition-all duration-300"
          :style="active === i - 1
            ? { background: 'var(--accent)', transform: 'scale(1.6)' }
            : { background: 'oklch(0.97 0.02 80 / 0.28)' }"
          :aria-label="`Chapter ${i}`" @click="goTo(i - 1)" />
      </nav>

      <div ref="scrollEl" class="h-full snap-y snap-mandatory overflow-y-auto overflow-x-hidden" @scroll.passive="onScroll">
        <section data-chapter data-idx="0" :data-cover="heroCover ?? ''"
          class="ch seen relative flex h-dvh snap-start items-center justify-center overflow-hidden">
          <div class="mosaic absolute inset-0" aria-hidden="true">
            <div class="mosaic-grid">
              <img v-for="(id, i) in mosaic" :key="id + i" :src="coverUrl(id, 200)" alt="" loading="lazy" class="h-full w-full object-cover" />
            </div>
          </div>
          <div class="absolute inset-0" style="background:radial-gradient(ellipse at center, oklch(0.14 0.02 50 / 0.62) 0%, oklch(0.13 0.02 50 / 0.9) 70%)" />
          <div class="intro-wash absolute inset-0" aria-hidden="true" />
          <div class="drift relative px-6 text-center">
            <div class="label-wide">{{ year }}</div>
            <h1 class="mt-5 text-[clamp(2.5rem,7vw,5.5rem)] font-black leading-[0.95] tracking-tight">Your year in sound</h1>
            <p class="mx-auto mt-5 max-w-[38ch] text-sm text-muted sm:text-base">{{ introLine }}</p>
            <div class="scroll-cue mt-16 inline-flex flex-col items-center gap-2 text-xs font-semibold text-faint">
              <span>scroll</span>
              <svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M6 13l6 6 6-6" /></svg>
            </div>
          </div>
        </section>

        <section data-chapter data-idx="1" :data-cover="heroCover ?? ''"
          class="ch relative flex h-dvh snap-start flex-col justify-center overflow-hidden">
          <CoverBackdrop :id="heroCover" :tint="0.68" />
          <div class="drift relative">
            <div class="px-6 sm:px-12">
              <div class="label">The year, day by day</div>
              <div v-if="biggestDay" class="mt-3 text-[clamp(1.5rem,4vw,3rem)] font-black leading-tight tracking-tight">
                It peaked on <span :style="{ color: 'var(--accent)' }">{{ biggestDay.label }}</span>
              </div>
            </div>
            <div class="year-line mt-10 w-full">
              <LineArea :values="yearValues" :labels="yearLabels" :height="260" />
            </div>
            <div class="mt-4 flex justify-between px-6 label-sm sm:px-12">
              <span>{{ yearLabels[0] }}</span>
              <span class="tabular">{{ formatNumber(totals?.plays ?? 0) }} plays across {{ yearValues.length }} days</span>
              <span>{{ yearLabels[yearLabels.length - 1] }}</span>
            </div>
          </div>
        </section>

        <section data-chapter data-idx="2" :data-cover="artistArt(loudestMonth?.artist) ?? heroCover ?? ''"
          class="ch relative flex h-dvh snap-start flex-col justify-center overflow-hidden px-6 py-16 sm:px-12">
          <CoverBackdrop :id="artistArt(loudestMonth?.artist) ?? heroCover" :tint="0.62" />
          <div class="drift relative">
          <div class="label mb-8">Month by month</div>
          <div class="grid grid-cols-4 gap-2.5 sm:grid-cols-6 lg:gap-3">
            <div v-for="(c, m) in monthCells" :key="m"
              class="tile group relative aspect-square overflow-hidden rounded-xl"
              :style="{ animationDelay: `${m * 0.04}s` }"
              :title="c.future ? `${c.name}, still to come` : `${c.name} · ${formatNumber(c.plays)} ${c.plays === 1 ? 'play' : 'plays'}${c.artist ? ' · ' + cleanArtist(c.artist.name) : ''}`">
              <template v-if="c.future">
                <div class="absolute inset-0 rounded-xl border border-dashed border-line/70" />
                <div class="absolute inset-x-0 bottom-0 p-2.5">
                  <div class="text-[11px] font-black uppercase tracking-wider text-faint/60">{{ c.name.slice(0, 3) }}</div>
                </div>
              </template>
              <template v-else>
                <CoverArt v-if="c.artist && artistArt(c.artist)" :id="artistArt(c.artist)" :name="cleanArtist(c.artist.name)" :size="300"
                  class="absolute inset-0 h-full w-full transition-transform duration-500 ease-out group-hover:scale-105"
                  :style="{ opacity: 0.72 + 0.28 * (c.plays / monthMax) }" />
                <div v-else class="absolute inset-0 bg-surface" />
                <div class="absolute inset-0" style="background:linear-gradient(180deg,transparent 40%,oklch(0.12 0.02 50 / 0.9) 100%)" />
                <div v-if="c.plays === monthMax" class="absolute inset-0 rounded-xl" :style="{ boxShadow: 'inset 0 0 0 2px var(--accent)' }" />
                <div class="absolute inset-x-0 bottom-0 p-2.5">
                  <div class="text-[11px] font-black uppercase tracking-wider text-white">{{ c.name.slice(0, 3) }}</div>
                  <div class="tabular text-[10px] font-semibold" style="color:oklch(0.97 0.02 80 / 0.75)">{{ formatNumber(c.plays) }}</div>
                </div>
              </template>
            </div>
          </div>
          <div v-if="loudestMonth" class="mt-8 text-sm text-muted">
            <span class="text-faint">Loudest month:</span>
            <span class="font-semibold text-text"> {{ loudestMonth.name }}</span>
            <span class="text-faint"> with </span>
            <span class="font-semibold text-text">{{ cleanArtist(loudestMonth.artist.name) }}</span>
          </div>
          </div>
        </section>

        <section data-chapter data-idx="3" :data-cover="heroCover ?? ''"
          class="ch relative flex h-dvh snap-start items-center overflow-hidden px-6 sm:px-12">
          <CoverBackdrop :id="heroCover" :tint="0.66" />
          <div class="drift relative grid w-full items-center gap-10 lg:grid-cols-[1fr_auto] lg:gap-16">
            <div class="min-w-0">
              <div class="label">Your listening clock</div>
              <div v-if="peak !== null" class="tabular mt-3 text-[clamp(3.5rem,11vw,8rem)] font-black leading-[0.85] tracking-tight"
                :style="{ color: 'var(--accent)' }">{{ String(peak).padStart(2, '0') }}:00</div>
              <p class="mt-4 max-w-[36ch] text-sm text-muted sm:text-base">
                Every hour of the day, sized by how much you played in it. Yours peaks
                {{ peak !== null && peak >= 5 && peak < 12 ? 'in the morning' : peak !== null && peak < 17 ? 'in the afternoon' : peak !== null && peak < 22 ? 'in the evening' : 'late' }}.
              </p>
            </div>
            <div class="clock-big mx-auto w-[min(74vw,54vh)] flex-none">
              <RadialClock :hours="hourly" :stagger="0.055" :label-step="3" :peak="peak" class="w-full" />
            </div>
          </div>
        </section>

        <section data-chapter data-idx="4" :data-cover="heroCover ?? ''"
          class="ch relative flex h-dvh snap-start flex-col justify-center overflow-hidden px-6 sm:px-12">
          <CoverBackdrop :id="heroCover" :tint="0.58" />
          <div class="drift relative w-full">
            <div class="label mb-8">For the record</div>
            <div class="flex flex-col">
              <div v-if="biggestDay" class="record-row flex flex-wrap items-center justify-between gap-6 border-t border-line/50 py-7">
                <div class="min-w-0">
                  <div class="label">Biggest day</div>
                  <div class="mt-2 text-[clamp(2rem,6vw,4.5rem)] font-black leading-[0.95] tracking-tight" :style="{ color: 'var(--accent)' }">{{ biggestDay.label }}</div>
                  <div class="tabular mt-2 text-sm font-semibold text-muted">{{ formatNumber(biggestDay.plays) }} plays in a single day</div>
                </div>
                <div class="flex flex-none -space-x-5">
                  <CoverArt v-for="id in bigDayCovers" :key="id" :id="id" :size="300"
                    class="h-24 w-24 flex-none rounded-xl ring-2 ring-[oklch(0.13_0.02_50/0.75)] sm:h-28 sm:w-28" />
                </div>
              </div>
              <div v-if="longestLabel" class="record-row flex flex-wrap items-center justify-between gap-6 border-t border-line/50 py-7">
                <div class="min-w-0">
                  <div class="label">Longest session</div>
                  <div class="tabular mt-2 text-[clamp(2rem,6vw,4.5rem)] font-black leading-[0.95] tracking-tight">{{ longestLabel.dur }}</div>
                  <div class="mt-2 text-sm text-muted">{{ longestLabel.tracks }} {{ longestLabel.tracks === 1 ? 'track' : 'tracks' }} straight on {{ longestLabel.date }}</div>
                </div>
                <div class="flex flex-none -space-x-5">
                  <CoverArt v-for="id in sessionCovers" :key="id" :id="id" :size="300"
                    class="h-24 w-24 flex-none rounded-xl ring-2 ring-[oklch(0.13_0.02_50/0.75)] sm:h-28 sm:w-28" />
                </div>
              </div>
              <div v-if="totals" class="record-row flex flex-wrap items-center justify-between gap-6 border-t border-b border-line/50 py-7">
                <div class="min-w-0">
                  <div class="label">Busiest habit</div>
                  <div class="tabular mt-2 text-[clamp(2rem,6vw,4.5rem)] font-black leading-[0.95] tracking-tight">{{ totals.avgPlaysPerActiveDay.toFixed(1) }}</div>
                  <div class="mt-2 text-sm text-muted">songs on an average day you listened</div>
                </div>
                <div class="tabular text-right text-sm text-muted">
                  <div><span class="font-black text-text">{{ formatNumber(totals.distinctTracks) }}</span> different tracks</div>
                  <div class="mt-1"><span class="font-black text-text">{{ formatNumber(totals.distinctAlbums) }}</span> albums</div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section v-if="countActive" ref="countEl" class="relative"
          :style="{ height: countdown.length * 100 + 'dvh' }">
          <div v-for="(a, i) in countdown" :key="'snap-' + a.artistId"
            class="pointer-events-none absolute left-0 w-px snap-start"
            :style="{ top: i * 100 + 'dvh', height: '100dvh' }" />

          <div data-chapter :data-idx="COUNT_BASE" :data-cover="artistArt(countActive) ?? ''"
            class="ch seen sticky top-0 flex h-dvh items-center overflow-hidden px-6 sm:px-12">
            <CoverBackdrop :id="artistArt(countActive)" :tint="0.42" />

            <div class="pointer-events-none absolute inset-0 grid place-items-center" aria-hidden="true">
              <span :key="'ghost-' + countIdx" class="ghost-rank tabular">{{ countRank }}</span>
            </div>

            <div class="relative grid w-full items-center gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-16">
              <div class="flex flex-col items-start gap-7 sm:flex-row sm:items-center sm:gap-10">
                <VinylHero :key="'art-' + countIdx" :id="artistArt(countActive)" :name="cleanArtist(countActive.name)"
                  class="swap-art w-[46vw] max-w-[230px] flex-none sm:w-[26vh]" />
                <div :key="'txt-' + countIdx" class="swap-txt min-w-0">
                  <div class="label label-over">
                    {{ countRank === 1 ? `Your artist of ${year}` : `No. ${countRank}` }}
                  </div>
                  <RouterLink :to="`/artists/${countActive.artistId}`"
                    class="mt-2 block text-3xl font-black leading-[0.95] text-white hover:underline sm:text-5xl"
                    style="text-shadow:0 2px 28px oklch(0.1 0.02 40 / 0.55)">{{ cleanArtist(countActive.name) }}</RouterLink>
                  <div class="tabular mt-3 text-sm font-semibold" style="color:oklch(0.97 0.02 80 / 0.8)">
                    {{ formatNumber(countActive.plays) }} {{ countActive.plays === 1 ? 'play' : 'plays' }} · {{ formatDuration(countActive.seconds) }}
                  </div>
                  <div class="mt-5 flex flex-wrap gap-x-7 gap-y-3">
                    <div>
                      <div class="tabular text-xl font-black" :style="{ color: 'var(--accent)' }">{{ shareOfYear(countActive.plays) }}</div>
                      <div class="label-sm label-over mt-0.5">of your year</div>
                    </div>
                    <div v-if="runOfListening(details[countActive.artistId])">
                      <div class="tabular text-xl font-black text-white">{{ runOfListening(details[countActive.artistId]) }}</div>
                      <div class="label-sm label-over mt-0.5">first to last play</div>
                    </div>
                  </div>
                </div>
              </div>

              <div v-if="details[countActive.artistId]?.related?.length" :key="'trk-' + countIdx" class="swap-list min-w-0">
                <div class="label label-over mb-3">Most played by {{ cleanArtist(countActive.name) }}</div>
                <div class="flex flex-col">
                  <button v-for="(r, ri) in details[countActive.artistId].related.slice(0, 5)" :key="r.id"
                    class="trk flex w-full items-center gap-3 rounded-lg border-b border-[oklch(0.97_0.02_80/0.12)] px-2 py-2.5 text-left transition-colors last:border-0 hover:bg-[oklch(0.97_0.02_80/0.1)]"
                    @click="playArtistTrack(countActive!.artistId, ri)">
                    <span class="tabular w-4 flex-none text-right text-[11px] font-bold" style="color:oklch(0.97 0.02 80 / 0.5)">{{ ri + 1 }}</span>
                    <CoverArt :id="r.hasCoverArt ? r.id : null" :name="r.title" :size="80" class="h-9 w-9 flex-none rounded" />
                    <span class="min-w-0 flex-1 truncate text-[13.5px] font-semibold text-white">{{ r.title }}</span>
                    <span class="tabular flex-none text-[12.5px] font-semibold" style="color:oklch(0.97 0.02 80 / 0.75)">{{ formatNumber(r.plays) }}</span>
                  </button>
                </div>
                <div v-if="details[countActive.artistId].history?.length" class="mt-5">
                  <div class="label-sm label-over mb-2">Across the year</div>
                  <LineArea :values="details[countActive.artistId].history.map((h) => h.plays)" :height="70" />
                </div>
              </div>
            </div>
          </div>
        </section>

        <section data-chapter data-finale :data-idx="finaleIdx" :data-cover="heroCover ?? ''"
          class="ch relative flex h-dvh snap-start flex-col overflow-hidden px-5 pb-6 pt-20 sm:px-12 sm:pb-10 sm:pt-14">
          <CoverBackdrop v-if="!backdropUrl" :id="heroCover" :tint="0.55" />
          <template v-else>
            <img :src="backdropUrl" alt="" aria-hidden="true" class="finale-wash pointer-events-none absolute inset-0 h-full w-full object-cover" />
            <div class="pointer-events-none absolute inset-0" style="background:linear-gradient(180deg, oklch(0.13 0.02 50 / 0.22) 0%, oklch(0.12 0.02 50 / 0.42) 50%, oklch(0.1 0.02 50 / 0.86) 100%)" />
          </template>
          <div class="drift relative flex min-h-0 flex-1 flex-col">
            <div class="prints relative min-h-0 flex-1">
              <button v-for="f in CARD_FORMATS" :key="f.id" type="button"
                class="print" :class="[`print-${f.id}`, cardFormat === f.id ? 'is-front' : 'is-back']"
                :aria-pressed="cardFormat === f.id" :aria-label="`${f.label} format, ${f.ratio}`"
                @click="pickFormat(f.id)" @pointermove="onPrintMove($event, f.id)" @pointerleave="resetTilt">
                <span class="print-in">
                  <span class="print-face" :class="{ tilting: tilt.on && cardFormat === f.id }" :style="cardFormat === f.id ? tiltStyle : undefined">
                    <img v-if="cards[f.id]" :src="cards[f.id]!.url" :alt="`Your ${year} Wrapped card, ${f.label.toLowerCase()} format`" class="block h-full w-full" draggable="false" />
                    <span v-else class="grid h-full w-full place-items-center text-xs font-semibold text-faint">{{ rendering ? 'Rendering…' : 'No card yet' }}</span>
                    <span class="shine" aria-hidden="true" />
                  </span>
                </span>
                <span class="print-tag tabular" :style="cardFormat === f.id ? { background: 'var(--accent)', color: 'oklch(0.22 0.03 55)' } : {}">
                  {{ f.label }} <span class="opacity-60">{{ f.ratio }}</span>
                </span>
              </button>
            </div>
            <div class="relative mt-9 flex flex-wrap items-end justify-between gap-x-10 gap-y-4">
              <div class="min-w-0">
                <div class="label-wide">All of it, in the end</div>
                <h2 class="mt-2 text-[clamp(1.6rem,3.4vw,2.75rem)] font-black leading-none tracking-tight">Your {{ year }}, in one picture</h2>
              </div>
              <div class="flex flex-wrap items-center gap-2.5">
                <button
                  class="inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-bold text-[color:var(--color-bg)] transition-transform duration-150 hover:scale-[1.03] active:scale-95 disabled:opacity-60"
                  :style="{ background: 'var(--accent)' }" :disabled="!cards[cardFormat] && rendering" @click="download">
                  <svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12M6 11l6 6 6-6" /><path d="M5 21h14" /></svg>
                  {{ cards[cardFormat] ? `Download ${cardFormat === 'story' ? 'story' : 'post'}` : rendering ? 'Rendering…' : 'Render card' }}
                </button>
                <button v-if="canShareFiles"
                  class="finale-btn inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-bold transition-colors disabled:opacity-60"
                  :disabled="!cards[cardFormat]" @click="shareCard">
                  <svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V3M7 8l5-5 5 5" /><path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" /></svg>
                  Share
                </button>
                <button class="finale-btn inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-bold transition-colors" @click="playYear">
                  <svg viewBox="0 0 24 24" class="h-4 w-4" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>
                  Play your year
                </button>
                <button class="rounded-full px-4 py-2.5 text-sm font-bold text-[oklch(0.97_0.02_80/0.6)] transition-colors hover:text-white" @click="router.push('/')">Back to Spindle</button>
              </div>
            </div>
          </div>
        </section>
      </div>
    </template>
  </div>
</template>

<style scoped>
.ch { opacity: 0; transition: opacity 0.6s var(--ease-out-quint); }
.ch.seen { opacity: 1; }

.mosaic { overflow: hidden; }
.mosaic-grid {
  display: grid;
  grid-template-columns: repeat(8, 1fr);
  width: 150%;
  height: 150%;
  margin: -12% 0 0 -25%;
  animation: drift 48s linear infinite alternate;
}
@keyframes drift {
  from { transform: translate3d(0, 0, 0) scale(1.02); }
  to   { transform: translate3d(4%, -5%, 0) scale(1.12); }
}
.scroll-cue { animation: cue 2.4s var(--ease-out-quint) infinite; }
@keyframes cue {
  0%, 100% { opacity: 0.45; transform: translateY(0); }
  50%      { opacity: 1; transform: translateY(4px); }
}

.seen .tile { animation: deal 0.5s var(--ease-out-quint) backwards; }
@keyframes deal {
  from { opacity: 0; transform: translateY(10px) scale(0.9); }
  to   { opacity: 1; transform: none; }
}

.seen .record-row { animation: slide 0.55s var(--ease-out-quint) backwards; }
.seen .record-row:nth-child(2) { animation-delay: 0.09s; }
.seen .record-row:nth-child(3) { animation-delay: 0.18s; }
@keyframes slide {
  from { opacity: 0; transform: translateX(-22px); }
  to   { opacity: 1; transform: none; }
}

.drift { transform: translate3d(0, calc(var(--p, 0) * -22px), 0); will-change: transform; }

.intro-wash {
  background:
    radial-gradient(60% 55% at 18% 22%, var(--accent-2) 0%, transparent 65%),
    radial-gradient(55% 50% at 82% 78%, var(--accent-3) 0%, transparent 65%);
  opacity: 0.42;
  animation: wash 34s ease-in-out infinite alternate;
}
@keyframes wash {
  from { transform: scale(1) translate3d(0, 0, 0); opacity: 0.32; }
  to   { transform: scale(1.25) translate3d(-4%, 3%, 0); opacity: 0.5; }
}

.finale-wash { object-position: 50% 0%; filter: blur(64px) saturate(1.5); transform: scale(1.25); }
.finale-btn {
  border: 1px solid oklch(0.97 0.02 80 / 0.26);
  background: oklch(0.12 0.02 50 / 0.42);
  color: oklch(0.97 0.02 80 / 0.88);
  backdrop-filter: blur(8px);
}
.finale-btn:hover { background: oklch(0.12 0.02 50 / 0.7); color: oklch(0.99 0.01 80); }

.prints { container: prints / size; }
.print {
  --u: min(0.96cqh, 0.82cqw);
  position: absolute;
  left: 50%;
  top: 50%;
  z-index: 1;
  transform: translate(-50%, -50%) translateX(var(--x)) rotate(var(--r)) scale(var(--s, 1));
  transition: transform 0.7s var(--ease-out-quint), filter 0.5s var(--ease-out-quint);
  -webkit-tap-highlight-color: transparent;
}
.print:focus-visible { outline: none; }
.print:focus-visible .print-face { box-shadow: 0 0 0 3px var(--accent), 0 50px 120px -30px oklch(0.06 0.02 40 / 0.9); }
.print-feed { height: calc(var(--u) * 82); aspect-ratio: 4 / 5; --x: calc(var(--u) * -24.4); --r: -3deg; }
.print-story { height: calc(var(--u) * 94); aspect-ratio: 9 / 16; --x: calc(var(--u) * 30.8); --r: 3.5deg; }
.print.is-front { z-index: 2; cursor: default; }
.print.is-back { --s: 0.94; filter: brightness(0.6) saturate(0.85); cursor: pointer; }
.print.is-back:hover { --s: 0.96; filter: brightness(0.82) saturate(0.95); }
.print-in { display: block; height: 100%; width: 100%; }
.seen .print-in { animation: print-in 0.9s var(--ease-out-quint) backwards; }
.seen .print-story .print-in { animation-delay: 0.1s; }
@keyframes print-in {
  from { opacity: 0; transform: translateY(64px) rotate(-5deg) scale(0.94); }
  to   { opacity: 1; transform: none; }
}
.print-face {
  position: relative;
  display: block;
  height: 100%;
  width: 100%;
  overflow: hidden;
  border-radius: calc(var(--u) * 1.5);
  background: oklch(0.16 0.02 50 / 0.6);
  box-shadow: 0 0 0 1px oklch(0.97 0.02 80 / 0.08), 0 50px 120px -30px oklch(0.06 0.02 40 / 0.9);
  transform: perspective(1400px) rotateX(var(--rx, 0deg)) rotateY(var(--ry, 0deg));
  transition: transform 0.6s var(--ease-out-quint);
}
.print-face.tilting { transition: transform 0.12s linear; }
.shine {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: radial-gradient(circle at var(--gx, 50%) var(--gy, 50%), oklch(0.99 0.01 85 / 0.34), transparent 52%);
  mix-blend-mode: soft-light;
  opacity: var(--shine, 0);
  transition: opacity 0.4s var(--ease-out-quint);
}
.print-tag {
  position: absolute;
  left: 50%;
  bottom: 0;
  transform: translate(-50%, 50%);
  white-space: nowrap;
  border-radius: 9999px;
  padding: 0.3rem 0.8rem;
  font-size: 0.72rem;
  font-weight: 800;
  color: oklch(0.97 0.02 80 / 0.85);
  background: oklch(0.12 0.02 50 / 0.75);
  box-shadow: 0 0 0 1px oklch(0.97 0.02 80 / 0.16);
  transition: background-color 0.3s, color 0.3s;
}
@container prints (orientation: portrait) {
  .print-feed { height: min(80cqh, 98cqw); --x: 0px; --r: -1.5deg; }
  .print-story { height: min(92cqh, 140cqw); --x: 0px; --r: 1.5deg; }
  .print.is-back { --x: 27cqw; --r: 7deg; --s: 0.84; }
  .print.is-back:hover { --s: 0.86; }
}

.year-pop { animation: year-pop 0.18s var(--ease-out-quint) both; transform-origin: top right; }
@keyframes year-pop {
  from { opacity: 0; transform: translateY(-6px) scale(0.96); }
  to   { opacity: 1; transform: none; }
}

.year-line :deep(svg) { width: 100%; }
.seen .year-line { animation: fade 0.5s ease both; }

.clock-big :deep(svg) { width: 100%; height: auto; }

.ghost-rank {
  font-size: min(92vh, 58vw);
  font-weight: 900;
  line-height: 0.75;
  color: transparent;
  -webkit-text-stroke: 2px oklch(0.97 0.02 80 / 0.16);
  animation: ghost-in 0.7s var(--ease-out-quint) both;
}
@keyframes ghost-in {
  from { opacity: 0; transform: scale(1.12); }
  to   { opacity: 1; transform: none; }
}

.swap-art { animation: swap-art 0.6s var(--ease-out-quint) both; }
@keyframes swap-art {
  from { opacity: 0; transform: translateY(22px) scale(0.92) rotate(-8deg); }
  to   { opacity: 1; transform: none; }
}
.swap-txt { animation: slide 0.55s var(--ease-out-quint) both; }
.swap-list { animation: slide 0.55s var(--ease-out-quint) 0.08s both; }

.art { transform: scale(1.08); transition: transform 1.1s var(--ease-out-quint); }
.seen .art { transform: scale(1); }
.seen .trk { animation: slide 0.5s var(--ease-out-quint) backwards; }
.seen .trk:nth-child(1) { animation-delay: 0.22s; }
.seen .trk:nth-child(2) { animation-delay: 0.29s; }
.seen .trk:nth-child(3) { animation-delay: 0.36s; }
.seen .trk:nth-child(4) { animation-delay: 0.43s; }
.seen .trk:nth-child(5) { animation-delay: 0.50s; }

@media (prefers-reduced-motion: reduce) {
  .ch { transition: none; }
  .mosaic-grid, .scroll-cue, .intro-wash { animation: none; }
  .seen .tile, .seen .record-row, .seen .trk { animation: none; }
  .art, .seen .art { transition: none; transform: none; }
  .drift { transform: none; }
  .ghost-rank, .swap-art, .swap-txt, .swap-list, .seen .year-line, .year-pop, .seen .print-in { animation: none; }
  .print, .print-face, .shine { transition: none; }
}
</style>
