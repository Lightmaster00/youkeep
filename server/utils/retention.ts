import { Cron } from 'croner';
import type Database from 'better-sqlite3';
import { getDb } from './db';
import { addLog, cancelDownload, getDownloadsDir, sanitizeFolderName } from './downloader';
import { deleteVideoCompletely } from './videoDeletion';
import { isTidyRunning } from './videoTidy';
import { inProgressSql } from './watchProgress';

/**
 * Per-channel retention: each channel can limit what it keeps on disk to the
 * N last videos or the videos less than X days old (both at once; a video goes
 * as soon as it exceeds either). A pruned video is recorded in `pruned_videos`
 * so a later sync never re-queues it, unless an admin adds it by hand.
 */

/** Bounds of the two limits (empty = disabled). */
export const RETENTION_KEEP_LAST_MAX = 10_000;
export const RETENTION_MAX_AGE_DAYS_MAX = 3_650;

/** A video watched in the last 24 h without being finished is never pruned. */
const WATCHED_PROTECTION_MS = 24 * 60 * 60 * 1000;

export interface RetentionSettings {
  keepLast: number | null;
  maxAgeDays: number | null;
  shortsSeparate: boolean;
}

export interface RetentionPlanItem {
  id: string;
  title: string;
  isShort: number;
  sizeBytes: number;
  reason: 'keep_last' | 'max_age';
}

/** The channel's retention settings, or null when it has none (nothing to do). */
export function readRetentionSettings(db: Database.Database, channelId: string): RetentionSettings | null {
  const row = db.prepare(
    'SELECT retention_keep_last, retention_max_age_days, retention_shorts_separate FROM channels WHERE id = ?'
  ).get(channelId) as { retention_keep_last: number | null; retention_max_age_days: number | null; retention_shorts_separate: number | null } | undefined;
  if (!row) return null;
  const keepLast = typeof row.retention_keep_last === 'number' && row.retention_keep_last > 0 ? Math.floor(row.retention_keep_last) : null;
  const maxAgeDays = typeof row.retention_max_age_days === 'number' && row.retention_max_age_days > 0 ? Math.floor(row.retention_max_age_days) : null;
  if (keepLast === null && maxAgeDays === null) return null;
  // Default yes: shorts count in their own bucket.
  const shortsSeparate = row.retention_shorts_separate === null || row.retention_shorts_separate === 1;
  return { keepLast, maxAgeDays, shortsSeparate };
}

/**
 * What a retention pass would remove from a channel, without removing
 * anything (the "Preview" button and the pass itself share this plan).
 *
 * Only completed videos count. Order is upload date, then added date. A video
 * is protected — never pruned, never counted — when it sits in a personal
 * playlist, was queued by hand, or is being watched (started in the last 24 h
 * without being finished).
 */
