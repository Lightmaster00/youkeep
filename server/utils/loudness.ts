// How loud each media file is, so that players can even out the volume.
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type Database from 'better-sqlite3';
import { Cron } from 'croner';
import { findVideoFile } from './archiveFiles';
import { getDb } from './db';
import { getAdminDefaults } from './displayPrefsStore';
import { isModuleEnabled, type ModuleId } from './modules';
import { getMusicDownloadsDir } from './musicDownloader';
import { getPodcastDownloadsDir } from './podcastDownloader';
import { decodeChildOutput, isShuttingDown, trackChild } from './processTree';
import { entityFolderName, isContained } from './videoPaths';
import { buildSpawnEnv } from './ytdlp';

/**
 * Files are never changed: ffmpeg measures them (EBU R128, in LUFS) and the
 * players lower what is louder than the target. Nothing is raised, which a
 * page cannot do without risking distortion and silence on a locked phone.
 *
 * A new download is measured at once, the rest of the library at night. A
 * NULL loudness is an answer too: no sound, or a file ffmpeg cannot read.
 */

export type LoudnessKind = 'video' | 'music' | 'podcast';

/** What streaming services and podcasts aim for. */
export const TARGET_LUFS = -16;
/** Quieter than this is silence. */
const SILENCE_LUFS = -60;
/** Longer files are sampled: five minutes of sound are enough to tell. */
const FULL_READ_MAX_S = 900;
const SAMPLES = 5;
const SAMPLE_S = 60;
const FFMPEG_TIMEOUT_MS = 5 * 60_000;
/** The nightly pass stops after this long and goes on the next night. */
const NIGHT_BUDGET_MS = 2 * 3600_000;

const KINDS: Record<LoudnessKind, { table: string; module: ModuleId }> = {
  video: { table: 'videos', module: 'video' },
  music: { table: 'music_tracks', module: 'music' },
  podcast: { table: 'podcast_episodes', module: 'podcasts' },
};

/** ffmpeg's loudness of (a part of) a file: 'refused' when it cannot read it, null when it gave no answer. */
export type Meter = (file: string, startS?: number, lengthS?: number) => Promise<number | 'refused' | null>;

export const runMeter: Meter = (file, startS, lengthS) => new Promise((resolve) => {
  try {
    const part = startS === undefined ? [] : ['-ss', String(startS), '-t', String(lengthS)];
    const child = trackChild(decodeChildOutput(spawn('ffmpeg', [
      '-nostdin', '-hide_banner', '-nostats', '-threads', '1', ...part, '-i', file,
      '-map', '0:a:0', '-vn', '-sn', '-dn', '-af', 'ebur128=framelog=quiet', '-f', 'null', '-',
    ], { env: buildSpawnEnv(), stdio: ['ignore', 'ignore', 'pipe'] })));
    // Playing and downloading go first.
    if (child.pid) { try { os.setPriority(child.pid, 15); } catch {} }
    let tail = '';
    const timer = setTimeout(() => { resolve(null); child.kill('SIGKILL'); }, FFMPEG_TIMEOUT_MS);
    child.stderr?.on('data', (data) => { tail = (tail + data).slice(-4000); });
    child.on('error', () => { clearTimeout(timer); resolve(null); });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      const integrated = [...tail.matchAll(/\bI:\s+(-?[\d.]+) LUFS/g)].pop();
      if (signal) resolve(null);
      else resolve(code === 0 && integrated ? parseFloat(integrated[1]!) : 'refused');
    });
  } catch {
    resolve(null);
  }
});

/** Injectable so tests need no real ffmpeg. */
export const loudnessDeps = { meter: runMeter };

/** The loudness of several parts taken together; the quiet ones (a pause, credits) do not count. */
export function combineLoudness(parts: number[]): number | null {
  const energy = (list: number[]) => 10 * Math.log10(list.reduce((sum, l) => sum + 10 ** (l / 10), 0) / list.length);
  const heard = parts.filter((l) => l > SILENCE_LUFS);
  if (heard.length === 0) return null;
  const gate = energy(heard) - 10;
  return energy(heard.filter((l) => l >= gate));
}

/** LUFS, null for silence or an unreadable file, undefined when it could not be told. */
export async function measureFile(file: string, durationS: number | null): Promise<number | null | undefined> {
  const starts = durationS && durationS > FULL_READ_MAX_S
    ? Array.from({ length: SAMPLES }, (_, i) => Math.round((durationS * (i + 0.5)) / SAMPLES - SAMPLE_S / 2))
    : [undefined];
  const parts: number[] = [];
  for (const start of starts) {
    const answer = await loudnessDeps.meter(file, start, start === undefined ? undefined : SAMPLE_S);
    if (answer === null) return undefined;
    if (answer !== 'refused') parts.push(answer);
  }
  return combineLoudness(parts);
}

