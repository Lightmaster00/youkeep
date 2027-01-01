import { isLocalMediaId } from '../../shared/mediaImports';
import crypto from 'crypto';
import type Database from 'better-sqlite3';
import { describeErrorForLog } from './redact';

/**
 * DeArrow (https://dearrow.ajay.app): community titles and thumbnails in place
 * of clickbait ones. Off until an admin turns it on.
 *
 * Titles are laid over the rows a request returns, like translations
 * (videoTranslations.ts), and nothing stored about a video changes: turning it
 * off brings the original back at once. Answers are cached in video_dearrow
 * (a row without title and time means "nothing submitted") and misses are
 * fetched in the background, so a request never waits for the network.
 *
 * Privacy: only the first four characters of the SHA-256 of a video id are
 * sent, which stand for many videos. Thumbnails are a frame of the local file
 * (dearrowThumbnails.ts), so no image is asked from anyone.
 */

const API_URL = 'https://sponsor.ajay.app/api/branding';
const FETCH_TIMEOUT_MS = 10_000;
/** Titles get submitted and voted on over time: ask again after this long. */
export const DEARROW_TTL_MS = 3 * 86_400_000;
/** After a failure (network, 429), nothing is asked for this long. */
export const DEARROW_BACKOFF_MS = 5 * 60_000;
/** One request at a time, and a pause between two: a volunteer-run server. */
const REQUEST_GAP_MS = 200;
const MAX_QUEUED = 200;
const IN_CHUNK = 500;
const MAX_TITLE_LENGTH = 300;

export interface DearrowSettings { titles: boolean; thumbnails: boolean }
export interface Branding { title: string | null; thumbTime: number | null; videoDuration: number | null }

export const DEARROW_SETTING_KEYS = { titles: 'dearrow_titles', thumbnails: 'dearrow_thumbnails' } as const;

export function getDearrowSettings(db: Database.Database): DearrowSettings {
  const rows = db.prepare('SELECT key, value FROM settings WHERE key IN (?, ?)')
    .all(DEARROW_SETTING_KEYS.titles, DEARROW_SETTING_KEYS.thumbnails) as { key: string; value: string }[];
  const on = (key: string) => rows.some((r) => r.key === key && r.value === '1');
  return { titles: on(DEARROW_SETTING_KEYS.titles), thumbnails: on(DEARROW_SETTING_KEYS.thumbnails) };
}

export function setDearrowSettings(db: Database.Database, changes: Partial<DearrowSettings>): DearrowSettings {
  const write = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  for (const name of ['titles', 'thumbnails'] as const) {
    if (changes[name] !== undefined) write.run(DEARROW_SETTING_KEYS[name], changes[name] ? '1' : '0');
  }
  return getDearrowSettings(db);
}

export function hashPrefix(videoId: string): string {
  return crypto.createHash('sha256').update(videoId).digest('hex').slice(0, 4);
}

/**
 * What to use from one video's answer. The lists are sorted best first; the
 * first entry counts when it is locked or not voted down. `original: true`
 * means the community prefers what the uploader chose.
 */
export function pickBranding(raw: any): Branding {
  const best = (list: unknown): any => {
    const first = Array.isArray(list) ? list[0] : null;
    return first && (first.locked === true || (typeof first.votes === 'number' && first.votes >= 0)) && first.original !== true ? first : null;
  };
  const rawTitle = best(raw?.titles)?.title;
  // ">" tells the extension's formatter to leave the next word alone.
  const title = typeof rawTitle === 'string' ? rawTitle.replace(/(^|\s)>(?=\S)/g, '$1').replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_LENGTH) : '';
  const time = best(raw?.thumbnails)?.timestamp;
  const duration = raw?.videoDuration;
  return {
    title: title || null,
    thumbTime: typeof time === 'number' && Number.isFinite(time) && time >= 0 ? time : null,
    videoDuration: typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : null,
  };
}

