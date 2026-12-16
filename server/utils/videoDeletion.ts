import fs from 'fs';
import path from 'path';
import { getDb } from './db';
import { channelBaseDirs, isContained, isValidMediaId, removeVideoFiles, removeVideoLeftovers, resolveStoredPath, videoChannelFolder } from './videoPaths';

/**
 * The downloader functions the deletion needs. Callers pass them in: the API
 * route hands over its own (auto-imported) references, retention passes the
 * real ones — so both go through exactly one copy of this logic.
 */
export interface VideoDeletionDeps {
  cancelDownload: (videoId: string) => unknown;
  getDownloadsDir: () => string;
  sanitizeFolderName: (name: string) => string;
}

/**
 * Deletes a video for good: its database row and every file on disk (its own
 * folder, legacy flat files, partial-download leftovers under any base the
 * downloader may have written to). Extracted from DELETE /api/admin/videos/:id
 * so retention pruning reuses exactly the same path logic instead of
 * duplicating it.
 *
 * Returns null when no such video exists; otherwise { success: true } and,
 * when files could not be removed, a human-readable warning.
 */
export function deleteVideoCompletely(videoId: string, deps: VideoDeletionDeps): { success: true; warning?: string } | null {
  const db = getDb();

  // 1. Retrieve video details to get local paths and channel ID
  const video = db.prepare('SELECT id, title, channel_id, local_video_path, local_thumbnail_path FROM videos WHERE id = ?').get(videoId) as {
    id: string;
    title: string;
    channel_id: string;
    local_video_path: string | null;
    local_thumbnail_path: string | null;
  } | undefined;

  if (!video) return null;

  // Resolve the channel's actual on-disk directory (default downloads dir or
  // a custom_save_path) *before* deleting, so custom-path channels don't leak files.
  const channel = db.prepare('SELECT title, custom_save_path FROM channels WHERE id = ?').get(video.channel_id) as {
    title: string;
    custom_save_path: string | null;
  } | undefined;
  // Where this video's files are, resolved before its row is deleted: its own
  // folder (one folder per video) or, for legacy videos, the channel folder,
  // under the base the downloader wrote it to (see channelBaseDirs).
  const location = resolveStoredPath(db, video, { downloadsDir: deps.getDownloadsDir() });
  const basePath = location.baseDir;
  // The folder holding its video folders (named like the downloader does) and,
  // for downloads made before one folder per video, its flat <id>.* files.
  const channelFolderName = deps.sanitizeFolderName(channel?.title || video.channel_id);
  const channelDir = path.resolve(basePath, videoChannelFolder(channel?.title, video.channel_id));
  const legacyDir = path.resolve(basePath, channelFolderName);

  // 2. Kill the download if it's running
  deps.cancelDownload(videoId);

  // 3. Delete from database
  db.prepare('DELETE FROM videos WHERE id = ?').run(videoId);

  // Leftovers of earlier attempts under the other base the downloader may have
  // written to (the save folder changed writability, see channelBaseDirs): only
  // this video's own folder and flat partial files there. Its location's base
  // is handled below.
  const otherBases = channelBaseDirs(channel?.custom_save_path, deps.getDownloadsDir())
    .filter((base) => base !== path.resolve(basePath));
  // An id that is not a plain YouTube id never names a file to remove by
  // pattern (only its stored location, handled below, is trusted).
  const validId = isValidMediaId(videoId);
  if (validId) removeVideoLeftovers({ bases: otherBases, channelFolder: channelFolderName, id: videoId });

  if (location.layout === 'new') {
    let warning: string | undefined;
    // Only a folder directly in this channel's folder (or the channel base
    // itself, for a custom save path ending in the channel folder name) is
    // ever touched; a stored path pointing elsewhere is left alone.
    const parent = path.dirname(location.dir);
    const inChannelFolder = parent === channelDir
      || (parent === path.resolve(basePath) && path.basename(parent) === path.basename(channelDir));
    if (inChannelFolder) {
      // Removes the folder only when it holds nothing but this video's files.
      const { failed } = removeVideoFiles(location);
      if (failed > 0) warning = `The video was deleted, but ${failed} of its files could not be removed from disk (see the server log).`;
    } else {
      console.error(`Video ${videoId}: stored folder ${location.dir} is outside its channel folder ${channelDir}; files left in place.`);
      warning = 'The video was deleted, but its files are outside its channel folder and were left in place.';
    }
    // A video without a stored path may still have partial files from a
    // download started before the one-folder-per-video layout: fall through
    // to the legacy list below (exact <id>.<ext> names in the channel folder).
    if (video.local_video_path) return warning ? { success: true, warning } : { success: true };
  }

  // 4. Remove local files from disk (any container extension, thumbnail,
  // subtitles, metadata, and partial-download leftovers), only from a folder
  // strictly inside the base (a title like '..' points at the folder above it).
  if (!validId || !isContained(basePath, legacyDir)) return { success: true };
  const videoExtensions = ['mp4', 'webm', 'mkv', '3gp', 'flv'];
  const filesToRemove = [
    ...videoExtensions.map(ext => path.join(legacyDir, `${videoId}.${ext}`)),
    ...videoExtensions.map(ext => path.join(legacyDir, `${videoId}.${ext}.part`)),
    ...videoExtensions.map(ext => path.join(legacyDir, `${videoId}.${ext}.ytdl`)),
    path.join(legacyDir, `${videoId}.jpg`),
    path.join(legacyDir, `${videoId}.vtt`),
    path.join(legacyDir, `${videoId}.info.json`),
  ];

  filesToRemove.forEach(f => {
    if (!isContained(legacyDir, f)) return;
    if (fs.existsSync(f)) {
      try {
        fs.unlinkSync(f);
      } catch (err: any) {
        console.error(`Failed to delete video file ${f}:`, err);
      }
    }
  });

  return { success: true };
}