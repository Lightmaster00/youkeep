import { defineNitroPlugin } from 'nitropack/dist/runtime/plugin';
import { initScheduler, syncAllChannels } from '../utils/videoSync';
import { resetStaleDownloads, startQueueWorker } from '../utils/queueWorker';
import { updateYtdl } from '../utils/ytdlp';
import { sweepYtdlpRuns } from '../utils/ytdlpOptions';
import { resumeInterruptedChannelImports } from '../utils/channelIngest';
import { getDownloadsDirState } from '../utils/downloadFolders';
import { backfillMissingVideoDurations, backfillMissingVideoSizes } from '../utils/videoDurations';
import { getDb } from '../utils/db';
import { resetStaleMusicDownloads, startMusicQueueWorker, initMusicScheduler, resumeInterruptedArtistImports, syncAllMusicArtists } from '../utils/musicDownloader';
import { resetStalePodcastDownloads, startPodcastQueueWorker, initPodcastScheduler, syncAllPodcastShows } from '../utils/podcastDownloader';
import { scheduleStartupAlbumMatch } from '../utils/albumMatchRunner';
import { scheduleStartupMetadataBackfill } from '../utils/metadataBackfill';
import { startThumbCacheSweep, sweepThumbCache } from '../utils/thumbnails';
import { sweepArtwork } from '../utils/artworkCache';
import { startAfterUpdate } from '../utils/startup';
import { resetSyncAllFlags } from '../utils/concurrency';
import { runInBackground } from '../utils/background';
import { scheduleStartupCatchUp } from '../utils/autoSync';
import { initRetentionScheduler } from '../utils/retention';

// Fire-and-forget: fills NULL durations of already-downloaded videos via ffprobe.
function runDurationBackfill() {
  backfillMissingVideoDurations(getDb())
    .then((r) => { if (r.checked > 0) console.log(`YouKeep Scheduler Plugin: duration backfill checked ${r.checked}, updated ${r.updated}`); })
    .catch((err) => console.error('YouKeep Scheduler Plugin: duration backfill failed:', err));
}

// Fire-and-forget: fills NULL file sizes of already-downloaded videos from their stored file.
function runSizeBackfill() {
  backfillMissingVideoSizes(getDb())
    .then((r) => { if (r.updated > 0) console.log(`YouKeep Scheduler Plugin: size backfill checked ${r.checked}, updated ${r.updated}`); })
    .catch((err) => console.error('YouKeep Scheduler Plugin: size backfill failed:', err));
}

// Follows whose background listing a restart interrupted are queued again.
function resumeInterruptedImports() {
  for (const resume of [resumeInterruptedArtistImports, resumeInterruptedChannelImports]) {
    try {
      resume();
    } catch (err) {
      console.error('YouKeep Scheduler Plugin: could not resume interrupted imports:', err);
    }
  }
  // Tracks not checked for an album yet (an interrupted run, older downloads) are matched after a short delay.
  try {
    scheduleStartupAlbumMatch();
  } catch (err) {
    console.error('YouKeep Scheduler Plugin: could not schedule album matching:', err);
  }
  // Categories/tags of videos downloaded before they were captured, 120 s after boot.
  try {
    scheduleStartupMetadataBackfill();
  } catch (err) {
    console.error('YouKeep Scheduler Plugin: could not schedule the video category lookup:', err);
  }
}

export default defineNitroPlugin((nitroApp) => {
  // Resized thumbnails nobody asked for in 90 days (they are regenerated on demand).
  try {
    const removed = sweepThumbCache();
    if (removed > 0) console.log(`YouKeep Scheduler Plugin: removed ${removed} old cached thumbnail(s).`);
    const art = sweepArtwork();
    if (art > 0) console.log(`YouKeep Scheduler Plugin: removed ${art} cover(s) and avatar(s) unused for 180 days.`);
  } catch (err) {
    console.error('YouKeep Scheduler Plugin: thumbnail cache sweep failed:', err);
  }
  // ...and again every day while the server runs.
  nitroApp.hooks.hook('close', startThumbCacheSweep());

  // Cookie copies of yt-dlp runs a killed server left behind.
  try {
    sweepYtdlpRuns();
  } catch (err) {
    console.error('YouKeep Scheduler Plugin: could not remove old yt-dlp run folders:', err);
  }

  console.log('YouKeep Scheduler Plugin: Initializing background cron jobs...');
  initScheduler();
  initMusicScheduler();
  initPodcastScheduler();
  // Daily retention sweep over the channels that set a limit.
  initRetentionScheduler();

  // Clean up interrupted downloads and start processing immediately on startup
  console.log('YouKeep Scheduler Plugin: Cleaning up stale downloads...');
  try {
    resetStaleDownloads();
    resetStaleMusicDownloads();
    resetStalePodcastDownloads();
    // A restart during a sync-all must not leave it "running" forever.
    resetSyncAllFlags(getDb());

    // A server that was off when a scheduled sync was due catches up once,
    // 60 s after boot, for every type whose last sync is overdue.
    nitroApp.hooks.hook('close', scheduleStartupCatchUp({
      getDb,
      runners: { video: syncAllChannels, music: syncAllMusicArtists, podcast: syncAllPodcastShows },
      blockedReason: () => getDownloadsDirState().blockedReason,
    }));

    // Check and update yt-dlp in the background; the queue workers start when
    // it settles, or after a guard delay if it hangs (never blocked by it).
    // Podcasts don't need yt-dlp, but starting all three together keeps
    // startup ordering simple.
    startAfterUpdate(updateYtdl, () => {
      runInBackground('startQueueWorker', () => startQueueWorker());
      runInBackground('startMusicQueueWorker', () => startMusicQueueWorker());
      runInBackground('startPodcastQueueWorker', () => startPodcastQueueWorker());
      runDurationBackfill();
      runSizeBackfill();
      resumeInterruptedImports();
    });
  } catch (err) {
    console.error('Failed to run startup tasks:', err);
  }
});
