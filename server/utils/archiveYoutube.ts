// Are the archived videos still on YouTube?
import type Database from 'better-sqlite3';
import { getDb } from './db';
import { isShuttingDown } from './processTree';
import { buildSpawnEnv, getYtdlPath, runProcessAsync } from './ytdlp';
import { getYtdlpOptions, isBotCheck } from './ytdlpOptions';

/**
 * yt-dlp is asked about a few videos at a time, the ones checked longest ago
 * first. Its words tell a video that is gone from one it merely cannot read
 * here (country, age, members only), which counts as still there. YouTube also
 * says "unavailable" to a server it is tired of, so a video is only called
 * gone after two checks at least CONFIRM_AFTER_MS apart, and a run where
 * nearly everything seems gone is thrown away.
 */

export type GoneReason = 'private' | 'removed' | 'account' | 'unavailable';
export type Availability = 'ok' | GoneReason;

/** Videos asked about in one night. */
export const YOUTUBE_CHECKS_PER_RUN = 100;
const BATCH = 20;
const BATCH_TIMEOUT_MS = 5 * 60 * 1000;
export const CONFIRM_AFTER_MS = 12 * 60 * 60 * 1000;
const SUSPICIOUS_MIN = 10;
const SUSPICIOUS_SHARE = 0.8;

/** YouTube refusing the server, not the video. */
export function isRefusal(message: string): boolean {
  return isBotCheck(message) || /try again later|rate-limited|captcha|HTTP Error 429|Too Many Requests/i.test(message);
}

/** What yt-dlp's error for one video means; null when it says nothing about the video being gone. */
export function readYoutubeError(message: string): GoneReason | null {
  if (isRefusal(message)) return null;
  if (/private video|video is private/i.test(message)) return 'private';
  if (/\b(countr(y|ies)|regions?|your location|members?|premium|purchase|rent|payment|premieres?|live event|your age|age.restricted|offline)\b/i.test(message)) return null;
  if (/(account|channel)\b.*\b(terminated|closed)|no longer exists/i.test(message)) return 'account';
  if (/been removed|removed by|copyright|violat/i.test(message)) return 'removed';
  if (/video (is )?(unavailable|not available)|no longer available|isn['’]t available/i.test(message)) return 'unavailable';
  return null;
}

/**
 * Asks YouTube about `ids`. The map holds the clear answers only; `refused`
 * is true when YouTube turned the server away.
 */
export async function askYoutube(ids: string[]): Promise<{ answers: Map<string, Availability>; refused: boolean }> {
  const pause = Math.max(1, getYtdlpOptions(getDb()).sleepRequests);
  const res = await runProcessAsync(await getYtdlPath(), [
    '--simulate', '--ignore-errors', '--no-playlist', '--no-warnings', '--sleep-requests', String(pause), '--print', '%(id)s',
    ...ids.map((id) => `https://www.youtube.com/watch?v=${id}`),
  ], buildSpawnEnv(), undefined, BATCH_TIMEOUT_MS);

  const answers = new Map<string, Availability>();
  const asked = new Set(ids);
  for (const line of res.stdout.split(/\r?\n/)) if (asked.has(line.trim())) answers.set(line.trim(), 'ok');
  for (const [, id, message] of res.stderr.matchAll(/^ERROR: \[[^\]]+\] ([\w-]{11}): (.*)$/gm)) {
    const reason = readYoutubeError(message!);
    if (reason && asked.has(id!) && !answers.has(id!)) answers.set(id!, reason);
  }
  return { answers, refused: isRefusal(res.stderr) };
}

/** Injectable so tests never reach YouTube. */
export const archiveYoutubeDeps = { ask: askYoutube };

/** Records one answer. True when the video has just been confirmed gone. */
export function recordAvailability(db: Database.Database, videoId: string, answer: Availability, now = Date.now()): boolean {
  const before = db.prepare('SELECT youtube_state, gone_since, gone_confirmed FROM video_checks WHERE video_id = ?').get(videoId) as
    { youtube_state: string | null; gone_since: number | null; gone_confirmed: number } | undefined;
  const since = answer === 'ok' ? null : before?.gone_since ?? now;
  const confirmed = since !== null && (before?.gone_confirmed === 1 || now - since >= CONFIRM_AFTER_MS);
  db.prepare(`
    INSERT INTO video_checks (video_id, youtube_state, youtube_checked_at, gone_since, gone_confirmed)
    SELECT id, ?, ?, ?, ? FROM videos WHERE id = ?
    ON CONFLICT(video_id) DO UPDATE SET youtube_state = excluded.youtube_state, youtube_checked_at = excluded.youtube_checked_at,
      gone_since = excluded.gone_since, gone_confirmed = excluded.gone_confirmed
  `).run(answer, now, since, confirmed ? 1 : 0, videoId);
  return confirmed && before?.gone_confirmed !== 1;
}

export interface YoutubeCheckResult { checked: number; newlyGone: string[]; stopped: 'refused' | 'suspicious' | null }

export async function checkYoutubeAvailability(
  db: Database.Database,
  opts: { limit?: number; onProgress?: (done: number, total: number) => void; cancelled?: () => boolean } = {},
): Promise<YoutubeCheckResult> {
  const now = Date.now();
  // Waiting for their confirmation first, then never checked, then the oldest checks.
  const rows = db.prepare(`
    SELECT v.id, v.title FROM videos v LEFT JOIN video_checks k ON k.video_id = v.id
    WHERE v.download_status = 'completed' AND length(v.id) = 11
      AND (k.youtube_checked_at IS NULL OR k.youtube_checked_at < ?)
    ORDER BY (k.gone_since IS NOT NULL AND k.gone_confirmed = 0) DESC, k.youtube_checked_at ASC, v.created_at ASC
    LIMIT ?
  `).all(now - CONFIRM_AFTER_MS, opts.limit ?? YOUTUBE_CHECKS_PER_RUN) as { id: string; title: string }[];

  const result: YoutubeCheckResult = { checked: 0, newlyGone: [], stopped: null };
  const answers = new Map<string, Availability>();
  for (let i = 0; i < rows.length; i += BATCH) {
    if (isShuttingDown() || opts.cancelled?.()) break;
    opts.onProgress?.(i, rows.length);
    const { answers: found, refused } = await archiveYoutubeDeps.ask(rows.slice(i, i + BATCH).map((r) => r.id));
    for (const [id, answer] of found) answers.set(id, answer);
    if (refused) {
      result.stopped = 'refused';
      break;
    }
  }
  if (isShuttingDown()) return result;

  const known = db.prepare('SELECT gone_since FROM video_checks WHERE video_id = ?');
  const firstSeenGone = [...answers].filter(([id, a]) => a !== 'ok' && !(known.get(id) as { gone_since: number | null } | undefined)?.gone_since).length;
  if (answers.size >= SUSPICIOUS_MIN && firstSeenGone / answers.size >= SUSPICIOUS_SHARE) return { ...result, stopped: 'suspicious' };

  db.transaction(() => {
    for (const { id, title } of rows) {
      const answer = answers.get(id);
      if (!answer) continue;
      result.checked++;
      if (recordAvailability(db, id, answer)) result.newlyGone.push(title);
    }
  })();
  return result;
}
