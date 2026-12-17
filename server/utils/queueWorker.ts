// The persistent worker that takes pending videos off the queue.
import { getDb } from './db';
import { notifyDownloadFailed, notifyNewVideoCompleted } from './notifications';
import { hasEnoughDiskSpace, parseMaxConcurrentDownloads, hasCapacityForMoreDownloads, workerErrorBackoffMs, resetStaleDownloadsForTable } from './concurrency';
import { isEffectivelyPaused } from './modules';
import { isShuttingDown } from './processTree';
import { isWipeInProgress } from './libraryWipe';
import { runInBackground } from './background';
import { addLog } from './downloadLog';
import { getIsProcessing, wakeWorker, setIsProcessing, setWorkerShouldRun, getWorkerShouldRun, sleepOrWakeable, getActiveDownloadCount, activeProcesses, incrementActiveDownloadCount, decrementActiveDownloadCount } from './downloadState';
import { getDownloadsDirState, getDownloadsDir, resolveChannelBaseDir } from './downloadFolders';
import { downloadVideoFile, DateFilterSkipError } from './videoDownload';
import { cleanupPartialFiles } from './downloadCancel';
import { indexNewVideoSubtitles } from './subtitleIndex';
import { measureNewMedia } from './loudness';

// The last blocked reason reported, so the loud error is logged once per change.
let reportedBlockedReason: string | null = null;

/** Logs (loudly, once per change) that downloads are blocked, or that they resume. */
function reportDownloadsBlocked(reason: string | null): void {
  if (reason === reportedBlockedReason) return;
  if (reason) {
    console.error(`[Downloader] Downloads are blocked: ${reason}`);
    addLog(`Downloads blocked: ${reason} Waiting until it is available again.`);
  } else {
    addLog('The downloads folder is available again: downloads resume.');
  }
  reportedBlockedReason = reason;
}

/**
 * Background loop that processes the download queue.
 * Persistent: polls every few seconds instead of exiting when empty.
 */
