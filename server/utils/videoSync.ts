// Scheduled and manual re-checks of every followed channel.
import crypto from 'crypto';
import { Cron } from 'croner';
import { getDb } from './db';
import { runSyncAllEntities } from './concurrency';
import { sanitizeCategories, sanitizeTags } from './videoInfo';
import { isEffectivelyPaused, isModuleEnabled } from './modules';
import { isShuttingDown } from './processTree';
import { usableStoredSchedule } from './validation';
import { SYNC_TYPE_CONFIG } from './autoSync';
import { ingestUrl } from './channelIngest';
import { startQueueWorker } from './queueWorker';
import { addLog } from './downloadLog';
import { getYtdlPath, buildSpawnEnv, runProcessAsync, YTDL_METADATA_TIMEOUT_MS } from './ytdlp';
import { getActiveCronJob, setActiveCronJob } from './downloadState';

/**
 * Channels a sync-all re-checks: only the followed ones. A channel an admin
 * paused (or a passive reference channel, created paused) is left paused:
 * sync-all never resumes it.
 */
export function listChannelsToSync(db: any): { id: string; title: string }[] {
  return db.prepare("SELECT id, title FROM channels WHERE sync_status = 'downloading'").all() as { id: string; title: string }[];
}

/**
 * Re-checks every followed channel (see listChannelsToSync) with yt-dlp
 * metadata ingestion, then triggers the queue worker.
 */
export async function syncAllChannels(): Promise<void> {
  const db = getDb();

  await runSyncAllEntities<{ id: string; title: string }>({
    db,
    activeFlagSettingKey: 'sync_all_active',
    pausedSettingKey: 'downloader_paused',
    moduleId: 'video',
    syncType: 'video',
    fetchEntities: () => listChannelsToSync(db),
    processEntity: async (ch) => {
      // Paused by an admin since the list was read: leave it paused.
      const current = db.prepare('SELECT sync_status FROM channels WHERE id = ?').get(ch.id) as { sync_status: string | null } | undefined;
      if (current?.sync_status !== 'downloading') return;
      console.log(`Updating channel: ${ch.title} (${ch.id})`);
      const url = `https://www.youtube.com/channel/${ch.id}`;
      try {
        await ingestUrl(url);
      } catch (err) {
        console.error(`Error updating channel ${ch.title} (${ch.id}):`, err);
      }
    },
    onStart: (count) => console.log(`Starting metadata update for all ${count} channels...`),
    onPaused: () => console.log('Global sync-all task aborted: downloader is paused.'),
    onComplete: () => console.log('Update of all channels completed successfully.'),
    onFatalError: (err) => console.error('Fatal error during syncAllChannels:', err),
    afterLoop: refreshCompletedVideosMetadata,
    startWorker: startQueueWorker,
  });
}

/**
 * Refreshes metadata (views, likes, comments) for completed videos.
 * Targets videos downloaded in the last 7 days and recently watched videos 
 * to keep sync fast while ensuring fresh data for active content.
 */
