// The comment extraction that runs next to a video download.
import crypto from 'crypto';
import { getDb } from './db';
import { killProcessTree } from './processTree';
import { spawnYtdlp } from './ytdlp';
import { maxCommentsWithin } from './ytdlpOptions';
import { activeCommentProcesses } from './downloadState';

/** Hard limit of the parallel comment extraction of one video. */
export const COMMENTS_TIMEOUT_MS = 10 * 60 * 1000;
/** Its output is dropped (and the process killed) beyond this size. */
export const COMMENTS_MAX_STDOUT_BYTES = 30 * 1024 * 1024;
/** At most this many comments are fetched per video. */
export const COMMENTS_MAX_COUNT = 10_000;

/** Kills the parallel comment extraction of a video, if one runs. */
export function stopCommentExtraction(videoId: string): void {
  const child = activeCommentProcesses.get(videoId);
  if (!child) return;
  activeCommentProcesses.delete(videoId);
  killProcessTree(child);
}

/** Exported for tests only (downloadVideoFile is its one caller). */
export function extractCommentsParallel(videoId: string, targetVideoUrl: string, ytdlPath: string, env: any): Promise<void> {
  return new Promise<void>((resolve) => {
    console.log(`Starting parallel comment extraction for video ${videoId}...`);
    // Run yt-dlp to only fetch comments and dump to stdout
    const args = [
      '--skip-download',
      '--dump-json',
      '--get-comments',
      // yt-dlp has no --max-comments flag: the YouTube extractor takes the cap.
      '--extractor-args', `youtube:max_comments=${maxCommentsWithin(COMMENTS_TIMEOUT_MS, COMMENTS_MAX_COUNT)}`,
      '--no-playlist',
      targetVideoUrl
    ];

    // Tracked with the download: a cancel, pause, timeout or shutdown kills it.
    stopCommentExtraction(videoId);
    const child = spawnYtdlp(ytdlPath, args, env);
    activeCommentProcesses.set(videoId, child);
    let stdoutData = '';
    let stdoutBytes = 0;
    let done = false;
    const end = (message?: string) => {
      if (done) return false;
      done = true;
      clearTimeout(timer);
      if (activeCommentProcesses.get(videoId) === child) activeCommentProcesses.delete(videoId);
      if (message) console.warn(message);
      return true;
    };
    const timer = setTimeout(() => {
      killProcessTree(child);
      if (end(`Parallel comment extraction for video ${videoId} timed out after ${COMMENTS_TIMEOUT_MS / 60000} minutes.`)) resolve();
    }, COMMENTS_TIMEOUT_MS);

    child.stdout?.on('data', (data) => {
      if (done) return;
      stdoutBytes += Buffer.byteLength(data);
      if (stdoutBytes > COMMENTS_MAX_STDOUT_BYTES) {
        killProcessTree(child);
        stdoutData = '';
        if (end(`Parallel comment extraction for video ${videoId} stopped: output over ${COMMENTS_MAX_STDOUT_BYTES / (1024 * 1024)} MB.`)) resolve();
        return;
      }
      stdoutData += data.toString();
    });

    child.stderr?.on('data', () => {
      // yt-dlp warnings: ignored
    });

    child.on('error', (err) => {
      if (end(`Parallel comment extraction for video ${videoId} could not run: ${err?.message || err}`)) resolve();
    });

    child.on('close', (code) => {
      if (!end()) return;
      if (code !== 0) {
        console.warn(`Parallel comment extraction failed with code ${code} for video ${videoId}`);
        resolve();
        return;
      }

      let infoData: any;
      try {
        infoData = JSON.parse(stdoutData);
      } catch (err) {
        console.warn(`Failed to parse comments JSON for video ${videoId}:`, err);
        resolve();
        return;
      }

      try {
        if (infoData.comments && Array.isArray(infoData.comments)) {
          const db = getDb();

          // This extraction runs unawaited alongside the download and can
          // outlive the video row (deleted via clear-queue, manual removal,
          // or an archiving-preference change while comments were still
          // being fetched under YouTube rate limiting) - skip rather than
          // hit the video_id foreign key constraint.
          const videoStillExists = db.prepare('SELECT 1 FROM videos WHERE id = ?').get(videoId);
          if (!videoStillExists) {
            console.log(`Skipping comment insert for video ${videoId}: video no longer exists.`);
            resolve();
            return;
          }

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
                videoId,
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
          console.log(`Parallel comment extraction succeeded: inserted ${infoData.comments.length} comments for video ${videoId}`);
        }
      } catch (err) {
        console.warn(`Failed to insert comments for video ${videoId}:`, err);
      }
      resolve();
    });
  });
}
