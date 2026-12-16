import { defineEventHandler, createError } from 'h3';
import { cancelDownload } from '../../../../utils/downloadCancel';
import { normalizeCustomSavePath } from '../../../../utils/downloadFolders';
import { normalizeDateAfter } from '../../../../utils/dateAfter';
import { readJsonObject, optionalBoolean, badRequest } from '../../../../utils/validation';
import { DOWNLOAD_QUALITIES, isValidDownloadQuality } from '../../../../utils/downloadQuality';
import { chosenByHandSql } from '../../../../utils/retentionLimits';
import { RETENTION_KEEP_LAST_MAX, RETENTION_MAX_AGE_DAYS_MAX } from '../../../../utils/retention';

export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const channelId = event.context.params?.id;

  if (!channelId) {
    throw createError({ statusCode: 400, statusMessage: 'Channel ID is required.' });
  }

  // A partial update: a field that is not sent keeps its current value.
  const body = await readJsonObject(event);
  const downloadVideos = optionalBoolean(body, 'downloadVideos');
  const downloadShorts = optionalBoolean(body, 'downloadShorts');
  const downloadLives = optionalBoolean(body, 'downloadLives');
  const { dateAfter, customSavePath, downloadQuality } = body;
  if (customSavePath !== undefined && customSavePath !== null && typeof customSavePath !== 'string') {
    badRequest('customSavePath must be a string.');
  }
  // downloadQuality: not sent keeps it, null or '' clears it (back to the
  // global default), otherwise one of the known qualities.
  let qualityValue: string | null | undefined;
  if (downloadQuality === undefined) {
    qualityValue = undefined;
  } else if (downloadQuality === null || downloadQuality === '') {
    qualityValue = null;
  } else if (isValidDownloadQuality(downloadQuality)) {
    qualityValue = downloadQuality;
  } else {
    badRequest(`downloadQuality must be one of: ${DOWNLOAD_QUALITIES.join(', ')}, or null.`);
  }
  // Retention limits: not sent keeps them, null or '' clears one, otherwise
  // an integer within the documented bounds.
  const retentionInt = (value: unknown, name: string, max: number): number | null | undefined => {
    if (value === undefined) return undefined;
    if (value === null || value === '') return null;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) {
      badRequest(`${name} must be an integer between 1 and ${max}, or empty.`);
    }
    return value;
  };
  const keepLastValue = retentionInt(body.retentionKeepLast, 'retentionKeepLast', RETENTION_KEEP_LAST_MAX);
  const maxAgeValue = retentionInt(body.retentionMaxAgeDays, 'retentionMaxAgeDays', RETENTION_MAX_AGE_DAYS_MAX);
  const shortsSeparateValue = optionalBoolean(body, 'retentionShortsSeparate');

  // dateAfter: not sent keeps it, null or '' clears it, otherwise a valid date.
  let dateAfterValue: string | null | undefined;
  if (dateAfter === undefined) {
    dateAfterValue = undefined;
  } else if (dateAfter === null || dateAfter === '') {
    dateAfterValue = null;
  } else {
    dateAfterValue = normalizeDateAfter(dateAfter);
    if (!dateAfterValue) badRequest('dateAfter must be a date (YYYY-MM-DD).');
  }

  // A save folder is an absolute path without '..' (empty clears it).
  let savePath: string | null = null;
  if (customSavePath !== undefined && customSavePath !== null && !(typeof customSavePath === 'string' && customSavePath.trim() === '')) {
    savePath = normalizeCustomSavePath(customSavePath);
    if (!savePath) {
      throw createError({ statusCode: 400, statusMessage: 'The save folder must be an absolute path without "..".' });
    }
  }

  const db = getDb();

  // Retrieve existing channel settings to preserve fields if not sent
  const channel = db.prepare('SELECT download_videos, download_shorts, download_lives, date_after, custom_save_path, download_quality, retention_keep_last, retention_max_age_days, retention_shorts_separate FROM channels WHERE id = ?').get(channelId) as
    { download_videos: number; download_shorts: number; download_lives: number; date_after: string | null; custom_save_path: string | null; download_quality: string | null; retention_keep_last: number | null; retention_max_age_days: number | null; retention_shorts_separate: number | null } | undefined;
  if (!channel) {
    throw createError({ statusCode: 404, statusMessage: 'Channel not found.' });
  }

  const livesVal = downloadLives !== undefined ? (downloadLives ? 1 : 0) : channel.download_lives;
  const videosVal = downloadVideos !== undefined ? (downloadVideos ? 1 : 0) : channel.download_videos;
  const shortsVal = downloadShorts !== undefined ? (downloadShorts ? 1 : 0) : channel.download_shorts;
  const formattedDate = dateAfterValue !== undefined ? dateAfterValue : channel.date_after;

  // Clean up non-completed videos that no longer match the new preferences,
  // before the channel row changes (its save folder locates the partial files):
  // a running download is stopped and every partial file removed first, so
  // no yt-dlp process keeps writing for a row that no longer exists.
  const removeUnfinished = (where: string, params: unknown[]) => {
    const rows = db.prepare(`SELECT id FROM videos WHERE channel_id = ? AND download_status != 'completed' AND ${where}`).all(channelId, ...params) as { id: string }[];
    for (const row of rows) cancelDownload(row.id, 'failed');
    db.prepare(`DELETE FROM videos WHERE channel_id = ? AND download_status != 'completed' AND ${where}`).run(channelId, ...params);
  };
  // Only for the options this request changes.
  if (downloadVideos === false) removeUnfinished('is_short = 0 AND COALESCE(was_live, 0) = 0', []);
  if (downloadShorts === false) removeUnfinished('is_short = 1', []);
  if (downloadLives === false) removeUnfinished('was_live = 1', []);
  if (dateAfterValue) removeUnfinished('upload_date IS NOT NULL AND upload_date < ?', [dateAfterValue]);

  // A new "keep the last N": the rest of the waiting queue leaves now instead of
  // being downloaded until the next sync trims it (that sync lists the N newest
  // again). Nothing already downloaded is touched here.
  if (keepLastValue && keepLastValue !== channel.retention_keep_last) {
    // Videos, shorts and live recordings are listed, and counted, apart.
    for (const kind of ['v.is_short = 0 AND COALESCE(v.was_live, 0) = 0', 'v.is_short = 1', 'v.was_live = 1']) {
      const waiting = db.prepare(`
        SELECT v.id FROM videos v
        WHERE v.channel_id = ? AND ${kind} AND v.download_status = 'pending' AND NOT ${chosenByHandSql('v')}
        ORDER BY (v.upload_date IS NULL), v.upload_date DESC, v.created_at ASC
        LIMIT -1 OFFSET ?
      `).all(channelId, keepLastValue) as { id: string }[];
      for (const row of waiting) {
        cancelDownload(row.id, 'failed');
        db.prepare('DELETE FROM videos WHERE id = ?').run(row.id);
      }
    }
  }

  // Update channel options
  db.prepare(`
    UPDATE channels 
    SET 
      download_videos = ?, 
      download_shorts = ?, 
      download_lives = ?, 
      date_after = ?,
      custom_save_path = ?,
      download_quality = ?,
      retention_keep_last = ?,
      retention_max_age_days = ?,
      retention_shorts_separate = ?
    WHERE id = ?
  `).run(
    videosVal,
    shortsVal,
    livesVal,
    formattedDate,
    // Not sent: the save folder stays as it is.
    customSavePath === undefined ? channel.custom_save_path : savePath,
    // Not sent: the quality choice stays as it is.
    qualityValue === undefined ? channel.download_quality : qualityValue,
    // Not sent: each retention setting keeps its current value.
    keepLastValue === undefined ? channel.retention_keep_last : keepLastValue,
    maxAgeValue === undefined ? channel.retention_max_age_days : maxAgeValue,
    shortsSeparateValue === undefined
      ? (channel.retention_shorts_separate ?? 1)
      : (shortsSeparateValue ? 1 : 0),
    channelId
  );

  return { success: true };
});
