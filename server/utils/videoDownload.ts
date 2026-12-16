// Downloads one video with yt-dlp.
import fs from 'fs';
import crypto from 'crypto';
import { getDb } from './db';
import { buildSponsorBlockMarkArgs, buildSponsorBlockRemoveArgs, parseChaptersFromInfoData } from './chapters';
import { resolveDownloadQuality, buildFormatArgs } from './downloadQuality';
import { readRetentionSettings, maxAgeCutoff } from './retentionLimits';
import { type VideoInfoFields, extractInfoFields, saveDownloadedVideo } from './videoInfo';
import { isValidMediaId, resolveVideoPaths, locateDownloadedFiles } from './videoPaths';
import { startProgressWriter, finishProgressWriter } from './progressWriter';
import { decodeChildOutput, trackChild, spawnInGroup, killProcessTree } from './processTree';
import { getYtdlPath, isFfmpegAvailable, buildSpawnEnv } from './ytdlp';
import { addLog } from './downloadLog';
import { resolveChannelBaseDir, sanitizeFolderName } from './downloadFolders';
import { normalizeDateAfter } from './dateAfter';
import { activeProcesses, keepFilesOnExit } from './downloadState';
import { extractCommentsParallel, stopCommentExtraction } from './videoCommentFetch';
import { cleanupPartialFiles, keepFinishedOutputAfterError } from './downloadCancel';
import { parseSizeStringToBytes, parseSpeedStringToBytes, formatBytesToSpeed, formatSecondsToETA } from './downloadProgress';

// Maximum time (ms) a single download is allowed to run before being killed
const DOWNLOAD_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes
/** Live recordings last hours: the same limit would cut them every time. */
const LIVE_DOWNLOAD_TIMEOUT_MS = 3 * 60 * 60 * 1000;

/** yt-dlp's message when `--dateafter` excludes a video. */
const DATE_FILTER_SKIP_RE = /upload date is not in range/i;

/** A download yt-dlp skipped because of the channel's date filter. */
export class DateFilterSkipError extends Error {
  /** True when the channel's retention age limit excluded the video, not its date filter. */
  constructor(message: string, readonly byRetention = false) { super(message); }
}

