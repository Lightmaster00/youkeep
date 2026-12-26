import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type Database from 'better-sqlite3';
import { getDataDir } from './dataDir';
import { safeFetch, UnsafeUrlError, type LookupFn } from './safeUrl';

/**
 * Channel avatars, artist pictures, album and podcast covers, comment avatars
 * and YouTube's fallback thumbnails live on other servers (YouTube, Apple,
 * podcast hosts). The browser asks YouKeep for them (/api/artwork?u=…): the
 * server fetches each once, keeps a copy and serves it, so browsing the
 * library sends nothing to those servers and keeps working when they are
 * slow or gone.
 *
 * Only addresses the library holds (or YouTube's image hosts) are fetched:
 * this is not an open proxy. Private addresses are never fetched by the
 * server (a podcast feed could otherwise point it at the LAN): the browser is
 * sent there itself, as before.
 */

/** YouTube's image hosts: video thumbnails, channel and comment avatars. */
const KNOWN_HOSTS = new Set(['i.ytimg.com', 'i9.ytimg.com', 'yt3.ggpht.com', 'yt3.googleusercontent.com', 'lh3.googleusercontent.com']);

export const ARTWORK_MAX_BYTES = 8 * 1024 * 1024;
export const ARTWORK_TIMEOUT_MS = 15_000;
/** A copy is kept this long since it was last served, then swept. */
export const ARTWORK_MAX_AGE_MS = 180 * 24 * 60 * 60 * 1000;
/** A failed address is not asked again before this. */
export const ARTWORK_FAILURE_TTL_MS = 30 * 60 * 1000;
export const ARTWORK_CACHE_CONTROL = 'private, max-age=604800';

const TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
};
const EXT_TYPES: Record<string, string> = Object.fromEntries(Object.entries(TYPES).map(([t, e]) => [e, t]));

export type ArtworkResult =
  | { kind: 'file'; file: string; contentType: string }
  | { kind: 'redirect'; url: string }
  | { kind: 'missing' };

export const artworkDeps: { fetch?: typeof fetch; lookup?: LookupFn; dir?: string } = {};

function cacheDir(): string {
  return artworkDeps.dir ?? path.join(getDataDir(), 'cache', 'artwork');
}

/** A remote http(s) address worth serving through the cache, or null. */
export function parseArtworkUrl(raw: unknown): URL | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password) return null;
  return url;
}

const KNOWN_IN_LIBRARY = [
  'SELECT 1 FROM channels WHERE avatar_url = ? OR banner_url = ? LIMIT 1',
  'SELECT 1 FROM music_artists WHERE avatar_url = ? OR banner_url = ? LIMIT 1',
  'SELECT 1 FROM music_albums WHERE cover_url = ? OR cover_url = ? LIMIT 1',
  'SELECT 1 FROM podcast_shows WHERE cover_url = ? OR cover_url = ? LIMIT 1',
];

/** Whether the library holds this address (or it is one of YouTube's image hosts). */
export function isKnownArtwork(db: Database.Database, url: URL): boolean {
  if (KNOWN_HOSTS.has(url.hostname)) return true;
  const raw = url.toString();
  for (const sql of KNOWN_IN_LIBRARY) {
    try {
      if (db.prepare(sql).get(raw, raw)) return true;
    } catch {
      // A table missing on an old schema: not there.
    }
  }
  return false;
}

const failures = new Map<string, number>();
const inFlight = new Map<string, Promise<ArtworkResult>>();

function keyOf(url: string): string {
  return crypto.createHash('sha256').update(url).digest('hex');
}

function findCached(key: string): { file: string; contentType: string } | null {
  const dir = path.join(cacheDir(), key.slice(0, 2));
  for (const ext of Object.values(TYPES)) {
    const file = path.join(dir, `${key}.${ext}`);
    if (fs.existsSync(file)) return { file, contentType: EXT_TYPES[ext]! };
  }
  return null;
}