/** The answers for every video behind one hash prefix. Throws when the server cannot be asked. */
export async function fetchBrandings(prefix: string): Promise<Record<string, unknown>> {
  const res = await globalThis.fetch(`${API_URL}/${prefix}`, {
    headers: { 'User-Agent': 'YouKeep (self-hosted video archive)' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (res.status === 404) return {}; // nothing submitted behind this prefix
  if (!res.ok) throw new Error(`DeArrow answered HTTP ${res.status}`);
  const data = await res.json();
  return data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : {};
}

interface CachedBranding extends Branding { fetchedAt: number }

export function getCachedBrandings(db: Database.Database, ids: string[]): Map<string, CachedBranding> {
  const out = new Map<string, CachedBranding>();
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += IN_CHUNK) {
    const chunk = unique.slice(i, i + IN_CHUNK);
    const rows = db.prepare(`SELECT video_id, title, thumb_time, video_duration, fetched_at FROM video_dearrow WHERE video_id IN (${chunk.map(() => '?').join(',')})`)
      .all(...chunk) as { video_id: string; title: string | null; thumb_time: number | null; video_duration: number | null; fetched_at: number }[];
    for (const r of rows) out.set(r.video_id, { title: r.title, thumbTime: r.thumb_time, videoDuration: r.video_duration, fetchedAt: r.fetched_at });
  }
  return out;
}

/** The address of a video's DeArrow thumbnail (server/routes/downloads-dearrow). */
export function dearrowThumbUrl(videoId: string, time: number): string {
  return `/downloads-dearrow/${encodeURIComponent(videoId)}?t=${time}`;
}

/**
 * Lays the cached titles and thumbnails over `rows`, in place. The replaced
 * title is kept as `original_title`, as for translations; a title already
 * translated for this viewer stays. Returns the ids to (re)fetch.
 */
export function overlayDearrow(db: Database.Database, rows: any[], settings: DearrowSettings, now = Date.now()): string[] {
  const targets = [...new Set(rows)].filter((r) => r && typeof r.id === 'string' && typeof r.title === 'string');
  if (targets.length === 0) return [];
  const cache = getCachedBrandings(db, targets.map((r) => r.id));
  const stale = new Set<string>();
  for (const row of targets) {
    const entry = cache.get(row.id);
    if (!isLocalMediaId(row.id) && (!entry || now - entry.fetchedAt > DEARROW_TTL_MS)) stale.add(row.id);
    if (!entry) continue;
    if (settings.titles && entry.title && !row.original_title && entry.title !== row.title) {
      row.original_title = row.title;
      row.title = entry.title;
      row.title_source = 'dearrow';
    }
    // Only over a local thumbnail (the video is here to take a frame from). A
    // short's card is vertical, like its own cover: left alone.
    if (settings.thumbnails && entry.thumbTime !== null && row.local_thumbnail_path && !row.is_short) {
      row.local_thumbnail_path = dearrowThumbUrl(row.id, entry.thumbTime);
    }
  }
  return [...stale];
}

// --- Background fetching -------------------------------------------------

const currentDb = (): Database.Database => (globalThis as any).getDb();
const queued = new Set<string>();
let draining: Promise<void> | null = null;
let pausedUntil = 0;

async function drain(): Promise<void> {
  while (queued.size > 0) {
    const prefix = hashPrefix(queued.values().next().value!);
    const batch = [...queued].filter((id) => hashPrefix(id) === prefix);
    try {
      const answers = await fetchBrandings(prefix);
      const db = currentDb();
      // The video may have been deleted meanwhile: insert only for existing ones.
      const insert = db.prepare(`
        INSERT OR REPLACE INTO video_dearrow (video_id, title, thumb_time, video_duration, fetched_at)
        SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM videos WHERE id = ?)
      `);
      for (const id of batch) {
        const b = pickBranding(Object.prototype.hasOwnProperty.call(answers, id) ? answers[id] : null);
        insert.run(id, b.title, b.thumbTime, b.videoDuration, Date.now(), id);
      }
    } catch (err) {
      console.error('[dearrow] Could not ask DeArrow, trying again later:', describeErrorForLog(err));
      pausedUntil = Date.now() + DEARROW_BACKOFF_MS;
      queued.clear();
      return;
    }
    for (const id of batch) queued.delete(id);
    if (queued.size > 0) await new Promise((resolve) => setTimeout(resolve, REQUEST_GAP_MS));
  }
}

/** Fire-and-forget: fetches `ids` into the cache. Never throws. */
export function scheduleDearrowFetch(ids: string[]): void {
  if (Date.now() < pausedUntil) return;
  for (const id of ids) {
    if (queued.size >= MAX_QUEUED) break;
    queued.add(id);
  }
  if (!draining && queued.size > 0) {
    draining = drain().catch(() => {}).finally(() => { draining = null; });
  }
}

/** Resolves once the background queue is empty (for tests). */
export async function whenDearrowQueueIdle(): Promise<void> {
  while (draining) await draining;
}

/** Forgets the queue and the pause after a failure (tests only). */
export function resetDearrowForTests(): void {
  queued.clear();
  pausedUntil = 0;
}

/** What routes get through applyVideoTextLanguage: nothing happens while it is off. */
export function applyDearrow(db: Database.Database, rows: any[]): void {
  if (rows.length === 0) return;
  try {
    const settings = getDearrowSettings(db);
    if (!settings.titles && !settings.thumbnails) return;
    scheduleDearrowFetch(overlayDearrow(db, rows, settings));
  } catch (err) {
    console.error('[dearrow] overlay failed:', describeErrorForLog(err));
  }
}
