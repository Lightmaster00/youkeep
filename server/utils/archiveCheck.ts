// Checking the archive: when it runs, what it found, and downloading again what was lost.
import { isLocalMediaId } from '../../shared/mediaImports';
import fs from 'fs';
import type Database from 'better-sqlite3';
import { Cron } from 'croner';
import { getDb } from './db';
import { checkArchiveFiles, findVideoFile } from './archiveFiles';
import { archiveYoutubeDeps, checkYoutubeAvailability, recordAvailability } from './archiveYoutube';
import { isWipeInProgress } from './libraryWipe';
import { isEffectivelyPaused, isModuleEnabled } from './modules';
import { notifyArchiveProblem } from './notifications';
import { isTidyRunning } from './videoTidy';

export type CheckKind = 'files' | 'youtube';
const KEYS = { files: 'archive_check_files', youtube: 'archive_check_youtube' } as const;
const REPORT_KEYS = { files: 'archive_last_files', youtube: 'archive_last_youtube' } as const;
const LIST_MAX = 500;

export interface ArchiveSettings { files: boolean; youtube: boolean }

function readSetting(db: Database.Database, key: string): string | undefined {
  return (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value;
}

function writeSetting(db: Database.Database, key: string, value: string): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

/** Both on unless an admin turned them off. */
export function getArchiveSettings(db: Database.Database): ArchiveSettings {
  return { files: readSetting(db, KEYS.files) !== '0', youtube: readSetting(db, KEYS.youtube) !== '0' };
}

export function setArchiveSettings(db: Database.Database, changes: Partial<ArchiveSettings>): void {
  for (const kind of ['files', 'youtube'] as const) {
    if (changes[kind] !== undefined) writeSetting(db, KEYS[kind], changes[kind] ? '1' : '0');
  }
}

// ---------------------------------------------------------------------------
// Running a check: one at a time
// ---------------------------------------------------------------------------

interface Run { kind: CheckKind; done: number; total: number; cancelled: boolean }
let current: Run | null = null;

/** Why a check cannot start now, or null. */
export function archiveCheckBlocked(db: Database.Database, kind: CheckKind): string | null {
  if (current) return 'A check is already running.';
  if (isWipeInProgress() || isTidyRunning()) return 'The library is being changed. Try again once it is done.';
  if (!isModuleEnabled(db, 'video')) return 'The Video module is disabled.';
  if (kind === 'youtube' && isEffectivelyPaused(db, 'downloader_paused', 'video')) return 'Downloads are paused: YouTube is not contacted.';
  return null;
}

export async function runArchiveCheck(kind: CheckKind): Promise<void> {
  const db = getDb();
  if (archiveCheckBlocked(db, kind)) return;
  const run: Run = current = { kind, done: 0, total: 0, cancelled: false };
  const opts = {
    onProgress: (done: number, total: number) => { run.done = done; run.total = total; },
    cancelled: () => run.cancelled,
  };
  const report: Record<string, unknown> = {};
  try {
    if (kind === 'files') {
      const { newProblems, ...found } = await checkArchiveFiles(db, opts);
      Object.assign(report, found);
      if (newProblems.length > 0) notifyArchiveProblem(newProblems, 'file missing or damaged');
    } else {
      const { newlyGone, ...found } = await checkYoutubeAvailability(db, opts);
      Object.assign(report, found);
      if (newlyGone.length > 0) notifyArchiveProblem(newlyGone, 'no longer on YouTube, still in your archive');
    }
  } catch (err) {
    console.error(`[archive] The ${kind} check failed:`, err);
    report.error = String((err as Error)?.message ?? err).slice(0, 300);
  } finally {
    current = null;
    if (db.open) writeSetting(db, REPORT_KEYS[kind], JSON.stringify({ ...report, cancelled: run.cancelled, at: Date.now() }));
  }
}

export function cancelArchiveCheck(): void {
  if (current) current.cancelled = true;
}

// ---------------------------------------------------------------------------
// Downloading again
// ---------------------------------------------------------------------------

export interface RedownloadResult { queued: string[]; kept: { id: string; reason: string }[] }

/**
 * Puts lost videos back in the queue, with their history and playlists. A
 * damaged file is only removed once YouTube confirms it still has the video:
 * a file that plays badly is worth more than none.
 */
export async function redownloadVideos(db: Database.Database, ids: string[]): Promise<RedownloadResult> {
  const result: RedownloadResult = { queued: [], kept: [] };
  const state = db.prepare(`
    SELECT k.file_state AS state, k.gone_confirmed AS gone FROM videos v JOIN video_checks k ON k.video_id = v.id
    WHERE v.id = ? AND v.download_status = 'completed' AND k.file_state IN ('missing', 'damaged')
  `);
  const listed = [...new Set(ids)].flatMap((id) => {
    const row = state.get(id) as { state: 'missing' | 'damaged'; gone: number } | undefined;
    return row ? [{ id, ...row }] : [];
  });
  const damaged = listed.filter((v) => v.state === 'damaged' && !v.gone && !isLocalMediaId(v.id)).map((v) => v.id);
  const { answers } = damaged.length > 0 ? await archiveYoutubeDeps.ask(damaged) : { answers: new Map() };

  for (const { id, state: fileState, gone } of listed) {
    const keep = (reason: string) => { result.kept.push({ id, reason }); };
    const answer = answers.get(id);
    if (answer) recordAvailability(db, id, answer);
    if (isLocalMediaId(id)) { keep('It was added by hand: only a copy of yours can replace it.'); continue; }
    if (gone || (answer && answer !== 'ok')) { keep('It is no longer on YouTube.'); continue; }
    if (fileState === 'damaged' && answer !== 'ok') { keep('YouTube did not answer: the damaged file is kept for now.'); continue; }

    const found = findVideoFile(db, id);
    if (!found) { keep('Its folder cannot be reached.'); continue; }
    if (fileState === 'missing' && found.exists) {
      db.prepare("UPDATE video_checks SET file_state = NULL WHERE video_id = ?").run(id);
      keep('Its file is back.');
      continue;
    }
    try {
      if (found.exists) fs.unlinkSync(found.file);
    } catch (err) {
      keep(`The damaged file could not be removed (${(err as NodeJS.ErrnoException).code ?? 'error'}).`);
      continue;
    }
    db.transaction(() => {
      db.prepare('UPDATE video_checks SET file_state = NULL WHERE video_id = ?').run(id);
      // Queued by hand: a paused channel or a date filter does not hold it back.
      db.prepare(`
        UPDATE videos SET download_status = 'pending', is_manually_queued = 1, download_progress = 0, download_speed = NULL,
          download_eta = NULL, last_error = NULL, retry_count = 0 WHERE id = ?
      `).run(id);
    })();
    result.queued.push(id);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Schedule and settings screen
// ---------------------------------------------------------------------------

function parseReport(value: string | undefined): Record<string, unknown> | null {
  try { return value ? JSON.parse(value) : null; } catch { return null; }
}

export function describeArchive(db: Database.Database) {
  const files = db.prepare(`
    SELECT v.id, v.title, c.title AS channel, k.file_state AS state, k.gone_confirmed AS gone
    FROM video_checks k JOIN videos v ON v.id = k.video_id JOIN channels c ON c.id = v.channel_id
    WHERE v.download_status = 'completed' AND k.file_state IN ('missing', 'damaged')
    ORDER BY k.gone_confirmed, c.title, v.title LIMIT ${LIST_MAX}
  `).all();
  const gone = db.prepare(`
    SELECT v.id, v.title, c.title AS channel, k.youtube_state AS reason, k.gone_since AS since
    FROM video_checks k JOIN videos v ON v.id = k.video_id JOIN channels c ON c.id = v.channel_id
    WHERE v.download_status = 'completed' AND k.gone_confirmed = 1 ORDER BY k.gone_since DESC LIMIT ${LIST_MAX}
  `).all();
  const counts = db.prepare(`
    SELECT COUNT(*) AS videos, COALESCE(SUM(k.youtube_checked_at IS NOT NULL), 0) AS youtubeChecked,
      COALESCE(SUM(k.file_state IN ('missing', 'damaged')), 0) AS fileProblems,
      COALESCE(SUM(k.gone_confirmed = 1), 0) AS gone,
      COALESCE(SUM(k.gone_since IS NOT NULL AND k.gone_confirmed = 0), 0) AS toConfirm
    FROM videos v LEFT JOIN video_checks k ON k.video_id = v.id WHERE v.download_status = 'completed'
  `).get();
  return {
    settings: getArchiveSettings(db),
    running: current && { kind: current.kind, done: current.done, total: current.total, cancelling: current.cancelled },
    lastFiles: parseReport(readSetting(db, REPORT_KEYS.files)),
    lastYoutube: parseReport(readSetting(db, REPORT_KEYS.youtube)),
    counts, files, gone,
  };
}

/**
 * YouTube: every night at 5:15. Files: the 1st of the month at 5:45 — reading
 * every file wakes every disk of a NAS, so not more often. Returns how to stop.
 */
export function startArchiveChecks(): () => void {
  const schedule = (pattern: string, kind: CheckKind) => new Cron(
    pattern,
    { protect: true, catch: (err: unknown) => console.error(`[archive] The scheduled ${kind} check failed:`, err) },
    async () => { if (getArchiveSettings(getDb())[kind]) await runArchiveCheck(kind); },
  );
  const jobs = [schedule('15 5 * * *', 'youtube'), schedule('45 5 1 * *', 'files')];
  return () => jobs.forEach((job) => job.stop());
}