export function planChannelPrune(db: Database.Database, channelId: string, now = Date.now()): RetentionPlanItem[] {
  const settings = readRetentionSettings(db, channelId);
  if (!settings) return [];

  const candidates = db.prepare(`
    SELECT v.id, v.title, v.is_short, v.upload_date, v.created_at, v.size_bytes
    FROM videos v
    WHERE v.channel_id = ? AND v.download_status = 'completed'
      AND NOT (
        v.is_manually_queued = 1
        OR EXISTS (SELECT 1 FROM personal_playlist_videos ppv WHERE ppv.video_id = v.id)
        OR EXISTS (
          SELECT 1 FROM user_history h
          WHERE h.video_id = v.id AND h.watched_at >= ? AND ${inProgressSql('h', 'v')}
        )
      )
    ORDER BY (v.upload_date IS NULL), v.upload_date DESC, v.created_at DESC
  `).all(channelId, now - WATCHED_PROTECTION_MS) as {
    id: string; title: string; is_short: number; upload_date: string | null; created_at: number; size_bytes: number | null;
  }[];

  const plan = new Map<string, RetentionPlanItem>();
  const toItem = (row: typeof candidates[number], reason: RetentionPlanItem['reason']): RetentionPlanItem => ({
    id: row.id, title: row.title, isShort: row.is_short, sizeBytes: row.size_bytes || 0, reason,
  });

  // "Keep the N last": with shorts counted apart, videos and shorts each keep
  // their own N newest; together, they share one ranking (the query order).
  if (settings.keepLast !== null) {
    let keptVideos = 0;
    let keptShorts = 0;
    for (const row of candidates) {
      const isShort = row.is_short === 1;
      const kept = settings.shortsSeparate
        ? (isShort ? ++keptShorts : ++keptVideos) <= settings.keepLast
        : (++keptVideos + keptShorts) <= settings.keepLast;
      if (!kept && !plan.has(row.id)) plan.set(row.id, toItem(row, 'keep_last'));
    }
  }

  // "Keep less than X days": anything uploaded before the cutoff goes. A video
  // without an upload date cannot be aged and stays.
  if (settings.maxAgeDays !== null) {
    const cutoff = new Date(now - settings.maxAgeDays * 24 * 60 * 60 * 1000).toISOString().slice(0, 10).replace(/-/g, '');
    for (const row of candidates) {
      if (plan.has(row.id)) continue;
      const upload = row.upload_date ? String(row.upload_date).replace(/-/g, '') : null;
      if (upload && upload < cutoff) plan.set(row.id, toItem(row, 'max_age'));
    }
  }

  return [...plan.values()];
}

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

/**
 * One retention pass for a channel: deletes what the plan lists (files, folder
 * and row, through the same code as DELETE /api/admin/videos/:id), records each
 * video in `pruned_videos`, and logs one line. Never runs during a library
 * tidy, like the manual deletion. Returns what it removed.
 */
export function runRetentionPassForChannel(channelId: string): { removed: number; freedBytes: number } {
  const db = getDb();
  if (!readRetentionSettings(db, channelId)) return { removed: 0, freedBytes: 0 };
  if (isTidyRunning()) return { removed: 0, freedBytes: 0 };

  const plan = planChannelPrune(db, channelId);
  let removed = 0;
  let freedBytes = 0;
  for (const item of plan) {
    // The row and every file go first; the pruned record only once it is gone.
    const result = deleteVideoCompletely(item.id, { cancelDownload, getDownloadsDir, sanitizeFolderName });
    if (!result) continue;
    db.prepare('INSERT OR REPLACE INTO pruned_videos (video_id, channel_id, pruned_at, reason) VALUES (?, ?, ?, ?)')
      .run(item.id, channelId, Date.now(), item.reason);
    removed++;
    freedBytes += item.sizeBytes;
  }

  addLog(`Retention pass for channel ${channelId}: removed ${removed} video(s), freed ${formatBytes(freedBytes)}.`);
  return { removed, freedBytes };
}

/** Every channel with a retention limit, for the daily sweep. */
export function listChannelsWithRetention(db: Database.Database): string[] {
  return (db.prepare(
    'SELECT id FROM channels WHERE retention_keep_last IS NOT NULL OR retention_max_age_days IS NOT NULL'
  ).all() as { id: string }[]).map((row) => row.id);
}

/** The daily sweep: one pass per channel that has a limit. */
export function runRetentionSweep(): void {
  const db = getDb();
  if (isTidyRunning()) return;
  for (const channelId of listChannelsWithRetention(db)) {
    try {
      runRetentionPassForChannel(channelId);
    } catch (err) {
      console.error(`[retention] Pass failed for channel ${channelId}:`, err);
    }
  }
}

/** Daily at 4:30, after the sync schedules; protected against overlap. */
export function initRetentionScheduler(): void {
  new Cron('30 4 * * *', { protect: true, catch: (err: unknown) => console.error('Retention sweep failed:', err) }, () => {
    runRetentionSweep();
  });
}