/** Image sniffing: the first bytes must be an image whatever the server claims. */
function sniff(bytes: Uint8Array): string | null {
  const b = bytes;
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length >= 12 && String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP') return 'image/webp';
  if (b.length >= 6 && String.fromCharCode(...b.slice(0, 4)) === 'GIF8') return 'image/gif';
  if (b.length >= 12 && String.fromCharCode(...b.slice(4, 12)).startsWith('ftypavi')) return 'image/avif';
  return null;
}

async function download(url: string, key: string): Promise<ArtworkResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ARTWORK_TIMEOUT_MS);
  try {
    let response: Response;
    try {
      response = await safeFetch(url, {
        allowPrivate: false,
        lookup: artworkDeps.lookup,
        fetchFn: artworkDeps.fetch,
        signal: controller.signal,
        headers: { 'User-Agent': 'YouKeep-Archiver', Accept: 'image/*' },
      });
    } catch (err) {
      // On the local network (or not an address the server may reach): the
      // browser goes there itself, as it did before this cache.
      if (err instanceof UnsafeUrlError) return { kind: 'redirect', url };
      throw err;
    }
    if (!response.ok || !response.body) {
      try { await response.body?.cancel(); } catch {}
      return { kind: 'missing' };
    }
    const declared = Number(response.headers.get('content-length') || 0);
    if (declared > ARTWORK_MAX_BYTES) {
      try { await response.body.cancel(); } catch {}
      return { kind: 'missing' };
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > ARTWORK_MAX_BYTES) {
        try { await reader.cancel(); } catch {}
        return { kind: 'missing' };
      }
      chunks.push(value);
    }
    const bytes = Buffer.concat(chunks);
    const contentType = sniff(bytes);
    if (!contentType) return { kind: 'missing' };
    const dir = path.join(cacheDir(), key.slice(0, 2));
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${key}.${TYPES[contentType]}`);
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, bytes);
    fs.renameSync(tmp, file);
    return { kind: 'file', file, contentType };
  } catch {
    return { kind: 'missing' };
  } finally {
    clearTimeout(timer);
  }
}

/** The kept copy of `url`, fetched now if it is not there yet. */
export async function getArtwork(url: URL): Promise<ArtworkResult> {
  const raw = url.toString();
  const key = keyOf(raw);
  const cached = findCached(key);
  if (cached) {
    touch(cached.file);
    return { kind: 'file', ...cached };
  }
  const failedAt = failures.get(raw);
  if (failedAt && Date.now() - failedAt < ARTWORK_FAILURE_TTL_MS) return { kind: 'missing' };
  let pending = inFlight.get(raw);
  if (!pending) {
    pending = download(raw, key).finally(() => inFlight.delete(raw));
    inFlight.set(raw, pending);
  }
  const result = await pending;
  if (result.kind === 'missing') {
    failures.set(raw, Date.now());
    if (failures.size > 5000) failures.clear();
  } else {
    failures.delete(raw);
  }
  return result;
}

/** Marks a copy as used (its mtime), at most once a day. */
function touch(file: string) {
  try {
    const { mtimeMs } = fs.statSync(file);
    if (Date.now() - mtimeMs > 24 * 60 * 60 * 1000) {
      const now = new Date();
      fs.utimesSync(file, now, now);
    }
  } catch {}
}

/** Removes the copies nobody asked for in ARTWORK_MAX_AGE_MS. Returns how many. */
export function sweepArtwork(now = Date.now()): number {
  const root = cacheDir();
  let removed = 0;
  let dirs: string[] = [];
  try {
    dirs = fs.readdirSync(root);
  } catch {
    return 0;
  }
  for (const d of dirs) {
    const dir = path.join(root, d);
    let files: string[] = [];
    try {
      files = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const f of files) {
      const file = path.join(dir, f);
      try {
        const { mtimeMs } = fs.statSync(file);
        if (now - mtimeMs > ARTWORK_MAX_AGE_MS || f.endsWith('.tmp')) {
          fs.unlinkSync(file);
          removed++;
        }
      } catch {}
    }
  }
  return removed;
}

/** For tests. */
export function resetArtworkState() {
  failures.clear();
  inFlight.clear();
}
