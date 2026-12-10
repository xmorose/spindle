function base(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ı/g, "i")
    .replace(/ß/g, "ss")
    .replace(/æ/g, "ae")
    .replace(/œ/g, "oe")
    .replace(/ø/g, "o")
    .replace(/ł/g, "l")
    .replace(/đ/g, "d")
    .replace(/ð/g, "d")
    .replace(/þ/g, "th")
    .replace(/ħ/g, "h")
    .replace(/ŋ/g, "n");
}

export function normArtist(s: string): string {
  return base(s).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

const VERSION = /\b(remix|edit|mix|version|acoustic|live|bootleg|vip|instrumental|extended|radio|slowed|reverb|sped|flip)\b/;
const NOISE = /^(feat|ft|featuring|with|prod)\b|\bremaster(ed)?\b|^(radio (edit|version|mix)|original (mix|version)|extended (mix|version)|extended|album version|single version)$/;
const REWORK = /\b(remix|edit|mix|bootleg|vip|flip)\b/;
const KINDS = ["live", "acoustic", "instrumental", "slowed", "sped"];

function words(s: string): string {
  return s.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function versionOf(part: string): string | null {
  const w = words(part.replace(/\s(feat|ft|featuring)\.?\s.*$/, ""));
  if (!VERSION.test(w) || NOISE.test(w)) return null;
  if (REWORK.test(w)) return w;
  return KINDS.find((k) => new RegExp(`\\b${k}\\b`).test(w)) ?? w;
}

export function isVersion(s: string): boolean {
  return versionOf(base(s)) !== null;
}

export function normTitle(s: string): string {
  const b = base(s);
  if (/^untitled\s*[([]/.test(b)) return words(b);
  const tags: string[] = [];
  const [head, ...tail] = b
    .replace(/[([]([^)\]]*)[)\]]/g, (m, inner: string) => {
      const v = versionOf(inner);
      if (v) tags.push(v);
      return v || NOISE.test(words(inner)) ? " " : m;
    })
    .split(/\s-\s/);
  for (const part of tail) {
    const v = versionOf(part);
    if (v) tags.push(v);
  }
  const title = head.replace(/\s(feat|ft|featuring)\.?\s.*$/, "").replace(/\s\+.*$/, "");
  return words([title, ...tags.sort()].join(" "));
}

export function fuzzyTitleKey(s: string): string {
  return normTitle(s)
    .replace(/\b(the|a|an|of|or|and)\b/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

export function matchKey(artist: string, title: string): string {
  return `${normArtist(artist)} ${normTitle(title)}`;
}
