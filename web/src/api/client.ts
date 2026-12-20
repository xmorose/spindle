import type {
  RangeParams, Totals, ArtistTop, AlbumTop, TrackTop, GenreTop, HeatCell, TimePoint, FlowData, FlowParams, Session, RecentPlay, SearchResult, EntityDetail, AuthStatus,
  CreateShareRequest, CreateShareResponse, PublicShare, AlbumTrack, UsersResponse,
} from "./types";

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; this.name = "ApiError"; }
}
export class AuthError extends ApiError {
  constructor() { super(401, "unauthorized"); this.name = "AuthError"; }
}

let currentUser: string | undefined;
export function setCurrentUser(u?: string): void { currentUser = u || undefined; }

/** Offset (seconds) right now. Older backends only understand this one. */
export const tzOffsetSeconds = -new Date().getTimezoneOffset() * 60;

/** The browser's IANA zone, so the backend can apply summer/winter time per play. */
export const timeZone = (() => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { return ""; }
})();

/** Offset (seconds) that applied at a given moment, daylight saving included. */
export function offsetAt(ts: number): number {
  return -new Date(ts * 1000).getTimezoneOffset() * 60;
}

/** UTC timestamp of local midnight on the given calendar date. */
export function localMidnight(year: number, month: number, day: number): number {
  return new Date(year, month, day).getTime() / 1000;
}

/** Real start/end of a local calendar day; days are 23 or 25 hours long when the clocks change. */
export function dayWindow(dayIndex: number): { from: number; to: number } {
  const d = new Date(dayIndex * 86_400_000);
  const y = d.getUTCFullYear(), m = d.getUTCMonth(), day = d.getUTCDate();
  return { from: localMidnight(y, m, day), to: localMidnight(y, m, day + 1) };
}

function qs(params: RangeParams | FlowParams = {}): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) sp.set(k, String(v));
  if (currentUser && !sp.has("user")) sp.set("user", currentUser);
  if (!sp.has("tz")) sp.set("tz", String(tzOffsetSeconds));
  if (timeZone && !sp.has("zone")) sp.set("zone", timeZone);
  const s = sp.toString();
  return s ? `?${s}` : "";
}

let authLost: (() => void) | null = null;
export function setAuthLostHandler(fn: () => void): void { authLost = fn; }

async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`/api${path}`, { credentials: "include", signal });
  if (res.status === 401) { authLost?.(); throw new AuthError(); }
  if (!res.ok) throw new ApiError(res.status, `GET ${path} failed (${res.status})`);
  return res.json() as Promise<T>;
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: "POST", credentials: "include",
    headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  if (res.status === 401 && !path.startsWith("/auth/")) authLost?.();
  if (!res.ok && res.status !== 401) throw new ApiError(res.status, `POST ${path} failed (${res.status})`);
  return res.json() as Promise<T>;
}

export function coverUrl(id: string, size = 300): string {
  return `/api/cover/${encodeURIComponent(id)}?size=${size}`;
}

export function streamUrl(id: string): string { return `/api/stream/${encodeURIComponent(id)}`; }

export const api = {
  totals: (p?: RangeParams) => get<Totals>(`/totals${qs(p)}`),
  topArtists: (p?: RangeParams) => get<ArtistTop[]>(`/tops/artists${qs(p)}`),
  topAlbums: (p?: RangeParams) => get<AlbumTop[]>(`/tops/albums${qs(p)}`),
  topTracks: (p?: RangeParams) => get<TrackTop[]>(`/tops/tracks${qs(p)}`),
  topGenres: (p?: RangeParams) => get<GenreTop[]>(`/tops/genres${qs(p)}`),
  heatmap: (p?: RangeParams) => get<HeatCell[]>(`/heatmap${qs(p)}`),
  timeseries: (p?: RangeParams) => get<TimePoint[]>(`/timeseries${qs(p)}`),
  flow: (p?: FlowParams, signal?: AbortSignal) => get<FlowData>(`/flow${qs(p)}`, signal),
  sessions: (p?: RangeParams) => get<Session[]>(`/sessions${qs(p)}`),
  recent: (p?: RangeParams) => get<RecentPlay[]>(`/recent${qs(p)}`),
  search: (q: string) => get<SearchResult>(`/search?q=${encodeURIComponent(q)}`),
  entity: (kind: string, id: string, p?: RangeParams) => get<EntityDetail>(`/entity/${kind}/${encodeURIComponent(id)}${qs(p)}`),
  albumTracks: (id: string) => get<AlbumTrack[]>(`/album/${encodeURIComponent(id)}/tracks`),
  users: () => get<UsersResponse>("/users"),
  me: () => get<AuthStatus>("/auth/me"),
  login: (password: string) => post<AuthStatus>("/auth/login", { password }),
  logout: () => post<AuthStatus>("/auth/logout", {}),
  createShare: (body: CreateShareRequest) => post<CreateShareResponse>("/shares", body),
  scrobble: (id: string, submission: boolean, time?: number) => post<{ ok: boolean }>("/scrobble", { id, submission, time }),
};

export async function fetchPublicShare(token: string): Promise<PublicShare> {
  const res = await fetch(`/api/public/share/${encodeURIComponent(token)}`);
  if (!res.ok) throw new ApiError(res.status, `share ${res.status}`);
  return res.json() as Promise<PublicShare>;
}

export function publicStreamUrl(token: string, trackId: string): string {
  return `/api/public/share/${encodeURIComponent(token)}/stream/${encodeURIComponent(trackId)}`;
}

export function publicCoverUrl(token: string, trackId: string, size = 300): string {
  return `/api/public/share/${encodeURIComponent(token)}/cover/${encodeURIComponent(trackId)}?size=${size}`;
}
