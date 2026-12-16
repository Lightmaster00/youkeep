// Cancelling or pausing a download, and removing the files an attempt leaves behind.
import fs from 'fs';
import path from 'path';
import { getDb } from './db';
import { isValidMediaId, isContained, resolveVideoPaths, removeVideoFiles, channelBaseDirs, storedFileCandidates, removeVideoLeftovers, type VideoPaths, locateDownloadedFiles } from './videoPaths';
import { stopProgressWriter } from './progressWriter';
import { isShuttingDown, killProcessTree } from './processTree';
import { addLog } from './downloadLog';
import { resolveChannelBaseDir, sanitizeFolderName, getDownloadsDir } from './downloadFolders';
import { keepFilesOnExit, activeProcesses, activeCommentProcesses } from './downloadState';
import { stopCommentExtraction } from './videoCommentFetch';

// Removes a video's downloaded/partial files from disk, honoring the
// channel's custom_save_path if set. Used both on explicit cancel and on
// watchdog timeout so partial downloads never linger indefinitely.
// Covers both layouts: legacy files directly in the channel folder, and the
// video's own folder (one folder per video, named from its title).
export function cleanupPartialFiles(videoId: string, channelId: string): void {
  // An id that is not a plain YouTube id never names a file to remove.
  if (!isValidMediaId(videoId)) {
    addLog(`Partial-file cleanup skipped for an invalid video id: ${JSON.stringify(String(videoId)).slice(0, 80)}`);
    return;
  }
  const db = getDb();
  const channel = db.prepare('SELECT title, custom_save_path FROM channels WHERE id = ?').get(channelId) as { title: string; custom_save_path: string | null } | undefined;
  const basePath = resolveChannelBaseDir(channel?.custom_save_path);
  const channelFolder = sanitizeFolderName(channel?.title || channelId);
  const channelDir = path.join(basePath, channelFolder);
  const mp4File = path.join(channelDir, `${videoId}.mp4`);
  const jpgFile = path.join(channelDir, `${videoId}.jpg`);
  const partFile = path.join(channelDir, `${videoId}.mp4.part`);
  const ytdlPartFile = path.join(channelDir, `${videoId}.mp4.ytdl`);

  // Legacy flat files: only from a channel folder strictly inside the base
  // (a title like '..' would otherwise point at the folder above it).
  if (isContained(basePath, channelDir)) {
    // Legacy per-format partials (e.g. <id>.f137.mp4.part, <id>.f140.m4a.ytdl).
    let legacyFragments: string[] = [];
    try {
      legacyFragments = fs.readdirSync(channelDir)
        .filter(f => f.startsWith(`${videoId}.f`) && (f.endsWith('.part') || f.endsWith('.ytdl')))
        .map(f => path.join(channelDir, f));
    } catch (e) {}

    [mp4File, jpgFile, partFile, ytdlPartFile, ...legacyFragments].forEach(f => {
      if (!isContained(channelDir, f)) return;
      if (fs.existsSync(f)) {
        try { fs.unlinkSync(f); } catch (e) {}
      }
    });
  }

  // The video's own folder: the one already on disk for this id (even if the
  // title changed since), else the one named from the current title.
  const video = db.prepare('SELECT title, local_video_path FROM videos WHERE id = ?').get(videoId) as { title: string; local_video_path: string | null } | undefined;
  const paths = resolveVideoPaths({ baseDir: basePath, channelFolder, title: video?.title, id: videoId });
  try {
    removeVideoFiles({ layout: 'new', baseDir: basePath, dir: paths.dir, baseName: paths.baseName, urlDir: paths.urlDir, videoFile: null });
  } catch (e) {}

  // Leftovers of earlier attempts under the other base the downloader may have
  // written to (the save folder changed writability, see channelBaseDirs). The
  // video's stored file there, if any, is its finished copy and stays.
  const others = channelBaseDirs(channel?.custom_save_path, getDownloadsDir())
    .filter((base) => base !== path.resolve(basePath));
  if (others.length > 0) {
    const keepFiles = video?.local_video_path ? storedFileCandidates(others, channelFolder, video.local_video_path) : [];
    removeVideoLeftovers({ bases: others, channelFolder, id: videoId, keepFiles });
  }
}