export async function startQueueWorker() {
  if (getIsProcessing()) {
    // Worker already running — wake it up if it is sleeping so it checks the queue instantly
    addLog('Worker already running. Waking the worker...');
    wakeWorker();
    return;
  }
  setIsProcessing(true);
  setWorkerShouldRun(true);
  addLog('Starting the queue worker (persistent mode)...');

  try {
    const db = getDb();
    let consecutiveSystemErrors = 0;

    while (getWorkerShouldRun()) {
      try {
        // Check if global download is paused, or the Video module is disabled
        if (isEffectivelyPaused(db, 'downloader_paused', 'video')) {
          // Don't exit — just wait and poll again when unpaused
          await sleepOrWakeable(5000);
          continue;
        }

        // A library wipe is deleting channels/videos right now — don't start
        // any new download while that's happening.
        if (isWipeInProgress()) {
          await sleepOrWakeable(5000);
          continue;
        }

        // A configured downloads folder that is unavailable (unmounted share,
        // permissions): wait for it rather than write somewhere else.
        const blockedReason = getDownloadsDirState().blockedReason;
        reportDownloadsBlocked(blockedReason);
        if (blockedReason) {
          await sleepOrWakeable(15_000);
          continue;
        }

        // Check disk space first — it's the only await in this sequence, so running it
        // before the capacity checks below ensures nothing yields the event loop between
        // those checks passing and the counter increment, closing the race window on this
        // pipeline's own cap.
        if (!(await hasEnoughDiskSpace(getDownloadsDir()))) {
          await sleepOrWakeable(5000);
          continue;
        }

        // Respect the concurrency limit, read fresh every iteration so changes apply live
        const concurrencySetting = db.prepare("SELECT value FROM settings WHERE key = 'max_concurrent_downloads'").get() as { value: string } | undefined;
        const maxConcurrent = parseMaxConcurrentDownloads(concurrencySetting?.value);
        if (!hasCapacityForMoreDownloads(getActiveDownloadCount(), maxConcurrent)) {
          await sleepOrWakeable(1000);
          continue;
        }

        // Find next pending video from active channels or manually queued, respecting priority and resuming partial downloads first
        const video = db.prepare(`
          SELECT v.id, v.title, v.channel_id
          FROM videos v
          JOIN channels c ON v.channel_id = c.id
          WHERE v.download_status = 'pending' AND (c.sync_status = 'downloading' OR v.is_manually_queued = 1)
            AND v.id IS NOT NULL AND v.id != ''
            AND v.id NOT IN (SELECT value FROM json_each(?))
          ORDER BY
            v.priority DESC,
            v.is_short DESC,
            CASE WHEN v.download_progress > 0 THEN 0 ELSE 1 END,
            COALESCE(v.retry_count, 0) ASC,
            v.created_at ASC
          LIMIT 1
        `).get(JSON.stringify([...activeProcesses.keys()])) as { id: string; title: string; channel_id: string } | undefined;

        consecutiveSystemErrors = 0;
        if (!video) {
          // No pending videos — sleep and poll again (don't exit)
          await sleepOrWakeable(3000);
          continue;
        }

        consecutiveSystemErrors = 0;

        // The folder actually written: the channel's own save folder when it has one.
        const target = db.prepare('SELECT custom_save_path FROM channels WHERE id = ?').get(video.channel_id) as { custom_save_path: string | null } | undefined;
        const targetDir = resolveChannelBaseDir(target?.custom_save_path);
        if (targetDir !== getDownloadsDir() && !(await hasEnoughDiskSpace(targetDir))) {
          addLog(`Not enough free space in ${targetDir}: download of "${video.title}" waits.`);
          await sleepOrWakeable(30_000);
          continue;
        }
        if (!hasCapacityForMoreDownloads(getActiveDownloadCount(), maxConcurrent) || activeProcesses.has(video.id)) continue;

        addLog(`Starting download: "${video.title}" (ID: ${video.id})`);

        // Update status to downloading, keeping the existing progress if it exists
        db.prepare(`
          UPDATE videos
          SET download_status = 'downloading',
              download_progress = COALESCE(download_progress, 0),
              download_speed = '0KB/s',
              download_eta = '--:--',
              last_error = null
          WHERE id = ?
        `).run(video.id);

        // Claim a capacity slot synchronously (no await between the check above and here,
        // so no other loop iteration can interleave) then launch the download without
        // awaiting it, so the orchestrator can immediately go check for more capacity/work.
        incrementActiveDownloadCount();
        runInBackground('runSingleDownload', () => runSingleDownload(video.id, video.title, video.channel_id));
      } catch (loopErr: any) {
        consecutiveSystemErrors++;
        // Never stops for good: waits longer after each error in a row (at most 60 s).
        const delay = workerErrorBackoffMs(consecutiveSystemErrors);
        addLog(`System error in the worker loop (${consecutiveSystemErrors} in a row, retrying in ${delay / 1000} s): ${loopErr.message || loopErr}`);
        await sleepOrWakeable(delay);
      }
    }
  } catch (err: any) {
    addLog(`Fatal worker error: ${err.message || err}`);
  } finally {
    setIsProcessing(false);
    setWorkerShouldRun(false);
    addLog('Queue worker stopped.');
  }
}

/**
 * Records a download attempt that ended in an error. The attempt may have been
 * ended on purpose while it ran: a pause (status set back to 'pending', or the
 * global pause) keeps it queued with its progress; an admin cancel (status set
 * to 'failed' by cancelDownload) leaves it failed, so the worker does not
 * restart it until the admin retries it. Otherwise it is a genuine failure:
 * re-queued at the end of the queue, or marked failed after MAX_RETRY_COUNT.
 */
