import type Database from 'better-sqlite3';
import { parseLrc, type LyricLine } from '../../shared/lrc';
import { cleanTrackTitle, keySimilarity, normaliseKey } from './albumMatch';

/**
 * Song lyrics from LRCLIB (https://lrclib.net), a free community database.
 * Off until an admin turns it on: the title, artist, album and length of a
 * song are sent when someone opens its lyrics. Answers are kept, so each song
 * is asked for once; one without lyrics is asked for again after a while.
 */

const API_URL = 'https://lrclib.net/api';
const USER_AGENT = 'YouKeep (https://github.com/Lightmaster00/youkeep)';
const TIMEOUT_MS = 12_000;
/** LRCLIB asks for one request at a time with a pause in between. */
const GAP_MS = 300;
export const LYRICS_RETRY_MS = 14 * 86_400_000;
const BACKOFF_MS = 60_000;
const MAX_BACKOFF_MS = 3600_000;
const MAX_TEXT = 100_000;
/** Further from the song's length than this, the times would not match. */
const SYNCED_TOLERANCE_S = 3;
const PLAIN_TOLERANCE_S = 15;
const MIN_SIMILARITY = 0.85;

export const LYRICS_SETTING = 'lyrics_online';

export interface Lyrics { synced: LyricLine[] | null; plain: string | null; instrumental: boolean }
/** null: LRCLIB has nothing for this song. */
export type FoundLyrics = { synced: string | null; plain: string | null; instrumental: boolean } | null;
export interface SongQuery { title: string; artist: string; album: string | null; duration: number | null }

export class LyricsUnavailableError extends Error {}

export function areLyricsEnabled(db: Database.Database): boolean {
  return (db.prepare('SELECT value FROM settings WHERE key = ?').get(LYRICS_SETTING) as { value: string } | undefined)?.value === '1';
}

export function setLyricsEnabled(db: Database.Database, on: boolean): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(LYRICS_SETTING, on ? '1' : '0');
}

// ---------------------------------------------------------------------------
// Asking LRCLIB
// ---------------------------------------------------------------------------

let quietUntil = 0;