/** Exported for tests only (the queue worker is its one caller). */
export function downloadVideoFile(videoId: string, channelId: string): Promise<void> {
  return new Promise<void>(async (resolve, reject) => {
    try {
      if (!isValidMediaId(videoId)) throw new Error(`Invalid video id: ${JSON.stringify(String(videoId)).slice(0, 80)}`);
      const ytdlPath = await getYtdlPath();
    const db = getDb();
    const ffmpegAvailable = isFfmpegAvailable();

    const sponsorBlockSettingRows = db.prepare(
      `SELECT key, value FROM settings WHERE key LIKE 'sponsorblock_%'`
    ).all() as { key: string; value: string }[];
    const sponsorBlockSettings: Record<string, string> = {};
    for (const row of sponsorBlockSettingRows) {
      sponsorBlockSettings[row.key.replace('sponsorblock_', '')] = row.value;
    }
    const sponsorBlockMarkArgs = buildSponsorBlockMarkArgs(sponsorBlockSettings);
    const sponsorBlockRemoveArgs = buildSponsorBlockRemoveArgs(sponsorBlockSettings);

    const channel = db.prepare('SELECT * FROM channels WHERE id = ?').get(channelId) as { title: string; custom_save_path: string | null; date_after?: string | null } | undefined;
    // The channel's quality choice, else the global default, else 'best'.
    // Audio-only without ffmpeg falls back to the default (the option is
    // greyed out in the UI for the same reason).
    let quality = resolveDownloadQuality(db, channelId);
    if (quality === 'audio' && !ffmpegAvailable) {
      addLog(`Channel ${channelId}: audio-only needs ffmpeg; downloading at the best available quality instead.`);
      quality = 'best';
    }
    const basePath = resolveChannelBaseDir(channel?.custom_save_path);
    const videoRow = db.prepare('SELECT is_short, was_live, title, is_manually_queued, added_by_hand FROM videos WHERE id = ?').get(videoId) as { is_short: number; was_live: number | null; title: string; is_manually_queued: number | null; added_by_hand: number } | undefined;
    const { args: formatArgs, audioOnly } = buildFormatArgs(quality, ffmpegAvailable, videoRow?.is_short === 1);
    // One folder per video: <base>/<Channel>/<Title> [<id>]/<Title> [<id>].<ext>
    // An existing folder for this id is reused (resume after a title change).
    const paths = resolveVideoPaths({
      baseDir: basePath,
      channelFolder: sanitizeFolderName(channel?.title || channelId),
      title: videoRow?.title,
      id: videoId,
    });
    const outputTemplate = paths.outputTemplate;

    // Ensure directory exists
    if (!fs.existsSync(paths.dir)) {
      fs.mkdirSync(paths.dir, { recursive: true });
    }

    const isShort = videoRow?.is_short === 1;
    const targetVideoUrl = isShort 
      ? `https://www.youtube.com/shorts/${videoId}`
      : `https://www.youtube.com/watch?v=${videoId}`;

    const args = [
      '--ignore-errors',
      ...formatArgs,
      '-o', outputTemplate,
      '--write-thumbnail',
      '--concurrent-fragments', '16',
      '--http-chunk-size', '10M',
      '--write-subs',
      '--write-auto-subs',
      '--sub-format', 'vtt',
      '--sub-langs', 'fr,en,es',
      ...sponsorBlockMarkArgs,
    ];

    if (ffmpegAvailable && !audioOnly) {
      args.push('--convert-thumbnails', 'jpg');
      args.push('--merge-output-format', 'mp4');
    }
    if (ffmpegAvailable) {
      args.push(...sponsorBlockRemoveArgs);
    }

    // The channel's "only videos after" date: flat listings rarely carry an
    // upload date, so it is applied here, once yt-dlp knows it. A video an
    // admin queued by hand is always downloaded.
    // The same goes for the retention age limit: without it, old videos would be
    // downloaded only for the next retention pass to delete them.
    const dateFilter = normalizeDateAfter(channel?.date_after);
    const maxAgeDays = readRetentionSettings(db, channelId)?.maxAgeDays ?? null;
    const ageCutoff = maxAgeDays === null ? null : maxAgeCutoff(maxAgeDays);
    const byRetention = ageCutoff !== null && (!dateFilter || ageCutoff > dateFilter);
    const dateAfter = byRetention ? ageCutoff : dateFilter;
    const chosenByHand = videoRow?.is_manually_queued === 1 || videoRow?.added_by_hand === 1;
    if (dateAfter && !chosenByHand) args.push('--dateafter', dateAfter);

    args.push(
      '--no-playlist',
      '--write-info-json',
      targetVideoUrl
    );

    const env = buildSpawnEnv();

    addLog(`Starting download command (ffmpeg available: ${ffmpegAvailable}): ${ytdlPath} ${args.join(' ')}`);
    // Own process group: killing it also kills the ffmpeg yt-dlp started.
    const child = decodeChildOutput(trackChild(spawnInGroup(ytdlPath, args, { env })));
    activeProcesses.set(videoId, child);
    keepFilesOnExit.delete(videoId); // a fresh attempt: no pause pending for it
    // Progress is persisted at most once per second (see progressWriter.ts).
    const progressWriter = startProgressWriter(db, 'videos', videoId);
    const endProgress = () => finishProgressWriter('videos', videoId, progressWriter);

    // Start parallel comment extraction in parallel background thread
    const commentsPromise = extractCommentsParallel(videoId, targetVideoUrl, ytdlPath, env);

    const downloadStartTime = Date.now();
    let totalSpeedSumBytes = 0;
    let speedUpdateCount = 0;

    let settled = false;
    const settle = (fn: () => void) => {
      if (!settled) { settled = true; fn(); }
    };

    // Watchdog: kill and fail if download hangs for too long
    const timeoutMs = videoRow?.was_live === 1 ? LIVE_DOWNLOAD_TIMEOUT_MS : DOWNLOAD_TIMEOUT_MS;
    const watchdog = setTimeout(() => {
      if (!settled) {
        endProgress();
        addLog(`yt-dlp [${videoId}] timed out after ${timeoutMs / 60000} minutes. Cancelling.`);
        killProcessTree(child);
        stopCommentExtraction(videoId);
        activeProcesses.delete(videoId);
        cleanupPartialFiles(videoId, channelId);
        settle(() => reject(new Error(`Timeout: the download exceeded ${timeoutMs / 60000} minutes`)));
      }
    }, timeoutMs);

    child.on('error', (err) => {
      clearTimeout(watchdog);
      endProgress();
      addLog(`yt-dlp [${videoId}] process error : ${err.message || err}`);
      stopCommentExtraction(videoId);
      activeProcesses.delete(videoId);
      cleanupPartialFiles(videoId, channelId);
      settle(() => reject(err));
    });

    let skippedByDate = false;
    child.stdout!.on('data', (data) => {
      if (DATE_FILTER_SKIP_RE.test(data.toString())) skippedByDate = true;
      const lines = data.toString().split(/[\r\n]+/);
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i];
        if (!line) continue;

        // Match progress like: [download]  12.5% of  45.34MiB at  3.56MiB/s ETA 01:23
        const progressMatch = line.match(/\[download\]\s+([0-9.]+)%\s+of\s+~?\s*([0-9.]+)([a-zA-Z]+)\s+at\s+(\S+)\s+ETA\s+(\S+)/);
        if (progressMatch) {
          const progress = Math.round(parseFloat(progressMatch[1]));
          const rawSizeVal = progressMatch[2];
          const rawSizeUnit = progressMatch[3];
          const rawSpeedStr = progressMatch[4];
          const currentVideoSizeBytes = parseSizeStringToBytes(rawSizeVal, rawSizeUnit);

          const rawSpeedBytes = parseSpeedStringToBytes(rawSpeedStr);
          if (rawSpeedBytes !== null && rawSpeedBytes > 0) {
            totalSpeedSumBytes += rawSpeedBytes;
            speedUpdateCount++;
          }

          // Average of all speeds since the start
          const avgSpeedBytes = speedUpdateCount > 0 
             ? totalSpeedSumBytes / speedUpdateCount 
             : (rawSpeedBytes || 0);

          const displaySpeed = avgSpeedBytes > 0 
             ? formatBytesToSpeed(avgSpeedBytes) 
             : rawSpeedStr;

          let displayEta = '--:--';
          if (currentVideoSizeBytes !== null) {
            const progressPercent = parseFloat(progressMatch[1]);
            const remainingBytes = currentVideoSizeBytes * (1 - progressPercent / 100);
            if (avgSpeedBytes > 0) {
              const etaSeconds = remainingBytes / avgSpeedBytes;
              displayEta = formatSecondsToETA(etaSeconds);
            }
          }

          progressWriter.update({ progress, speed: displaySpeed, eta: displayEta });
          break;
        }

        // Match comment downloading like: [youtube] Downloading comment API JSON page 1 (0/~6542)
        const commentMatch = line.match(/\[youtube\]\s+(?:Downloading\s+comment\s+API\s+JSON\s+page\s+(\d+)|Downloading\s+(\~?\d+)\s+comments)/i);
        if (commentMatch) {
          let statusText = 'Fetching comments...';
          if (commentMatch[1]) {
            statusText = `Comments page ${commentMatch[1]}`;
          } else if (commentMatch[2]) {
            statusText = `Comments: ${commentMatch[2]}`;
          }
          progressWriter.update({ progress: null, speed: statusText, eta: 'Waiting...' });
          break;
        }
      }
    });

    let lastStderr = '';
    child.stderr!.on('data', (data) => {
      const msg = data.toString().trim();
      if (DATE_FILTER_SKIP_RE.test(msg)) skippedByDate = true;
      addLog(`yt-dlp [${videoId}] stderr : ${msg}`);
      if (msg) {
        lastStderr = msg;
      }
    });

    child.on('close', (code) => {
      clearTimeout(watchdog);
      endProgress();
      activeProcesses.delete(videoId);
      if (settled) return; // Already resolved/rejected by watchdog or error handler
      const keptAfterError = code !== 0 && keepFinishedOutputAfterError(videoId, channelId, code, paths);
      if (keptAfterError) {
        addLog(`yt-dlp [${videoId}] exited with code ${code} but the video file is complete: keeping it${lastStderr ? ` (last error: ${lastStderr})` : ''}.`);
      }
      if (code === 0 || keptAfterError) {
        // Locate what yt-dlp wrote in the video's own folder (mp4, webm, mkv, ...
        // and jpg, webp, png, ... thumbnails).
        const found = locateDownloadedFiles(paths);
        const videoFile = found.videoFile;
        const videoUrlPath = found.videoUrl;

        if ((!videoFile || !videoUrlPath) && skippedByDate) {
          settle(() => reject(new DateFilterSkipError(`Uploaded before the channel's ${byRetention ? 'retention limit' : 'date filter'} (${dateAfter}).`, byRetention)));
          return;
        }
        if (!videoFile || !videoUrlPath) {
          const errorMsg = lastStderr ? `yt-dlp finished but no video file was found : ${lastStderr}` : `yt-dlp finished but no video file was found`;
          settle(() => reject(new Error(errorMsg)));
          return;
        }

        const thumbnailUrlPath = found.thumbnailUrl;
        const infoJsonFile = found.infoJsonFile;
        
        let info: VideoInfoFields | null = null;

        if (fs.existsSync(infoJsonFile)) {
          try {
            const infoData = JSON.parse(fs.readFileSync(infoJsonFile, 'utf8'));
            info = extractInfoFields(infoData);

            // Ingest comments
            if (infoData.comments && Array.isArray(infoData.comments)) {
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
                    comment.author || 'Anonyme',
                    comment.author_thumbnail || null,
                    comment.text || '',
                    comment.time_text || null,
                    comment.like_count || 0,
                    comment.timestamp ? comment.timestamp * 1000 : Date.now()
                  );
                }
              });
              transaction(infoData.comments);
            }

            // Ingest chapters (native YouTube chapters + any SponsorBlock-marked segments)
            const parsedChapters = parseChaptersFromInfoData(infoData);
            db.prepare('DELETE FROM video_chapters WHERE video_id = ?').run(videoId);
            if (parsedChapters.length > 0) {
              const insertChapter = db.prepare(`
                INSERT INTO video_chapters (id, video_id, start_time, title, source)
                VALUES (?, ?, ?, ?, ?)
              `);
              const chapterTransaction = db.transaction((chaptersToInsert: typeof parsedChapters) => {
                for (const chapter of chaptersToInsert) {
                  insertChapter.run(crypto.randomUUID(), videoId, chapter.start_time, chapter.title, chapter.source);
                }
              });
              chapterTransaction(parsedChapters);
            }

            // Remove the info JSON to save disk space
            fs.unlinkSync(infoJsonFile);
          } catch (err) {
            console.error(`Failed to parse info JSON for video ${videoId}:`, err);
          }
        }
        
        const fileSize = videoUrlPath && fs.existsSync(videoFile) ? fs.statSync(videoFile).size : null;

        try {
          saveDownloadedVideo(db, videoId, { videoPath: videoUrlPath, thumbnailPath: thumbnailUrlPath, sizeBytes: fileSize, info });
          settle(() => resolve());
        } catch (dbErr: any) {
          // The video/thumbnail files downloaded successfully, but the DB write that
          // records them failed (e.g. a transient SQLITE_BUSY from a concurrent
          // progress-update write). Treat this identically to an ordinary yt-dlp
          // failure — same rejection, no file cleanup here (the download itself was fine) —
          // so the promise always settles instead of hanging forever, and the caller's
          // retry logic can pick it up.
          settle(() => reject(dbErr));
        }
      } else {
        // keepFinishedOutputAfterError already removed this attempt's partial files.
        const errorMsg = lastStderr ? `yt-dlp failed (code ${code}): ${lastStderr}` : `yt-dlp failed with code ${code}`;
        settle(() => reject(new Error(errorMsg)));
      }
    });
    } catch (err) {
      reject(err);
    }
  });
}
