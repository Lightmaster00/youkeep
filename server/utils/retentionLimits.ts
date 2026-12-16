import type Database from 'better-sqlite3';

/**
 * A channel's retention limits, read by the retention pass (retention.ts) and
 * by the downloader, which never fetches what the next pass would remove.
 * Kept apart from retention.ts, which imports the downloader.
 */

export interface RetentionSettings {
  keepLast: number | null;
  maxAgeDays: number | null;
  shortsSeparate: boolean;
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

/** YYYYMMDD: a video uploaded before this day is past the age limit. */
export function maxAgeCutoff(maxAgeDays: number, now = Date.now()): string {
  return new Date(now - maxAgeDays * 24 * 60 * 60 * 1000).toISOString().slice(0, 10).replace(/-/g, '');
}

/**
 * SQL condition: videos row `v` was chosen by a person — added or queued by
 * hand, or put in a personal playlist — so retention never touches it.
 * added_by_hand is kept for good; is_manually_queued only lasts until the
 * download ends.
 */
export function chosenByHandSql(v: string): string {
  return `(${v}.added_by_hand = 1 OR ${v}.is_manually_queued = 1
    OR EXISTS (SELECT 1 FROM personal_playlist_videos ppv WHERE ppv.video_id = ${v}.id))`;
}