async function ask(path: string, params: Record<string, string>): Promise<any> {
  if (Date.now() < quietUntil) throw new LyricsUnavailableError('LRCLIB asked to wait.');
  let res: Response;
  try {
    res = await globalThis.fetch(`${API_URL}/${path}?${new URLSearchParams(params)}`, {
      headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new LyricsUnavailableError(`LRCLIB did not answer: ${(err as Error)?.message ?? err}`);
  }
  if (res.status === 404) return null;
  if (!res.ok) {
    if (res.status === 429 || res.status === 503) {
      const wait = Number(res.headers.get('retry-after')) * 1000;
      quietUntil = Date.now() + Math.min(MAX_BACKOFF_MS, wait > 0 ? wait : BACKOFF_MS);
    }
    throw new LyricsUnavailableError(`LRCLIB answered HTTP ${res.status}.`);
  }
  try {
    return await res.json();
  } catch {
    throw new LyricsUnavailableError('LRCLIB sent an answer that is not JSON.');
  }
}

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.slice(0, MAX_TEXT) : null);

function read(record: any, withTimes: boolean): FoundLyrics {
  if (!record || typeof record !== 'object') return null;
  const synced = withTimes ? text(record.syncedLyrics) : null;
  // Lyrics that only exist with times, for another length of the song.
  const plain = text(record.plainLyrics) ?? (text(record.syncedLyrics) ? parseLrc(record.syncedLyrics.slice(0, MAX_TEXT)).map((l) => l.text).join('\n') : null);
  const instrumental = record.instrumental === true;
  return synced || plain || instrumental ? { synced, plain, instrumental } : null;
}

/** The search result that is this song: same title and artist, and the closest length. */
export function pickSearchResult(results: unknown, song: SongQuery): FoundLyrics {
  if (!Array.isArray(results)) return null;
  const alike = (a: unknown, b: string) => keySimilarity(normaliseKey(String(a ?? '')), normaliseKey(b)) >= MIN_SIMILARITY;
  const candidates = results
    .filter((r) => r && typeof r === 'object' && alike(cleanTrackTitle(String(r.trackName ?? ''), song.artist), song.title) && alike(r.artistName, song.artist))
    .map((record) => ({ record, gap: song.duration && record.duration ? Math.abs(record.duration - song.duration) : PLAIN_TOLERANCE_S }))
    .filter(({ gap }) => gap <= PLAIN_TOLERANCE_S)
    .map(({ record, gap }) => ({ found: read(record, gap <= SYNCED_TOLERANCE_S), gap }))
    .filter(({ found }) => found !== null)
    .sort((a, b) => Number(!!b.found!.synced) - Number(!!a.found!.synced) || a.gap - b.gap);
  return candidates[0]?.found ?? null;
}

export async function findLyrics(song: SongQuery): Promise<FoundLyrics> {
  const base = { track_name: song.title, artist_name: song.artist };
  if (song.duration && song.duration <= 3600) {
    // LRCLIB only answers for a length within two seconds here.
    const exact = read(await ask('get', { ...base, ...(song.album ? { album_name: song.album } : {}), duration: String(Math.round(song.duration)) }), true);
    if (exact?.synced || exact?.instrumental) return exact;
    await new Promise((resolve) => setTimeout(resolve, GAP_MS));
    return pickSearchResult(await ask('search', base), song) ?? exact;
  }
  return pickSearchResult(await ask('search', base), song);
}

/** Injectable so tests never reach the network. */
export const lyricsDeps = { find: findLyrics };

/** Forgets a pause LRCLIB asked for (tests). */
export function resetLyricsState(): void {
  quietUntil = 0;
}

// ---------------------------------------------------------------------------
// One song
// ---------------------------------------------------------------------------

let queue: Promise<unknown> = Promise.resolve();
const inFlight = new Map<string, Promise<void>>();

function fetchInto(db: Database.Database, trackId: string, song: SongQuery): Promise<void> {
  const running = inFlight.get(trackId);
  if (running) return running;
  const job = queue.then(async () => {
    const found = await lyricsDeps.find(song);
    if (!db.open) return;
    // The track may have been deleted meanwhile.
    db.prepare(`
      INSERT INTO music_lyrics (track_id, synced, plain, instrumental, fetched_at) SELECT id, ?, ?, ?, ? FROM music_tracks WHERE id = ?
      ON CONFLICT(track_id) DO UPDATE SET synced = excluded.synced, plain = excluded.plain, instrumental = excluded.instrumental, fetched_at = excluded.fetched_at
    `).run(found?.synced ?? null, found?.plain ?? null, found?.instrumental ? 1 : 0, Date.now(), trackId);
  }).finally(() => inFlight.delete(trackId));
  inFlight.set(trackId, job);
  queue = job.catch(() => {}).then(() => new Promise((resolve) => setTimeout(resolve, GAP_MS)));
  return job;
}

interface StoredLyrics { synced: string | null; plain: string | null; instrumental: number; fetched_at: number }

/** A song's lyrics, asked from LRCLIB the first time. Throws LyricsUnavailableError when it cannot be asked. */
export async function getTrackLyrics(db: Database.Database, trackId: string): Promise<Lyrics> {
  const stored = () => db.prepare('SELECT synced, plain, instrumental, fetched_at FROM music_lyrics WHERE track_id = ?').get(trackId) as StoredLyrics | undefined;
  let row = stored();
  const empty = row && !row.synced && !row.plain && !row.instrumental;
  if (!row || (empty && Date.now() - row.fetched_at > LYRICS_RETRY_MS)) {
    const track = db.prepare(`
      SELECT t.title, t.duration, a.name AS artist, al.title AS album FROM music_tracks t
      JOIN music_artists a ON a.id = t.artist_id LEFT JOIN music_albums al ON al.id = t.album_id WHERE t.id = ?
    `).get(trackId) as { title: string; duration: number | null; artist: string; album: string | null } | undefined;
    if (track) {
      // YouTube names an artist's own channel "Artist - Topic".
      const artist = track.artist.replace(/\s+-\s+Topic$/i, '');
      await fetchInto(db, trackId, { title: cleanTrackTitle(track.title, artist), artist, album: track.album, duration: track.duration });
    }
    row = stored();
  }
  const synced = row?.synced ? parseLrc(row.synced) : [];
  return { synced: synced.length > 0 ? synced : null, plain: row?.plain ?? null, instrumental: !!row?.instrumental };
}