/**
 * Called when a download's yt-dlp process exits unsuccessfully: removes its
 * partial files, unless the exit comes from a pause that keeps them for resume.
 */
export function cleanupAfterFailedExit(videoId: string, channelId: string): void {
  if (keepFilesOnExit.delete(videoId) || isShuttingDown()) return;
  cleanupPartialFiles(videoId, channelId);
}

/**
 * Called when yt-dlp exits with a non-zero code. With --ignore-errors, yt-dlp
 * exits 1 after a non-fatal error (a subtitle, thumbnail or comment request
 * that failed) even when the video itself was fully downloaded and merged.
 * Returns true when that finished video file is there: it is kept and the
 * download is finalized as a success. Otherwise removes this attempt's
 * partial files (as before) and returns false. A process killed by a signal
 * (cancel, pause, timeout: code null) never counts as finished.
 */
export function keepFinishedOutputAfterError(videoId: string, channelId: string, code: number | null, paths: VideoPaths): boolean {
  if (code !== null && code !== 0) {
    const { videoFile } = locateDownloadedFiles(paths);
    let finished = false;
    try {
      const stat = videoFile ? fs.lstatSync(videoFile) : null;
      finished = !!stat && stat.isFile() && stat.size > 0;
    } catch {}
    if (finished) {
      keepFilesOnExit.delete(videoId);
      return true;
    }
  }
  cleanupAfterFailedExit(videoId, channelId);
  return false;
}

/** The last_error of a download an admin cancelled (videos and music tracks). */
export const CANCELLED_BY_ADMIN_MESSAGE = 'Cancelled by an admin.';

/**
 * Terminates an active download process and deletes temporary files.
 */
export function cancelDownload(videoId: string, targetStatus: 'failed' | 'pending' = 'pending', keepProgressAndFiles = false): boolean {
  const child = activeProcesses.get(videoId);
  const db = getDb();
  // A pause keeps the latest progress: write what the throttle still holds first.
  stopProgressWriter('videos', videoId);

  if (child) {
    // A pause keeps the partial files: the process's exit must not remove them.
    if (keepProgressAndFiles) keepFilesOnExit.add(videoId);
    else keepFilesOnExit.delete(videoId);
    killProcessTree(child);
    activeProcesses.delete(videoId);
  }
  stopCommentExtraction(videoId);

  // Update status back to targetStatus
  if (keepProgressAndFiles) {
    db.prepare(`
      UPDATE videos 
      SET download_status = ?, download_speed = null, download_eta = null
      WHERE id = ?
    `).run(targetStatus, videoId);
  } else {
    db.prepare(`
      UPDATE videos 
      SET download_status = ?, download_progress = 0, download_speed = null, download_eta = null
      WHERE id = ?
    `).run(targetStatus, videoId);
  }

  // Retrieve channelId to clean up local part files
  if (!keepProgressAndFiles) {
    const video = db.prepare('SELECT channel_id FROM videos WHERE id = ?').get(videoId) as { channel_id: string } | undefined;
    if (video) {
      cleanupPartialFiles(videoId, video.channel_id);
    }
  }

  return true;
}

/**
 * Before a channel (or the whole library) is deleted: kills only the
 * downloads actually running for its videos (and their comment extraction).
 * Their files are left to the channel folder removal, so nothing is done per
 * video: deleting a channel with thousands of videos stays instant.
 */
export function stopActiveDownloadsOfChannel(channelId: string): number {
  const ids = [...activeProcesses.keys(), ...activeCommentProcesses.keys()];
  if (ids.length === 0) return 0;
  const db = getDb();
  const owner = db.prepare('SELECT 1 FROM videos WHERE id = ? AND channel_id = ?');
  let stopped = 0;
  for (const id of new Set(ids)) {
    if (!owner.get(id, channelId)) continue;
    stopProgressWriter('videos', id);
    const child = activeProcesses.get(id);
    if (child) {
      keepFilesOnExit.add(id); // the folder removal takes the files
      killProcessTree(child);
      activeProcesses.delete(id);
    }
    stopCommentExtraction(id);
    stopped++;
  }
  return stopped;
}
