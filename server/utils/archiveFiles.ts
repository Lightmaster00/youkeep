// Are the files of the downloaded videos still there, and readable?
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import type Database from 'better-sqlite3';
import { getDownloadsDir } from './downloadFolders';
import { decodeChildOutput, isShuttingDown } from './processTree';
import { buildSpawnEnv } from './ytdlp';
import { isContained, resolveStoredPath } from './videoPaths';

/**
 * Two passes. The first only looks whether each file exists: a folder where
 * nothing at all is found is an unmounted share or a wrong path, not a lost
 * archive, and is reported as unreachable without marking any video. The
 * second opens each file with ffprobe. Anything that is not a clear answer (no
 * ffprobe, a disk too slow to wake up) leaves the video as it was.
 */

export type FileState = 'ok' | 'missing' | 'damaged';

const PROBE_TIMEOUT_MS = 60_000;
/** Below this many videos, "all missing" may really be lost files. */
const UNREACHABLE_MIN_VIDEOS = 3;
/** How far from the end the last readable packet may be. */
const TAIL_S = 20;

interface VideoRow { id: string; title: string; channel_id: string; local_video_path: string; size_bytes: number | null }

/** ffprobe's answer: its output, 'refused' when it cannot read the file, null when it gave no answer. */
export type Probe = (args: string[]) => Promise<string | 'refused' | null>;

export const runProbe: Probe = (args) => new Promise((resolve) => {
  try {
    const child = decodeChildOutput(spawn('ffprobe', ['-v', 'error', ...args], { env: buildSpawnEnv() }));
    let out = '';
    const timer = setTimeout(() => {
      resolve(null);
      child.kill('SIGKILL');
    }, PROBE_TIMEOUT_MS);
    child.stdout?.on('data', (data) => { out += data.toString(); });
    child.stderr?.resume();
    child.on('error', () => { clearTimeout(timer); resolve(null); });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve(signal ? null : code === 0 ? out : 'refused');
    });
  } catch {
    resolve(null);
  }
});

/** Injectable so tests never need a real ffprobe. */
export const archiveFileDeps = { probe: runProbe };

/**
 * State of one existing file; null when it could not be told. A file whose
 * size is the one recorded after its download only has its header read. One
 * whose size changed is read near its end too: a cut file keeps a valid
 * header, while one re-encoded on purpose is complete.
 */
async function inspectFile(file: string, recordedSize: number | null): Promise<{ state: FileState; size: number } | null> {
  const { size } = await fs.promises.stat(file);
  if (size === 0) return { state: 'damaged', size };
  const header = await archiveFileDeps.probe(['-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', file]);
  if (header === null) return null;
  if (header === 'refused') {
    // The share may have gone away meanwhile: then the file does not open either.
    return fs.existsSync(file) ? { state: 'damaged', size } : null;
  }
  const duration = parseFloat(header);
  if (recordedSize !== null && size < recordedSize && duration > TAIL_S) {
    const tail = await archiveFileDeps.probe(['-read_intervals', `${Math.floor(duration - TAIL_S)}%`, '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', file]);
    if (tail === null) return null;
    // A cut .webm answers with what comes before the cut: its time tells.
    const last = tail === 'refused' ? -1 : tail.split(/\s+/).reduce((max, time) => Math.max(max, parseFloat(time) || 0), -1);
    if (last < duration - TAIL_S) return { state: 'damaged', size };
  }
  return { state: 'ok', size };
}

/**
 * Where a video's file is or should be, and the folder that answers for it. A
 * file that is not found is looked for in the default folder too, so when the
 * channel has its own save folder it is that one which may be unmounted.
 */
function locate(db: Database.Database, row: VideoRow): { base: string; file: string; exists: boolean } | null {
  const location = resolveStoredPath(db, row, { downloadsDir: getDownloadsDir() });
  const file = location.videoFile;
  if (!file || !isContained(location.baseDir, file)) return null;
  if (fs.existsSync(file)) return { base: location.baseDir, file, exists: true };
  const own = (db.prepare('SELECT custom_save_path FROM channels WHERE id = ?').get(row.channel_id) as { custom_save_path: string | null } | undefined)?.custom_save_path?.trim();
  return { base: own ? path.resolve(own) : location.baseDir, file, exists: false };
}

