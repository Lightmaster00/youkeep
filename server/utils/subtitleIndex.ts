// The full-text index of what is said in the archived videos.
import fs from 'fs';
import type Database from 'better-sqlite3';
import { getDb } from './db';
import { getDownloadsDir } from './downloadFolders';
import { isShuttingDown } from './processTree';
import { buildPassages, parseVtt } from './subtitleText';
import { listSubtitleFiles, resolveStoredPath } from './videoPaths';

/**
 * subtitles_fts holds no text, only which words are in which passage
 * (contentless: a third of the size, and the database is copied every night).
 * subtitle_passages gives each passage its video, language and time; deleting
 * one removes its words (trigger). The text shown with a result is read again
 * from the .vtt file. video_subtitle_scans lists the videos already read,
 * the ones without subtitles included.
 */

const STARTUP_DELAY_MS = 60 * 1000;
const RECHECK_MS = 60 * 60 * 1000;
/** Breathing room between two videos: the database is synchronous. */
const PAUSE_MS = 25;
/** Far above hours of captions; anything larger is not a subtitle file. */
const MAX_FILE_BYTES = 20 * 1024 * 1024;

interface IndexableVideo { id: string; title: string; channel_id: string; local_video_path: string | null }

/**
 * Reads a downloaded video's subtitles into the index, replacing what it had.
 * Returns false, and records nothing, when its files cannot be reached (an
 * unmounted share must not mark every video as having no subtitles).
 */
export function indexVideoSubtitles(db: Database.Database, videoId: string): boolean {
  const video = db.prepare('SELECT id, title, channel_id, local_video_path FROM videos WHERE id = ? AND local_video_path IS NOT NULL').get(videoId) as IndexableVideo | undefined;
  if (!video) return false;
  const location = resolveStoredPath(db, video, { downloadsDir: getDownloadsDir() });
  if (!location.videoFile || !fs.existsSync(location.videoFile)) return false;

  const languages = listSubtitleFiles(location).flatMap((file) => {
    const full = `${location.dir}/${file.fileName}`;
    if (fs.statSync(full).size > MAX_FILE_BYTES) return [];
    return [{ lang: file.code, passages: buildPassages(parseVtt(fs.readFileSync(full, 'utf8'))) }];
  });

  const addPassage = db.prepare('INSERT INTO subtitle_passages (video_id, lang, start_s, end_s) VALUES (?, ?, ?, ?)');
  const addWords = db.prepare('INSERT INTO subtitles_fts (rowid, text) VALUES (?, ?)');
  db.transaction(() => {
    db.prepare('DELETE FROM subtitle_passages WHERE video_id = ?').run(videoId);
    for (const { lang, passages } of languages) {
      for (const p of passages) addWords.run(addPassage.run(videoId, lang, p.start, p.end).lastInsertRowid, p.text);
    }
    db.prepare('INSERT OR REPLACE INTO video_subtitle_scans (video_id, scanned_at) VALUES (?, ?)').run(videoId, Date.now());
  })();
  return true;
}

let running = false;

/** Indexes every downloaded video not read yet, newest first, one at a time. */
export async function indexMissingSubtitles(pauseMs = PAUSE_MS): Promise<number> {
  if (running) return 0;
  running = true;
  let done = 0;
  try {
    let before = Number.MAX_SAFE_INTEGER;
    while (!isShuttingDown()) {
      const db = getDb();
      const next = db.prepare(`
        SELECT rowid AS position, id FROM videos
        WHERE rowid < ? AND download_status = 'completed' AND local_video_path IS NOT NULL
          AND id NOT IN (SELECT video_id FROM video_subtitle_scans)
        ORDER BY rowid DESC LIMIT 1
      `).get(before) as { position: number; id: string } | undefined;
      if (!next) break;
      before = next.position;
      try {
        if (indexVideoSubtitles(db, next.id)) done++;
      } catch (err) {
        console.error(`[subtitles] Could not index ${next.id}:`, (err as Error)?.message ?? err);
      }
      await new Promise((resolve) => setTimeout(resolve, pauseMs));
    }
    if (done > 0) console.log(`[subtitles] ${done} videos read for the subtitle search.`);
  } finally {
    running = false;
  }
  return done;
}

/** A video that was just downloaded. Never fails the download: the hourly pass tries again. */
export function indexNewVideoSubtitles(videoId: string): void {
  try {
    indexVideoSubtitles(getDb(), videoId);
  } catch (err) {
    console.error(`[subtitles] Could not index ${videoId}:`, (err as Error)?.message ?? err);
  }
}

/** Shortly after a start (an existing archive is read in the background), then every hour. Returns how to stop. */
export function startSubtitleIndexing(): () => void {
  const run = () => { indexMissingSubtitles().catch((err) => console.error('[subtitles] Indexing stopped:', err)); };
  const first = setTimeout(run, STARTUP_DELAY_MS);
  const hourly = setInterval(run, RECHECK_MS);
  first.unref?.();
  hourly.unref?.();
  return () => {
    clearTimeout(first);
    clearInterval(hourly);
  };
}
