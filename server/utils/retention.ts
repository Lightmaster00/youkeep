import { Cron } from 'croner';
import type Database from 'better-sqlite3';
import { getDb } from './db';
import { addLog } from './downloadLog';
import { cancelDownload } from './downloadCancel';
import { getDownloadsDir, sanitizeFolderName } from './downloadFolders';
import { deleteVideoCompletely } from './videoDeletion';
import { isTidyRunning } from './videoTidy';
import { inProgressSql } from './watchProgress';
import { chosenByHandSql, maxAgeCutoff, readRetentionSettings, type RetentionSettings } from './retentionLimits';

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

export interface RetentionPlanItem {
  id: string;
  title: string;
  isShort: number;
  sizeBytes: number;
  reason: 'keep_last' | 'max_age';
}

/**
 * What a retention pass would remove from a channel, without removing
 * anything (the "Preview" button and the pass itself share this plan; the
 * preview passes the limits typed in the form, not saved yet).
 *
 * Only completed videos count. Order is upload date, then added date. A video
 * is protected — never pruned, never counted — when it sits in a personal
 * playlist, was added by hand, is no longer on YouTube (it could not be
 * downloaded again), or is being watched (started in the last 24 h without
 * being finished).
 */
export function planChannelPrune(db: Database.Database, channelId: string, now = Date.now(), settings: RetentionSettings | null = readRetentionSettings(db, channelId)): RetentionPlanItem[] {
  if (!settings) return [];

  const candidates = db.prepare(`
    SELECT v.id, v.title, v.is_short, v.was_live, v.upload_date, v.created_at, v.size_bytes
    FROM videos v
    WHERE v.channel_id = ? AND v.download_status = 'completed'
      AND NOT (
        ${chosenByHandSql('v')}
        OR EXISTS (SELECT 1 FROM video_checks k WHERE k.video_id = v.id AND k.gone_confirmed = 1)
        OR EXISTS (
          SELECT 1 FROM user_history h
          WHERE h.video_id = v.id AND h.watched_at >= ? AND ${inProgressSql('h', 'v')}
        )
      )
    ORDER BY (v.upload_date IS NULL), v.upload_date DESC, v.created_at DESC
  `).all(channelId, now - WATCHED_PROTECTION_MS) as {
    id: string; title: string; is_short: number; was_live: number | null; upload_date: string | null; created_at: number; size_bytes: number | null;
  }[];

  const plan = new Map<string, RetentionPlanItem>();
  const toItem = (row: typeof candidates[number], reason: RetentionPlanItem['reason']): RetentionPlanItem => ({
    id: row.id, title: row.title, isShort: row.is_short, sizeBytes: row.size_bytes || 0, reason,
  });

  // "Keep the N last": with shorts counted apart, videos and shorts each keep
  // their own N newest; together, they share one ranking (the query order).
  // Live recordings always keep their own N: their tab is listed apart, and a
  // weekly stream must not push the channel's videos out.
  if (settings.keepLast !== null) {
    const kept = { video: 0, short: 0, live: 0 };
    for (const row of candidates) {
      const bucket = row.was_live === 1 ? 'live' : row.is_short === 1 && settings.shortsSeparate ? 'short' : 'video';
      if (++kept[bucket] > settings.keepLast && !plan.has(row.id)) plan.set(row.id, toItem(row, 'keep_last'));
    }
  }

  // "Keep less than X days": anything uploaded before the cutoff goes. A video
  // without an upload date cannot be aged and stays.
  if (settings.maxAgeDays !== null) {
    const cutoff = maxAgeCutoff(settings.maxAgeDays, now);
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