export async function refreshCompletedVideosMetadata(): Promise<void> {
  const db = getDb();

  const sevenDaysAgo = Date.now() - (7 * 24 * 60 * 60 * 1000);

  // Get completed videos that were recently downloaded or recently watched
  const videosToRefresh = db.prepare(`
    SELECT DISTINCT v.id, v.title, v.is_short
    FROM videos v
    LEFT JOIN user_history h ON v.id = h.video_id
    WHERE v.download_status = 'completed' AND v.id NOT LIKE 'local-%'
      AND (
        v.created_at > ?
        OR h.watched_at > ?
      )
    ORDER BY v.is_short DESC
    LIMIT 100
  `).all(sevenDaysAgo, sevenDaysAgo) as { id: string; title: string; is_short: number }[];

  if (videosToRefresh.length === 0) {
    addLog('Metadata refresh: no recent videos to update.');
    return;
  }

  addLog(`Metadata refresh: updating ${videosToRefresh.length} recently active videos...`);

  let ytdlPath: string;
  try {
    ytdlPath = await getYtdlPath();
  } catch (err) {
    addLog('Metadata refresh: yt-dlp not available, skipping.');
    return;
  }

  const env = buildSpawnEnv();

  let updated = 0;
  let commentsUpdated = 0;

  for (const video of videosToRefresh) {
    if (isShuttingDown()) break;
    // Check if global download is paused, or the Video module is disabled
    if (isEffectivelyPaused(db, 'downloader_paused', 'video')) {
      addLog('Metadata refresh aborted: downloader is paused or the Video module is disabled.');
      break;
    }

    const targetUrl = video.is_short
      ? `https://www.youtube.com/shorts/${video.id}`
      : `https://www.youtube.com/watch?v=${video.id}`;

    try {
      const child = await runProcessAsync(ytdlPath, [
        '--skip-download',
        '--dump-json',
        '--get-comments',
        '--no-playlist',
        targetUrl
      ], env, undefined, YTDL_METADATA_TIMEOUT_MS);

      if (child.status !== 0) {
        console.warn(`Metadata refresh failed for ${video.id}: ${child.stderr}`);
        continue;
      }

      const infoData = JSON.parse(child.stdout);

      // Update video metadata
      db.prepare(`
        UPDATE videos SET
          title = COALESCE(?, title),
          description = COALESCE(?, description),
          view_count = COALESCE(?, view_count),
          like_count = COALESCE(?, like_count),
          duration = COALESCE(?, duration),
          upload_date = COALESCE(?, upload_date),
          categories = ?,
          tags = ?,
          metadata_enriched_at = ?
        WHERE id = ?
      `).run(
        infoData.title || null,
        infoData.description || null,
        infoData.view_count ?? null,
        infoData.like_count ?? null,
        infoData.duration ?? null,
        infoData.upload_date || null,
        JSON.stringify(sanitizeCategories(infoData.categories)),
        JSON.stringify(sanitizeTags(infoData.tags)),
        Date.now(),
        video.id
      );
      updated++;

      // Update comments
      if (infoData.comments && Array.isArray(infoData.comments) && infoData.comments.length > 0) {
        const insertComment = db.prepare(`
          INSERT INTO comments (id, video_id, author, author_thumbnail, text, time_text, like_count, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            author = excluded.author,
            author_thumbnail = excluded.author_thumbnail,
            text = excluded.text,
            time_text = excluded.time_text,
            like_count = excluded.like_count
        `);

        const transaction = db.transaction((commentsList: any[]) => {
          for (const comment of commentsList) {
            insertComment.run(
              comment.id || crypto.randomUUID(),
              video.id,
              comment.author || 'Anonymous',
              comment.author_thumbnail || null,
              comment.text || '',
              comment.time_text || null,
              comment.like_count || 0,
              comment.timestamp ? comment.timestamp * 1000 : Date.now()
            );
          }
        });

        transaction(infoData.comments);
        commentsUpdated += infoData.comments.length;
      }
    } catch (err: any) {
      console.warn(`Metadata refresh error for video ${video.id}:`, err.message || err);
    }
  }

  addLog(`Metadata refresh complete: ${updated} videos updated, ${commentsUpdated} comments refreshed.`);
}

/** Stops the video sync cron job (shutdown). */
export function stopScheduler(): void {
  getActiveCronJob()?.stop();
  setActiveCronJob(null);
}

/**
 * Initializes the background scheduler from database settings.
 */
export function initScheduler(): void {
  const db = getDb();
  
  const enabledSetting = db.prepare("SELECT value FROM settings WHERE key = 'sync_cron_enabled'").get() as { value: string } | undefined;
  const scheduleSetting = db.prepare("SELECT value FROM settings WHERE key = 'sync_cron_schedule'").get() as { value: string } | undefined;
  
  const enabled = enabledSetting ? enabledSetting.value === '1' : false;
  const cronExpression = scheduleSetting?.value || SYNC_TYPE_CONFIG.video.defaultSchedule;

  if (getActiveCronJob()) {
    getActiveCronJob()!.stop();
    setActiveCronJob(null);
  }

  const usable = enabled ? usableStoredSchedule(db, 'sync_cron_enabled', cronExpression, 'video') : null;
  if (usable) {
    console.log(`Scheduling auto-sync cron job with expression: "${cronExpression}"`);
    try {
      const job = new Cron(usable, { protect: true, catch: (err: unknown) => console.error('Automated video sync failed:', err) }, async () => {
        if (!isModuleEnabled(db, 'video')) {
          console.log('Automated cron: Video module is disabled. Skipping.');
          return;
        }
        console.log('Automated cron trigger: starting channel synchronization...');
        const syncSetting = db.prepare("SELECT value FROM settings WHERE key = 'sync_all_active'").get() as { value: string } | undefined;
        if (syncSetting?.value === '1') {
          console.log('Automated cron: sync all is already active. Skipping.');
          return;
        }
        await syncAllChannels();
      });
      setActiveCronJob(job);
    } catch (err) {
      console.error(`Failed to register cron expression "${cronExpression}":`, err);
    }
  } else {
    console.log('Automated sync cron job is disabled.');
  }
}