/** The file a song or an episode is played from: {folder}/{id}.{ext}. */
function locateAudio(db: Database.Database, kind: 'music' | 'podcast', id: string): string | null {
  const row = (kind === 'music'
    ? db.prepare('SELECT t.local_file_path AS url, a.id AS owner, a.name FROM music_tracks t JOIN music_artists a ON a.id = t.artist_id WHERE t.id = ?')
    : db.prepare('SELECT e.local_file_path AS url, s.id AS owner, s.title AS name FROM podcast_episodes e JOIN podcast_shows s ON s.id = e.show_id WHERE e.id = ?')
  ).get(id) as { url: string | null; owner: string; name: string } | undefined;
  if (!row?.url) return null;
  const base = kind === 'music' ? getMusicDownloadsDir() : getPodcastDownloadsDir();
  const file = path.resolve(base, entityFolderName(row.name, row.owner), `${id}${path.extname(row.url)}`);
  return isContained(base, file) && fs.existsSync(file) ? file : null;
}

/** Measures one downloaded item; false when nothing could be told (folder away, no ffmpeg). */
export async function measureMedia(db: Database.Database, kind: LoudnessKind, id: string): Promise<boolean> {
  const table = KINDS[kind].table;
  const row = db.prepare(`SELECT duration FROM ${table} WHERE id = ? AND download_status = 'completed'`).get(id) as { duration: number | null } | undefined;
  if (!row) return false;
  const found = kind === 'video' ? findVideoFile(db, id) : null;
  const file = kind === 'video' ? (found?.exists ? found.file : null) : locateAudio(db, kind, id);
  if (!file) return false;
  const lufs = await measureFile(file, row.duration);
  // A share that went away reads like a broken file.
  if (lufs === undefined || (lufs === null && !fs.existsSync(file)) || !db.open) return false;
  db.prepare(`
    INSERT INTO media_loudness (kind, media_id, lufs, measured_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(kind, media_id) DO UPDATE SET lufs = excluded.lufs, measured_at = excluded.measured_at
  `).run(kind, id, lufs === null ? null : Math.round(lufs * 10) / 10, Date.now());
  return true;
}

/** How much a player lowers this item, in dB (0 or less; 0 when it was not measured). */
export function getLoudness(db: Database.Database, kind: LoudnessKind, id: string): { lufs: number | null; gainDb: number } {
  const row = db.prepare('SELECT lufs FROM media_loudness WHERE kind = ? AND media_id = ?').get(kind, id) as { lufs: number | null } | undefined;
  const lufs = row?.lufs ?? null;
  return { lufs, gainDb: lufs === null ? 0 : Math.min(0, Math.round((TARGET_LUFS - lufs) * 10) / 10) };
}

// ---------------------------------------------------------------------------
// When: one file at a time
// ---------------------------------------------------------------------------

/** Nobody to measure for when it is off by default and no one turned it on. */
export function isLoudnessWanted(db: Database.Database): boolean {
  if (getAdminDefaults(db).evenVolume !== false) return true;
  return db.prepare(`SELECT 1 FROM user_preferences WHERE data LIKE '%"evenVolume":true%' LIMIT 1`).get() !== undefined;
}

let queue: Promise<unknown> = Promise.resolve();

/** A file that was just downloaded. Never fails the download: the nightly pass tries again. */
export function measureNewMedia(kind: LoudnessKind, id: string): void {
  queue = queue.then(async () => {
    const db = getDb();
    if (!isShuttingDown() && db.open && isLoudnessWanted(db)) await measureMedia(db, kind, id);
  }).catch((err) => console.error(`[loudness] Could not measure ${id}:`, err?.message ?? err));
}

let running = false;

/** Measures what was not yet, newest first, for `budgetMs` at most. */
export async function measureMissing(budgetMs = NIGHT_BUDGET_MS): Promise<number> {
  const db = getDb();
  if (running || !isLoudnessWanted(db)) return 0;
  running = true;
  const until = Date.now() + budgetMs;
  let done = 0;
  try {
    for (const [kind, { table, module }] of Object.entries(KINDS) as [LoudnessKind, typeof KINDS[LoudnessKind]][]) {
      db.prepare(`DELETE FROM media_loudness WHERE kind = ? AND media_id NOT IN (SELECT id FROM ${table})`).run(kind);
      if (!isModuleEnabled(db, module)) continue;
      const next = db.prepare(`
        SELECT rowid AS position, id FROM ${table} WHERE rowid < ? AND download_status = 'completed'
          AND id NOT IN (SELECT media_id FROM media_loudness WHERE kind = '${kind}')
        ORDER BY rowid DESC LIMIT 1
      `);
      let position = Number.MAX_SAFE_INTEGER;
      while (Date.now() < until && !isShuttingDown() && db.open) {
        const item = next.get(position) as { position: number; id: string } | undefined;
        if (!item) break;
        position = item.position;
        if (await measureMedia(db, kind, item.id)) done++;
        // Lets the server answer, also when no file is found.
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    }
    if (done > 0) console.log(`[loudness] ${done} files measured.`);
  } finally {
    running = false;
  }
  return done;
}

/** Every night at 3:00, after the database backup. Returns how to stop. */
export function startLoudnessMeasuring(): () => void {
  const job = new Cron('0 3 * * *', { protect: true, catch: (err: unknown) => console.error('[loudness] Measuring stopped:', err) }, async () => { await measureMissing(); });
  return () => job.stop();
}
