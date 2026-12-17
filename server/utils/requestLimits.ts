/**
 * How many requests one internet address may make. Requests from the local
 * network are not counted: a family at home, or every visitor behind a proxy
 * without TRUST_PROXY, would share one allowance.
 *
 * Each allowance refills steadily (a token bucket): `perMinute` is both the
 * burst and the rate. They sit well above what a person does.
 */
export const REQUEST_LIMITS = {
  /** Searches, which read a lot of the database. */
  search: 60,
  /** Pages the server renders. */
  page: 120,
  api: 600,
  /** Media files: a page of thumbnails, or a player seeking. */
  media: 2400,
} as const;
export type RequestKind = keyof typeof REQUEST_LIMITS;

const MAX_TRACKED = 20_000;
const buckets = new Map<string, { left: number; at: number }>();

const SEARCH_PATHS = new Set(['/api/videos/subtitle-search', '/api/music/tracks/search', '/api/podcasts/episodes/search']);

/** Which allowance a request uses; null for the app's own static files. */
export function requestKind(path: string, hasSearchText: boolean): RequestKind | null {
  if (path.startsWith('/downloads')) return 'media';
  if (SEARCH_PATHS.has(path) || path === '/search' || (path === '/api/videos' && hasSearchText)) return 'search';
  if (path.startsWith('/api/')) return 'api';
  if (path.startsWith('/_nuxt/') || /\.[a-z0-9]{2,12}$/.test(path)) return null;
  return 'page';
}

/** Takes one request off the allowance: 0 when it may go on, else the seconds to wait. */
export function takeRequest(kind: RequestKind, client: string, now = Date.now()): number {
  const max = REQUEST_LIMITS[kind];
  const perMs = max / 60_000;
  const key = `${kind}:${client}`;
  const known = buckets.get(key);
  const left = known ? Math.min(max, known.left + Math.max(0, now - known.at) * perMs) : max;
  const allowed = left >= 1;
  // Re-inserted so the map stays ordered by last use: the oldest goes first.
  buckets.delete(key);
  if (buckets.size >= MAX_TRACKED) {
    const oldest = buckets.keys().next().value;
    if (oldest !== undefined) buckets.delete(oldest);
  }
  buckets.set(key, { left: allowed ? left - 1 : left, at: now });
  return allowed ? 0 : Math.max(1, Math.ceil((1 - left) / perMs / 1000));
}

/** Forgets every allowance (tests only). */
export function resetRequestLimits(): void {
  buckets.clear();
}