export function recordFailedAttempt(videoId: string, videoTitle: string, errMsg: string): void {
  // Killed by a server shutdown: left as is, reset to pending at the next start.
  if (isShuttingDown()) return;
  const db = getDb();
  const MAX_RETRY_COUNT = 3;
  addLog(`Download FAILED for video "${videoTitle}" (${videoId}): ${errMsg}`);

  const currentVideo = db.prepare('SELECT download_status, retry_count FROM videos WHERE id = ?').get(videoId) as { download_status: string; retry_count: number | null } | undefined;
  const pausedSetting = db.prepare("SELECT value FROM settings WHERE key = 'downloader_paused'").get() as { value: string } | undefined;
  const isPausedGlobal = pausedSetting?.value === '1';

  if (currentVideo?.download_status === 'failed') {
    addLog(`Download of video "${videoTitle}" (${videoId}) was cancelled; it stays failed until it is retried.`);
    return;
  }

  if (isPausedGlobal || currentVideo?.download_status === 'pending') {
    addLog(`Download of video "${videoTitle}" (${videoId}) was interrupted or intentionally paused.`);
    // Ensure status is pending, speed/eta are null, but preserve progress and files.
    // This is a deliberate interruption, not a genuine failure — retry_count is untouched.
    db.prepare(`
      UPDATE videos
      SET download_status = 'pending', download_speed = null, download_eta = null
      WHERE id = ?
    `).run(videoId);
  } else {
    const nextRetryCount = (currentVideo?.retry_count ?? 0) + 1;
    if (nextRetryCount >= MAX_RETRY_COUNT) {
      // Exhausted retries — mark failed and stop consuming queue turns. Not requeued
      // (created_at is not bumped), so the queue worker's `WHERE download_status = 'pending'`
      // query will never pick this row up again until an explicit retry-failed request.
      db.prepare(`
        UPDATE videos
        SET download_status = 'failed', download_progress = 0, download_speed = null, download_eta = null, is_manually_queued = 0, last_error = ?, retry_count = ?
        WHERE id = ?
      `).run(errMsg, nextRetryCount, videoId);
      addLog(`Video "${videoTitle}" (${videoId}) permanently marked as failed after ${nextRetryCount} attempts.`);
      notifyDownloadFailed({ title: videoTitle, error: errMsg });
    } else {
      // Back to pending; the worker takes videos with fewer failed attempts first,
      // so it goes to the end of the queue without touching created_at (which
      // is when it was added, shown as such).
      db.prepare(`
        UPDATE videos
        SET download_status = 'pending', download_progress = 0, download_speed = null, download_eta = null, is_manually_queued = 0, last_error = ?, retry_count = ?
        WHERE id = ?
      `).run(errMsg, nextRetryCount, videoId);
    }
  }
}

/**
 * Runs a single video download to completion and updates its DB status accordingly.
 * Deliberately not awaited by the orchestrator loop in startQueueWorker: a failure or
 * long runtime here is isolated to this video and never blocks other concurrent downloads.
 */
async function runSingleDownload(videoId: string, videoTitle: string, channelId: string): Promise<void> {
  const db = getDb();
  try {
    try {
      await downloadVideoFile(videoId, channelId);
    } catch (err) {
      if (!(err instanceof DateFilterSkipError)) throw err;
      // Older than the channel's date filter: it leaves the catalog like any video the
      // filter excludes (a later sync lists it again if the filter changes).
      cleanupPartialFiles(videoId, channelId);
      db.prepare("DELETE FROM videos WHERE id = ? AND download_status != 'completed'").run(videoId);
      // Past the age limit for good: no need to ask YouTube again at every sync.
      if (err.byRetention) {
        db.prepare("INSERT OR REPLACE INTO pruned_videos (video_id, channel_id, pruned_at, reason) VALUES (?, ?, ?, 'max_age')").run(videoId, channelId, Date.now());
      }
      addLog(`Skipped "${videoTitle}" (${videoId}): ${err.message}`);
      return;
    }
    // Mark as completed
    db.prepare(`
      UPDATE videos
      SET download_status = 'completed', download_progress = 100, download_speed = null, download_eta = null, is_manually_queued = 0, last_error = null, retry_count = 0
      WHERE id = ?
    `).run(videoId);
    addLog(`Download SUCCEEDED: "${videoTitle}"`);
    indexNewVideoSubtitles(videoId);
    measureNewMedia('video', videoId);
    // Fire-and-forget: a notification never slows the queue down.
    notifyNewVideoCompleted({ title: videoTitle, kind: 'video', id: videoId });
  } catch (err: any) {
    recordFailedAttempt(videoId, videoTitle, err.message || String(err));
    // Brief pause so a rapidly-failing video isn't immediately re-picked; scoped to this
    // video's own task so it doesn't block the orchestrator or other concurrent downloads.
    await new Promise(resolve => setTimeout(resolve, 2000));
  } finally {
    decrementActiveDownloadCount();
    // Wake the orchestrator in case it's sleeping on a "no capacity" or "no work" check
    wakeWorker();
  }
}

/**
 * Stops the persistent queue worker gracefully after the current download finishes.
 */
export function stopQueueWorker() {
  setWorkerShouldRun(false);
  addLog('Queue worker stop requested.');
}

/**
 * Resets any stale downloads stuck in 'downloading' status back to 'pending'
 */
export function resetStaleDownloads() {
  resetStaleDownloadsForTable(getDb(), 'videos', 'interrupted downloads', 'downloads', addLog);
}

/** Tells the persistent workers to stop and wakes them, so they exit now (shutdown). */
export function stopVideoWorkerNow(): void {
  setWorkerShouldRun(false);
  wakeWorker();
}