/** A folder that is missing, unreadable or empty: what an unmounted share leaves. */
function isUnreachable(dir: string): boolean {
  try {
    return fs.readdirSync(dir).length === 0;
  } catch {
    return true;
  }
}

/** The file of one video now: its path, and whether it is there. Null when its folder cannot be reached. */
export function findVideoFile(db: Database.Database, videoId: string): { file: string; exists: boolean } | null {
  const row = db.prepare('SELECT id, title, channel_id, local_video_path, size_bytes FROM videos WHERE id = ? AND local_video_path IS NOT NULL').get(videoId) as VideoRow | undefined;
  if (!row) return null;
  const found = locate(db, row);
  return found && (found.exists || !isUnreachable(found.base)) ? { file: found.file, exists: found.exists } : null;
}

export interface FileCheckResult { checked: number; missing: number; damaged: number; unreachable: string[]; newProblems: string[] }

export async function checkArchiveFiles(
  db: Database.Database,
  opts: { onProgress?: (done: number, total: number) => void; cancelled?: () => boolean } = {},
): Promise<FileCheckResult> {
  const stopped = () => isShuttingDown() || opts.cancelled?.() === true;
  const rows = db.prepare(`
    SELECT id, title, channel_id, local_video_path, size_bytes FROM videos
    WHERE download_status = 'completed' AND local_video_path IS NOT NULL AND local_video_path != ''
  `).all() as VideoRow[];
  const result: FileCheckResult = { checked: 0, missing: 0, damaged: 0, unreachable: [], newProblems: [] };
  const total = rows.length;

  const byBase = new Map<string, { row: VideoRow; file: string; exists: boolean }[]>();
  for (const [i, row] of rows.entries()) {
    if (stopped()) return result;
    const found = locate(db, row);
    if (found) {
      if (!byBase.has(found.base)) byBase.set(found.base, []);
      byBase.get(found.base)!.push({ row, file: found.file, exists: found.exists });
    }
    if (i % 50 === 0) {
      opts.onProgress?.(0, total);
      // Lets the server answer between two groups.
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  const previous = db.prepare('SELECT file_state FROM video_checks WHERE video_id = ?');
  // The video may have been deleted, or be downloading again, since the list was read.
  const save = db.prepare(`
    INSERT INTO video_checks (video_id, file_state, file_checked_at)
    SELECT id, ?, ? FROM videos WHERE id = ? AND download_status = 'completed'
    ON CONFLICT(video_id) DO UPDATE SET file_state = excluded.file_state, file_checked_at = excluded.file_checked_at
  `);
  const record = (row: VideoRow, state: FileState) => {
    const before = (previous.get(row.id) as { file_state: string | null } | undefined)?.file_state;
    if (save.run(state, Date.now(), row.id).changes === 0) return;
    result.checked++;
    if (state === 'ok') return;
    result[state]++;
    if (before !== state) result.newProblems.push(row.title);
  };

  let done = 0;
  for (const [base, items] of byBase) {
    const unreachable = isUnreachable(base) || (items.length >= UNREACHABLE_MIN_VIDEOS && items.every((item) => !item.exists));
    if (unreachable) {
      result.unreachable.push(base);
      done += items.length;
      opts.onProgress?.(done, total);
      continue;
    }
    for (const { row, file, exists } of items) {
      if (stopped()) return result;
      try {
        // Looked at again: the first pass may be long past.
        if (!exists && !fs.existsSync(file)) {
          record(row, 'missing');
        } else {
          const found = await inspectFile(file, row.size_bytes);
          if (found) record(row, found.state);
          if (found?.state === 'ok' && found.size !== row.size_bytes) db.prepare('UPDATE videos SET size_bytes = ? WHERE id = ?').run(found.size, row.id);
        }
      } catch {
        // Gone or unreadable in between: the next check tells.
      }
      opts.onProgress?.(++done, total);
    }
  }
  return result;
}
