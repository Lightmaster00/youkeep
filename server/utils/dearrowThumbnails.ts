import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type Database from 'better-sqlite3';
import { getDownloadsDir } from './downloadFolders';
import { getCachedBrandings } from './dearrow';
import { getThumbCacheDir, thumbnailDeps, withFfmpegSlot, THUMB_FFMPEG_TIMEOUT_MS } from './thumbnails';
import { ffprobeDuration } from './videoDurations';
import { isContained, resolveStoredPath } from './videoPaths';

/**
 * DeArrow thumbnails: the frame the community picked, taken from the local
 * video file and kept in the thumbnail cache (its sweep removes it after 90
 * days; it is made again on demand).
 */

/** A file this much shorter or longer than the video on YouTube was cut. */
export const MAX_DURATION_DRIFT_SECONDS = 2;
const MAX_WIDTH = 1280;

/** The prober, injectable so tests never start a real ffprobe. */
export const dearrowThumbDeps = { probeDuration: (file: string) => ffprobeDuration(file) };

// Frames that cannot be taken (file cut, ffmpeg failure): not tried at every view.
const refused = new Map<string, number>();
const REFUSED_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_REFUSED = 1000;
const inFlight = new Map<string, Promise<string | null>>();

function refuse(key: string): null {
  refused.delete(key);
  refused.set(key, Date.now());
  if (refused.size > MAX_REFUSED) refused.delete(refused.keys().next().value!);
  return null;
}

/** Forgets the refused frames (tests only). */
export function resetDearrowThumbnailsForTests(): void {
  refused.clear();
}

/**
 * The image file for a video whose access was ALREADY checked, or null to show
 * its usual thumbnail: nothing picked, no local file, or a file cut by
 * SponsorBlock, where the picked time points at another moment.
 */
export async function getDearrowThumbnail(db: Database.Database, videoId: string): Promise<string | null> {
  const branding = getCachedBrandings(db, [videoId]).get(videoId);
  if (!branding || branding.thumbTime === null) return null;
  const time = branding.thumbTime;

  const row = db.prepare('SELECT id, channel_id, local_video_path, duration FROM videos WHERE id = ?').get(videoId) as
    { id: string; channel_id: string; local_video_path: string | null; duration: number | null } | undefined;
  if (!row?.local_video_path) return null;
  const location = resolveStoredPath(db, row, { downloadsDir: getDownloadsDir() });
  const file = location.videoFile;
  if (!file || !isContained(location.baseDir, file)) return null;
  let stat: fs.Stats;
  try { stat = fs.statSync(file); } catch { return null; }

  const key = crypto.createHash('sha1').update(`${file}\u0000${stat.mtimeMs}\u0000${stat.size}\u0000${time}`).digest('hex');
  const out = path.join(getThumbCacheDir(), `dearrow-${key}.jpg`);
  if (fs.existsSync(out)) return out;
  if (Date.now() - (refused.get(key) ?? 0) < REFUSED_TTL_MS) return null;

  const existing = inFlight.get(out);
  if (existing) return existing;
  const job = (async (): Promise<string | null> => {
    const fileDuration = await dearrowThumbDeps.probeDuration(file);
    const expected = branding.videoDuration ?? row.duration;
    if (!fileDuration || time >= fileDuration) return refuse(key);
    if (expected && Math.abs(fileDuration - expected) > MAX_DURATION_DRIFT_SECONDS) return refuse(key);
    if (!(await thumbnailDeps.hasSpace())) return null;
    return withFfmpegSlot(async () => {
      fs.mkdirSync(path.dirname(out), { recursive: true });
      const tmp = `${out.slice(0, -'.jpg'.length)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp.jpg`;
      try {
        // -ss before -i jumps to the time instead of decoding up to it.
        await thumbnailDeps.runFfmpeg(
          ['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(time), '-i', file, '-frames:v', '1', '-vf', `scale='min(${MAX_WIDTH},iw)':-2`, '-q:v', '3', tmp],
          THUMB_FFMPEG_TIMEOUT_MS,
        );
        if (!fs.existsSync(tmp) || fs.statSync(tmp).size === 0) throw new Error('ffmpeg wrote no frame');
        fs.renameSync(tmp, out);
        return out;
      } catch (err: any) {
        console.warn(`[dearrow] No frame for ${videoId} at ${time}s: ${err?.message || err}`);
        try { fs.rmSync(tmp, { force: true }); } catch {}
        return refuse(key);
      }
    });
  })().catch(() => null);
  inFlight.set(out, job);
  try {
    return await job;
  } finally {
    inFlight.delete(out);
  }
}
