import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import https from 'https';
import crypto from 'crypto';
import { Cron } from 'croner';
import { getDb } from './db';
import { getDataDir } from './dataDir';
import { parseChaptersFromInfoData, buildSponsorBlockMarkArgs, buildSponsorBlockRemoveArgs } from './chapters';
import { buildFormatArgs, resolveDownloadQuality } from './downloadQuality';
import { notifyNewVideoCompleted, notifyDownloadFailed, notifyYtdlpBroken } from './notifications';
import { parseMaxConcurrentDownloads, hasCapacityForMoreDownloads, hasEnoughDiskSpace, resetStaleDownloadsForTable, runSyncAllEntities, workerErrorBackoffMs } from './concurrency';
import { chosenByHandSql, maxAgeCutoff, readRetentionSettings } from './retentionLimits';
import { extractInfoFields, saveDownloadedVideo, sanitizeCategories, sanitizeTags, type VideoInfoFields } from './videoInfo';
import { enqueueBackgroundImport } from './backgroundImports';
import { isEffectivelyPaused, isModuleEnabled } from './modules';
import { channelBaseDirs, isContained, isValidMediaId, resolveVideoPaths, locateDownloadedFiles, removeVideoFiles, removeVideoLeftovers, storedFileCandidates, type VideoPaths } from './videoPaths';
import { startProgressWriter, finishProgressWriter, stopProgressWriter } from './progressWriter';
import { decodeChildOutput, isShuttingDown, killProcessTree, spawnInGroup, trackChild } from './processTree';
import { isWipeInProgress } from './libraryWipe';
import { runInBackground } from './background';
import { usableStoredSchedule } from './validation';
import { SYNC_TYPE_CONFIG } from './autoSync';

/** Longest folder name (UTF-8 bytes) we create; most file systems stop at 255. */
export const MAX_FOLDER_NAME_BYTES = 240;

/**
 * The folder name of a channel, artist or show. A name over
 * MAX_FOLDER_NAME_BYTES is cut on a character boundary and given a short
 * hash of the full name (` ~1a2b3c4d`), so it stays unique and stable; a
 * shorter name is exactly what it always was, so existing libraries keep
 * their folders. Download, serving, cleanup, delete, wipe and tidy all go
 * through this function.
 */
export function sanitizeFolderName(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|]/g, '_')
    .trim();
  if (Buffer.byteLength(cleaned, 'utf8') <= MAX_FOLDER_NAME_BYTES) return cleaned;
  const suffix = ` ~${crypto.createHash('sha256').update(cleaned, 'utf8').digest('hex').slice(0, 8)}`;
  const budget = MAX_FOLDER_NAME_BYTES - Buffer.byteLength(suffix, 'utf8');
  let out = '';
  let used = 0;
  for (const ch of cleaned) {
    const size = Buffer.byteLength(ch, 'utf8');
    if (used + size > budget) break;
    out += ch;
    used += size;
  }
  return `${out.trimEnd()}${suffix}`;
}

// Builds a process env with common Homebrew/local bin dirs prepended to PATH,
// so spawned binaries (yt-dlp, ffmpeg) are found regardless of the parent
// process's environment (e.g. when started from a GUI app or minimal shell).
export function buildSpawnEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  env.PATH = `/opt/homebrew/bin:/usr/local/bin:${env.PATH || ''}`;
  return env;
}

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

// Define global-backed state to survive development HMR module hot reloads
const _g = globalThis as any;
const G_CRON = Symbol.for('YouKeep.activeCronJob');
const G_PROCESSING = Symbol.for('YouKeep.isProcessing');
const G_SHOULD_RUN = Symbol.for('YouKeep.workerShouldRun');
const G_PROCESSES = Symbol.for('YouKeep.activeProcesses');
const G_ACTIVE_DOWNLOAD_COUNT = Symbol.for('YouKeep.activeDownloadCount');
const G_KEEP_FILES_ON_EXIT = Symbol.for('YouKeep.keepFilesOnExit');
const G_COMMENT_PROCESSES = Symbol.for('YouKeep.activeCommentProcesses');

if (!(G_CRON in _g)) _g[G_CRON] = null;
if (!(G_PROCESSING in _g)) _g[G_PROCESSING] = false;
if (!(G_SHOULD_RUN in _g)) _g[G_SHOULD_RUN] = false;
if (!(G_PROCESSES in _g)) _g[G_PROCESSES] = new Map<string, any>();
if (!(G_ACTIVE_DOWNLOAD_COUNT in _g)) _g[G_ACTIVE_DOWNLOAD_COUNT] = 0;
if (!(G_KEEP_FILES_ON_EXIT in _g)) _g[G_KEEP_FILES_ON_EXIT] = new Set<string>();
if (!(G_COMMENT_PROCESSES in _g)) _g[G_COMMENT_PROCESSES] = new Map<string, any>();

export function getActiveCronJob(): Cron | null { return _g[G_CRON]; }
function setActiveCronJob(val: Cron | null) { _g[G_CRON] = val; }

export const latestLogs: string[] = [];

export function addLog(msg: string) {
  const timestamp = new Date().toISOString().slice(11, 19);
  const logLine = `[${timestamp}] ${msg}`;
  latestLogs.push(logLine);
  console.log(logLine);
  if (latestLogs.length > 250) {
    latestLogs.shift();
  }
}

export interface QueueItem {
  id: string;
  url: string;
  status: 'pending' | 'downloading' | 'completed' | 'failed';
  progress: number;
}

function getIsProcessing(): boolean { return _g[G_PROCESSING]; }
function setIsProcessing(val: boolean) { _g[G_PROCESSING] = val; }

function getWorkerShouldRun(): boolean { return _g[G_SHOULD_RUN]; }
function setWorkerShouldRun(val: boolean) { _g[G_SHOULD_RUN] = val; }

export const activeProcesses: Map<string, any> = _g[G_PROCESSES];
/** The parallel comment extraction of each running video download. */
export const activeCommentProcesses: Map<string, any> = _g[G_COMMENT_PROCESSES];
// Videos whose yt-dlp process was killed by a pause (cancelDownload with
// keepProgressAndFiles): their partial files must survive the process exit.
const keepFilesOnExit: Set<string> = _g[G_KEEP_FILES_ON_EXIT];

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

export function getActiveDownloadCount(): number { return _g[G_ACTIVE_DOWNLOAD_COUNT]; }
function incrementActiveDownloadCount() { _g[G_ACTIVE_DOWNLOAD_COUNT]++; }
function decrementActiveDownloadCount() { _g[G_ACTIVE_DOWNLOAD_COUNT] = Math.max(0, _g[G_ACTIVE_DOWNLOAD_COUNT] - 1); }

let workerWakeResolver: (() => void) | null = null;

function sleepOrWakeable(ms: number) {
  return new Promise<void>(resolve => {
    let timeoutId: any = null;
    const cleanResolve = () => {
      if (timeoutId) clearTimeout(timeoutId);
      workerWakeResolver = null;
      resolve();
    };
    workerWakeResolver = cleanResolve;
    timeoutId = setTimeout(cleanResolve, ms);
  });
}

export function wakeWorker() {
  if (workerWakeResolver) {
    workerWakeResolver();
  }
}

// Maximum time (ms) a single download is allowed to run before being killed
const DOWNLOAD_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes
/** Live recordings last hours: the same limit would cut them every time. */
const LIVE_DOWNLOAD_TIMEOUT_MS = 3 * 60 * 60 * 1000;

// Where the managed yt-dlp binary lives. Created only when yt-dlp is needed
// (getYtdlPath), never as a side effect of importing this module.
function getBinDir(): string {
  return path.join(getDataDir(), 'bin');
}

/**
 * A custom save folder as typed by an admin: an absolute, normalised path
 * without `..` segments (returned trimmed, without a trailing separator), or
 * null when it is not one. Empty means "no custom folder" and is handled by
 * the caller.
 */
export function normalizeCustomSavePath(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes('\u0000') || !path.isAbsolute(trimmed)) return null;
  if (trimmed.split(/[\\/]+/).some((segment) => segment === '..' || segment === '.')) return null;
  const normalized = path.normalize(trimmed);
  const withoutTrailing = normalized.length > 1 ? normalized.replace(/[\\/]+$/, '') : normalized;
  return withoutTrailing;
}

/**
 * True when `dirPath` is an existing, writable folder. Nothing is ever
 * created: a configured downloads or save folder that is missing is an
 * unmounted share (even when its mount point exists, empty), and creating it
 * would fill the container's or the host's local disk instead. Only the
 * per-channel/artist/show folders below it are created, when downloading.
 */
export function isDirWritable(dirPath: string): boolean {
  try {
    if (!fs.statSync(dirPath).isDirectory()) return false;
    fs.accessSync(dirPath, fs.constants.W_OK);
    return true;
  } catch (err) {
    return false;
  }
}

// Resolves the base directory a channel's files actually live under: its
// custom_save_path if set AND currently writable, otherwise the default
// downloads dir. Used at both download time and delete time so a channel
// whose custom path has become unwritable (files silently redirected to the
// default dir) is deleted from the same place its files were written to.
export function resolveChannelBaseDir(customSavePath: string | null | undefined): string {
  return customSavePath && customSavePath.trim().length > 0 && isDirWritable(customSavePath)
    ? customSavePath
    : getDownloadsDir();
}

/**
 * The Docker volume mount points used when no folder is configured (only
 * when they exist: a mount that was not set up is not created). Tests point
 * them at temporary folders.
 */
export const builtinDownloadsDirs = {
  videos: '/downloads/videos',
  music: '/downloads/music',
  podcasts: '/downloads/podcasts',
};

export interface DownloadsDirState {
  /** The folder videos are written to and read from. */
  dir: string;
  /** Set when the configured folder is unavailable: downloads wait for it. */
  blockedReason: string | null;
}

/**
 * The video downloads folder. A folder configured in the settings is always
 * used, never silently replaced: when it is missing or not writable, the
 * state says why and the queue worker waits instead of filling a
 * container-local folder. Only when nothing is configured does it fall back
 * from the built-in /downloads/videos to the local data folder.
 */
export function getDownloadsDirState(): DownloadsDirState {
  let configured = '';
  try {
    const db = getDb();
    const setting = db.prepare("SELECT value FROM settings WHERE key = 'default_downloads_dir'").get() as { value: string } | undefined;
    configured = setting?.value.trim() ?? '';
  } catch (e) {}
  if (configured) {
    const customPath = path.resolve(configured);
    return isDirWritable(customPath)
      ? { dir: customPath, blockedReason: null }
      : { dir: customPath, blockedReason: `The configured downloads folder ${customPath} is missing or not writable.` };
  }

  const defaultPath = builtinDownloadsDirs.videos;
  if (isDirWritable(defaultPath)) {
    return { dir: defaultPath, blockedReason: null };
  }

  const localFallback = path.join(getDataDir(), 'downloads');
  try { fs.mkdirSync(localFallback, { recursive: true }); } catch (err) {}
  return { dir: localFallback, blockedReason: null };
}

export function getDownloadsDir(): string {
  return getDownloadsDirState().dir;
}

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

const YTDL_RELEASE_BASE = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download';
/** Checksums published next to every yt-dlp release asset. */
export const YTDL_SUMS_URL = `${YTDL_RELEASE_BASE}/SHA2-256SUMS`;

/** GET over https (at most 5 redirects) before `deadline` (ms epoch); calls `onBody` with a 200 response. */
function httpsGetWithin(url: string, deadline: number, onBody: (response: import('http').IncomingMessage, done: (err?: Error) => void) => void, redirectsLeft = 5): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      reject(new Error(`Timed out downloading yt-dlp after ${YTDL_UPDATE_TIMEOUT_MS / 1000} s`));
      return;
    }
    if (!url.startsWith('https://')) {
      reject(new Error('yt-dlp is only downloaded over https.'));
      return;
    }
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err); else resolve();
    };
    const req = https.get(url, { headers: { 'User-Agent': 'YouKeep-Archiver' } }, (response) => {
      const status = response.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status)) {
        response.resume();
        const location = response.headers.location;
        if (!location || redirectsLeft <= 0) {
          finish(new Error('Too many redirects while downloading yt-dlp'));
          return;
        }
        settled = true;
        clearTimeout(timer);
        httpsGetWithin(new URL(location, url).toString(), deadline, onBody, redirectsLeft - 1).then(resolve, reject);
      } else if (status === 200) {
        onBody(response, finish);
      } else {
        response.resume();
        finish(new Error(`Server responded with status code: ${status}`));
      }
    });
    const timer = setTimeout(() => {
      req.destroy(new Error(`Timed out downloading yt-dlp after ${YTDL_UPDATE_TIMEOUT_MS / 1000} s`));
    }, remaining);
    req.on('error', (err) => finish(err));
  });
}

/** How the yt-dlp release is fetched; tests replace both (no network). */
export const ytdlInstallDeps = {
  /** Writes the body of `url` to `dest`. */
  fetchFile(url: string, dest: string, deadline: number): Promise<void> {
    return httpsGetWithin(url, deadline, (response, done) => {
      const file = fs.createWriteStream(dest);
      file.on('error', (err) => { response.destroy(); done(err); });
      response.on('error', (err) => { file.destroy(); done(err); });
      file.on('finish', () => file.close(() => done()));
      response.pipe(file);
    });
  },
  /** The body of `url` as text (at most 1 MiB). */
  async fetchText(url: string, deadline: number): Promise<string> {
    let text = '';
    await httpsGetWithin(url, deadline, (response, done) => {
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => {
        text += chunk;
        if (text.length > 1024 * 1024) response.destroy(new Error('The checksum file is too large.'));
      });
      response.on('error', (err) => done(err));
      response.on('end', () => done());
    });
    return text;
  },
};

/** The SHA-256 the sums file lists for `fileName`, or null. */
function expectedSha256(sums: string, fileName: string): string | null {
  for (const line of sums.split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{64})\s+\*?(\S+)\s*$/.exec(line.trim());
    if (m && m[2] === fileName) return m[1]!.toLowerCase();
  }
  return null;
}

function sha256OfFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (d) => hash.update(d)).on('error', reject).on('end', () => resolve(hash.digest('hex')));
  });
}

// One install at a time: concurrent first callers share it.
let ytdlInstall: Promise<string> | null = null;

/**
 * Gets the path of the locally managed yt-dlp executable, downloading it if
 * it doesn't exist: the release asset is written to a temporary file, its
 * SHA-256 is checked against the release's SHA2-256SUMS, and only then is it
 * renamed into place (refused, and nothing installed, on a mismatch).
 */
export async function getYtdlPath(): Promise<string> {
  const isWin = process.platform === 'win32';
  const filename = isWin ? 'yt-dlp.exe' : 'yt-dlp';
  const ytdlPath = path.join(getBinDir(), filename);
  if (fs.existsSync(ytdlPath) && fs.statSync(ytdlPath).size > 0) {
    return ytdlPath;
  }
  if (!ytdlInstall) {
    ytdlInstall = installYtdl(ytdlPath, filename).finally(() => { ytdlInstall = null; });
  }
  return ytdlInstall;
}

async function installYtdl(ytdlPath: string, filename: string): Promise<string> {
  const binDir = path.dirname(ytdlPath);
  fs.mkdirSync(binDir, { recursive: true });
  // Remove an incomplete/0-byte file if there is one.
  if (fs.existsSync(ytdlPath)) fs.unlinkSync(ytdlPath);

  console.log(`yt-dlp not found or corrupted. Downloading to ${ytdlPath}...`);
  const deadline = Date.now() + YTDL_UPDATE_TIMEOUT_MS;
  const tmpPath = path.join(binDir, `.${filename}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  try {
    const [, sums] = await Promise.all([
      ytdlInstallDeps.fetchFile(`${YTDL_RELEASE_BASE}/${filename}`, tmpPath, deadline),
      ytdlInstallDeps.fetchText(YTDL_SUMS_URL, deadline),
    ]);
    const expected = expectedSha256(sums, filename);
    if (!expected) throw new Error(`The yt-dlp release checksums list no ${filename}: checksum cannot be verified, not installing it.`);
    const actual = await sha256OfFile(tmpPath);
    if (actual !== expected) throw new Error(`The downloaded yt-dlp does not match the release checksum (expected ${expected}, got ${actual}): not installing it.`);
    if (process.platform !== 'win32') fs.chmodSync(tmpPath, 0o755);
    fs.renameSync(tmpPath, ytdlPath); // atomic on the same file system
  } catch (err) {
    try { fs.rmSync(tmpPath, { force: true }); } catch {}
    console.error('yt-dlp download failed:', (err as Error)?.message ?? err);
    throw err;
  }

  console.log('yt-dlp downloaded and verified.');
  return ytdlPath;
}

/**
 * Updates the yt-dlp binary to the latest version.
 */
export async function updateYtdl(): Promise<string> {
  const ytdlPath = await getYtdlPath();
  addLog('Checking for yt-dlp updates...');
  
  // Make sure ffmpeg is in path
  const env = buildSpawnEnv();

  try {
    const res = await runProcessAsync(ytdlPath, ['-U'], env, undefined, YTDL_UPDATE_TIMEOUT_MS);
    const output = res.stdout || res.stderr || '';
    addLog(`yt-dlp update result: ${output.trim()}`);
    return output;
  } catch (err: any) {
    addLog(`yt-dlp update failed: ${err.message || err}`);
    notifyYtdlpBroken(`The update check failed: ${err.message || err}`);
    throw err;
  }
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

/** yt-dlp's message when `--dateafter` excludes a video. */
const DATE_FILTER_SKIP_RE = /upload date is not in range/i;

/** A download yt-dlp skipped because of the channel's date filter. */
export class DateFilterSkipError extends Error {
  /** True when the channel's retention age limit excluded the video, not its date filter. */
  constructor(message: string, readonly byRetention = false) { super(message); }
}

/**
 * A channel's "only after" date as stored (YYYYMMDD), from either YYYYMMDD
 * or YYYY-MM-DD; null for anything else (no filter).
 */
export function normalizeDateAfter(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  const match = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(trimmed);
  if (!match) return null;
  const [, y, m, d] = match;
  const month = Number(m);
  const day = Number(d);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${y}${m}${d}`;
}

/** The last_error of a download an admin cancelled (videos and music tracks). */
export const CANCELLED_BY_ADMIN_MESSAGE = 'Cancelled by an admin.';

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

/**
 * Downloads a video using the spawned yt-dlp process
 */
/**
 * Checks if ffmpeg is available in the current PATH.
 */
export function isFfmpegAvailable(): boolean {
  const env = buildSpawnEnv();
  try {
    const res = spawnSync('ffmpeg', ['-version'], { env, timeout: 10_000 });
    return res.status === 0;
  } catch (e) {
    return false;
  }
}

/** Limit for a yt-dlp/ffmpeg call that sets none (a whole-channel listing can be long, never endless). */
export const DEFAULT_PROCESS_TIMEOUT_MS = 30 * 60 * 1000;
/** `yt-dlp -U` and the managed binary download. */
export const YTDL_UPDATE_TIMEOUT_MS = 120_000;
/** One video's metadata/comments refresh, or one playlist listing. */
export const YTDL_METADATA_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Executes a process asynchronously and returns stdout, stderr, and exit status.
 * The child runs in its own process group (see processTree.ts): a timeout or an
 * output over `maxBuffer` kills it together with everything it started, and
 * shutdown can reach it. Every call has a time limit (DEFAULT_PROCESS_TIMEOUT_MS
 * when none is given).
 */
export function runProcessAsync(
  commandPath: string,
  args: string[],
  env: any,
  maxBuffer: number = 1024 * 1024 * 50,
  timeoutMs: number = DEFAULT_PROCESS_TIMEOUT_MS
): Promise<{ stdout: string; stderr: string; status: number | null }> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      fn();
    };
    try {
      const child = decodeChildOutput(trackChild(spawnInGroup(commandPath, args, { env })));
      let stdout = '';
      let stderr = '';

      const limit = timeoutMs && timeoutMs > 0 ? timeoutMs : DEFAULT_PROCESS_TIMEOUT_MS;
      timer = setTimeout(() => {
        killProcessTree(child);
        finish(() => reject(new Error(`Timed out after ${Math.round(limit / 1000)} s`)));
      }, limit);

      child.stdout?.on('data', (data) => {
        stdout += data.toString();
        if (stdout.length > maxBuffer) {
          killProcessTree(child);
          finish(() => reject(new Error('Stdout buffer limit exceeded')));
        }
      });

      child.stderr?.on('data', (data) => {
        stderr += data.toString();
        if (stderr.length > maxBuffer) {
          killProcessTree(child);
          finish(() => reject(new Error('Stderr buffer limit exceeded')));
        }
      });

      child.on('error', (err) => finish(() => reject(err)));
      child.on('close', (code) => finish(() => resolve({ stdout, stderr, status: code })));
    } catch (err) {
      finish(() => reject(err));
    }
  });
}

function parseSizeStringToBytes(sizeVal: string, sizeUnit: string): number | null {
  const val = parseFloat(sizeVal);
  if (isNaN(val)) return null;
  const unit = sizeUnit.toLowerCase();
  if (unit.includes('g')) return val * 1024 * 1024 * 1024;
  if (unit.includes('m')) return val * 1024 * 1024;
  if (unit.includes('k')) return val * 1024;
  return val;
}

function parseETAToSeconds(etaStr: string): number | null {
  const parts = etaStr.split(':').map(p => parseInt(p, 10));
  if (parts.some(isNaN)) return null;
  if (parts.length === 3) {
    return parts[0]! * 3600 + parts[1]! * 60 + parts[2]!;
  }
  if (parts.length === 2) {
    return parts[0]! * 60 + parts[1]!;
  }
  return null;
}

function parseSpeedStringToBytes(speedStr: string): number | null {
  const match = speedStr.match(/^\s*([0-9.]+)\s*([a-zA-Z/]+)/);
  if (!match) return null;
  const val = parseFloat(match[1]!);
  const unit = match[2]!.toLowerCase();
  if (unit.includes('g')) return val * 1024 * 1024 * 1024;
  if (unit.includes('m')) return val * 1024 * 1024;
  if (unit.includes('k')) return val * 1024;
  return val;
}

function formatBytesToSpeed(bytesPerSec: number): string {
  if (bytesPerSec >= 1024 * 1024 * 1024) {
    return (bytesPerSec / (1024 * 1024 * 1024)).toFixed(1) + ' GB/s';
  }
  if (bytesPerSec >= 1024 * 1024) {
    return (bytesPerSec / (1024 * 1024)).toFixed(1) + ' MB/s';
  }
  if (bytesPerSec >= 1024) {
    return (bytesPerSec / 1024).toFixed(0) + ' KB/s';
  }
  return bytesPerSec.toFixed(0) + ' B/s';
}

function formatSecondsToETA(seconds: number): string {
  if (seconds === Infinity || isNaN(seconds) || seconds < 0) return '--:--';
  if (seconds > 3600) {
    const hrs = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);
    return `${hrs}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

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
      '--extractor-args', `youtube:max_comments=${COMMENTS_MAX_COUNT}`,
      '--no-playlist',
      targetVideoUrl
    ];

    // Tracked with the download: a cancel, pause, timeout or shutdown kills it.
    stopCommentExtraction(videoId);
    const child = decodeChildOutput(trackChild(spawnInGroup(ytdlPath, args, { env })));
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

/** A YouTube channel id as reported by yt-dlp, or null when it is not a plain one. */
function validChannelId(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value) ? value : null;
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

/**
 * Ensures a channel row exists for the given id, creating it as a passive,
 * paused reference (never actively followed) if it doesn't. Used both by
 * single-video ingestion and playlist ingestion, whenever a video's real
 * uploader channel isn't already known to YouKeep.
 */
function ensureChannelExists(db: any, channelId: string, channelTitle: string): void {
  const channelCheck = db.prepare('SELECT 1 FROM channels WHERE id = ?').get(channelId);
  if (channelCheck) return;

  db.prepare(`
    INSERT INTO channels (id, title, description, avatar_url, banner_url, sync_status, created_at)
    VALUES (?, ?, ?, ?, ?, 'paused', ?)
    ON CONFLICT(id) DO NOTHING
  `).run(channelId, channelTitle, '', null, null, Date.now());

  // Asynchronously fetch full channel details (avatar, banner, description) in background
  // without inserting other videos. Retried a few times since this is a single fire-and-forget
  // request that can otherwise leave the channel with no avatar forever if it hits a transient
  // yt-dlp/network error.
  const retryDelaysMs = [1000, 5000, 15000];
  const fetchChannelDetails = (attempt: number) => {
    setTimeout(async () => {
      try {
        addLog(`Fetching details of new channel "${channelTitle}" (${channelId}), attempt ${attempt + 1}/${retryDelaysMs.length}...`);
        await ingestUrl(`https://www.youtube.com/channel/${channelId}`, { channelMetadataOnly: true });
      } catch (err: any) {
        const nextAttempt = attempt + 1;
        if (nextAttempt < retryDelaysMs.length) {
          addLog(`Failed to fetch details of channel "${channelTitle}" (${channelId}): ${err.message || err}. Retrying...`);
          fetchChannelDetails(nextAttempt);
        } else {
          addLog(`Giving up fetching details (avatar, banner) of channel "${channelTitle}" (${channelId}) after ${retryDelaysMs.length} attempts: ${err.message || err}`);
        }
      }
    }, retryDelaysMs[attempt]);
  };
  fetchChannelDetails(0);
}

// A single ordinary-playlist import processes entries synchronously in one
// request/response cycle (no batching) — cap it so a pathologically large
// playlist can't stall the request indefinitely.
const MAX_PLAYLIST_IMPORT_SIZE = 500;

/**
 * Metadata Ingestion
 * Fetches playlist/video/channel JSON from yt-dlp and writes it to DB.
 */
/** Hard limit for the quick "who is this channel" lookup (one-entry listing). */
export const CHANNEL_METADATA_TIMEOUT_MS = 20_000;

/**
 * The yt-dlp runner, queue worker starter and playlist sync used by channel
 * ingestion. Tests replace these so no real yt-dlp process or worker starts.
 */
export const videoImportDeps = {
  runYtdl: async (args: string[], timeoutMs?: number): Promise<{ stdout: string; stderr: string; status: number | null }> => {
    const ytdlPath = await getYtdlPath();
    return runProcessAsync(ytdlPath, args, buildSpawnEnv(), undefined, timeoutMs);
  },
  startWorker: (): void => { startQueueWorker(); },
  syncPlaylists: (channelId: string): Promise<void> => syncChannelPlaylists(channelId),
};

/**
 * Lists a channel's Live tab (`/streams`): the recordings of finished streams.
 * A channel that never streamed has no such tab and yt-dlp then fails, so a
 * failure is logged and never fails the rest. Returns how many were added.
 */
async function ingestLivesTab(baseUrl: string, options: Parameters<typeof ingestUrl>[1], label: string): Promise<number> {
  try {
    const res = await ingestUrl(`${baseUrl}/streams`, options);
    if (res.success) return res.count;
    addLog(`No live recording listed for channel ${label}: ${res.message}`);
  } catch (e: any) {
    addLog(`No live recording listed for channel ${label}: ${e?.message || e}`);
  }
  return 0;
}

/**
 * Marks the channel as importing and queues the listing of its Videos, Shorts
 * and Live tabs (as chosen in its options) in the background, at most
 * MAX_CONCURRENT_IMPORTS at once. Ends as 'done', or 'failed' with the error
 * when the main listing fails (a Shorts or Live failure is only logged).
 * Never throws. Returns false when the channel does not exist.
 */
export function startChannelImport(channelId: string): boolean {
  const db = getDb();
  const exists = db.prepare('SELECT 1 FROM channels WHERE id = ?').get(channelId);
  if (!exists) return false;

  db.prepare("UPDATE channels SET import_status = 'importing', import_error = NULL WHERE id = ?").run(channelId);
  enqueueBackgroundImport(`video:${channelId}`, async () => {
    const db = getDb();
    try {
      const prefs = db.prepare('SELECT download_videos, download_shorts, download_lives FROM channels WHERE id = ?').get(channelId) as { download_videos: number | null; download_shorts: number | null; download_lives: number | null } | undefined;
      // Unfollowed while queued: nothing to import.
      if (!prefs) return;
      const baseUrl = `https://www.youtube.com/channel/${channelId}`;
      let added = 0;
      if (prefs.download_videos !== 0) {
        const res = await ingestUrl(`${baseUrl}/videos`, {});
        if (!res.success) throw new Error(res.message);
        added += res.count;
      }
      if (prefs.download_shorts !== 0) {
        try {
          const res = await ingestUrl(`${baseUrl}/shorts`, {});
          if (res.success) added += res.count;
          else addLog(`Shorts ingestion failed for channel ${channelId}: ${res.message}`);
        } catch (e: any) {
          addLog(`Shorts ingestion failed for channel ${channelId}: ${e?.message || e}`);
        }
      }
      if (prefs.download_lives === 1) added += await ingestLivesTab(baseUrl, {}, channelId);
      db.prepare("UPDATE channels SET import_status = 'done', import_error = NULL WHERE id = ?").run(channelId);
      addLog(`Channel ${channelId} imported in the background: ${added} new video(s).`);
    } catch (err: any) {
      const message = err?.message || String(err);
      addLog(`Background import of channel ${channelId} failed: ${message}`);
      try {
        db.prepare("UPDATE channels SET import_status = 'failed', import_error = ? WHERE id = ?").run(message.slice(0, 1000), channelId);
      } catch (dbErr) {
        console.error(`[import] Could not record the failed import of channel ${channelId}:`, dbErr);
      }
    }
  });
  return true;
}

/** Queues again every channel import a restart interrupted. Returns how many were queued. */
export function resumeInterruptedChannelImports(): number {
  const db = getDb();
  const rows = db.prepare("SELECT id FROM channels WHERE import_status = 'importing'").all() as { id: string }[];
  let resumed = 0;
  for (const row of rows) {
    if (startChannelImport(row.id)) resumed++;
  }
  if (resumed > 0) addLog(`Resuming ${resumed} interrupted channel import(s).`);
  return resumed;
}

/** Search-result hints sent with a follow (music artists and video channels). */
export interface ChannelFollowHints {
  channelId?: string;
  name?: string;
  avatarUrl?: string | null;
}

/** Hints are used only when they carry a plausible channel id and a name. */
export function usableChannelHints(hints: ChannelFollowHints | undefined): { channelId: string; name: string; avatarUrl: string | null } | null {
  if (!hints) return null;
  const channelId = typeof hints.channelId === 'string' ? hints.channelId.trim() : '';
  const name = typeof hints.name === 'string' ? hints.name.trim() : '';
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(channelId) || !name) return null;
  const avatarUrl = typeof hints.avatarUrl === 'string' && /^https:\/\//i.test(hints.avatarUrl.trim()) ? hints.avatarUrl.trim() : null;
  return { channelId, name: name.slice(0, 300), avatarUrl };
}

/**
 * Creates or updates a followed channel's row from an ingest. custom_save_path is
 * only set when the row is created: following an existing channel again never
 * changes where its files are read from (only the channel options route does).
 */
export function upsertIngestedChannel(
  db: ReturnType<typeof getDb>,
  row: {
    id: string; title: string; description: string; avatarUrl: string | null; bannerUrl: string | null;
    syncStatus: string; visibility: string; downloadVideos: number; downloadShorts: number; downloadLives: number;
    dateAfter: string | null; customSavePath: string | null;
  },
  options: { sync_status?: string; visibility?: string; download_videos?: number; download_shorts?: number; download_lives?: number; date_after?: string | null },
): { savePathKept: boolean } {
  const existing = db.prepare('SELECT custom_save_path FROM channels WHERE id = ?').get(row.id) as { custom_save_path: string | null } | undefined;
  // A folder typed for a channel that is already followed is not applied: say so.
  const savePathKept = !!existing && !!row.customSavePath && row.customSavePath.trim() !== (existing.custom_save_path ?? '').trim();
  db.prepare(`
    INSERT INTO channels (
      id, title, description, avatar_url, banner_url,
      sync_status, visibility, download_videos, download_shorts,
      download_lives, date_after, custom_save_path, created_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      title = excluded.title,
      description = excluded.description,
      avatar_url = COALESCE(excluded.avatar_url, avatar_url),
      banner_url = COALESCE(excluded.banner_url, banner_url),
      sync_status = COALESCE(?, sync_status),
      visibility = COALESCE(?, visibility),
      download_videos = COALESCE(?, download_videos),
      download_shorts = COALESCE(?, download_shorts),
      download_lives = COALESCE(?, download_lives),
      date_after = COALESCE(?, date_after)
  `).run(
    row.id, row.title, row.description, row.avatarUrl, row.bannerUrl,
    row.syncStatus, row.visibility, row.downloadVideos, row.downloadShorts, row.downloadLives, row.dateAfter, row.customSavePath, Date.now(),
    options.sync_status !== undefined ? options.sync_status : null,
    options.visibility !== undefined ? options.visibility : null,
    options.download_videos !== undefined ? options.download_videos : null,
    options.download_shorts !== undefined ? options.download_shorts : null,
    options.download_lives !== undefined ? options.download_lives : null,
    options.date_after !== undefined ? normalizeDateAfter(options.date_after) : null,
  );
  return { savePathKept };
}

/**
 * Removes a video from `pruned_videos` so a manual add re-queues it (rule 5 of
 * the retention spec). The automatic channel listing never calls this: pruned
 * videos stay out until an admin asks for them by hand.
 */
function unpruneManuallyAddedVideo(db: ReturnType<typeof getDb>, videoId: string): void {
  db.prepare('DELETE FROM pruned_videos WHERE video_id = ?').run(videoId);
}

export async function ingestUrl(
  url: string,
  options: {
    channelMetadataOnly?: boolean;
    download_videos?: number;
    download_shorts?: number;
    download_lives?: number;
    date_after?: string | null;
    sync_status?: string;
    visibility?: string;
    custom_save_path?: string | null;
    /** Follow from the admin screen: answer at once and list the tabs in the background. */
    background?: boolean;
    /** Optional search-result hints (channel id, name, avatar): skip even the quick lookup. */
    hints?: ChannelFollowHints;
  } = {}
): Promise<{ success: boolean; message: string; count: number; savePathKept?: boolean; importing?: boolean; channelId?: string }> {
  const db = getDb();
  
  // If this is a base channel URL, split it into one call per tab to ensure we retrieve everything.
  const channelPattern = /youtube\.com\/(channel\/[a-zA-Z0-9_-]+|@[a-zA-Z0-9._-]+|c\/[a-zA-Z0-9_-]+|user\/[a-zA-Z0-9_-]+)\/?$/;
  if (channelPattern.test(url.trim()) && !options.channelMetadataOnly) {
    const baseUrl = url.trim().replace(/\/$/, '');

    if (options.background) {
      const { background, hints: rawHints, ...rest } = options;
      const hints = usableChannelHints(rawHints);
      let channelId: string;
      let channelTitle: string;
      let savePathKept = false;
      if (hints) {
        const existing = db.prepare('SELECT description FROM channels WHERE id = ?').get(hints.channelId) as { description: string | null } | undefined;
        ({ savePathKept } = upsertIngestedChannel(db, {
          id: hints.channelId, title: hints.name, description: existing?.description ?? '', avatarUrl: hints.avatarUrl, bannerUrl: null,
          syncStatus: rest.sync_status || 'paused', visibility: rest.visibility || 'public',
          downloadVideos: rest.download_videos !== undefined ? rest.download_videos : 1,
          downloadShorts: rest.download_shorts !== undefined ? rest.download_shorts : 0,
          downloadLives: rest.download_lives !== undefined ? rest.download_lives : 0,
          dateAfter: rest.date_after !== undefined ? normalizeDateAfter(rest.date_after) : null,
          customSavePath: rest.custom_save_path !== undefined ? rest.custom_save_path : null,
        }, rest));
        channelId = hints.channelId;
        channelTitle = hints.name;
      } else {
        const metadata = await ingestUrl(baseUrl, { ...rest, channelMetadataOnly: true });
        if (!metadata.success) return metadata;
        if (!metadata.channelId || metadata.channelId === 'unknown-channel') {
          return { success: false, message: 'Could not find the channel behind this address.', count: 0 };
        }
        channelId = metadata.channelId;
        channelTitle = (db.prepare('SELECT title FROM channels WHERE id = ?').get(channelId) as { title: string } | undefined)?.title || channelId;
        savePathKept = !!metadata.savePathKept;
      }
      startChannelImport(channelId);
      return {
        success: true,
        message: `Now following "${channelTitle}". Its videos are being imported in the background.`,
        count: 0,
        importing: true,
        channelId,
        ...(savePathKept ? { savePathKept: true } : {}),
      };
    }

    console.log(`Base channel URL detected: ${baseUrl}. Ingesting requested tabs...`);
    
    // First ingest metadata to register/update the channel
    const metadata = await ingestUrl(baseUrl, { ...options, channelMetadataOnly: true });

    let videosCount = 0;
    let shortsCount = 0;

    // Only ingest videos tab if download_videos is not 0
    if (options.download_videos !== 0) {
      const videosRes = await ingestUrl(`${baseUrl}/videos`, options);
      videosCount = videosRes.count;
    }
    
    // Only ingest shorts tab if download_shorts is not 0
    if (options.download_shorts !== 0) {
      try {
        const shortsRes = await ingestUrl(`${baseUrl}/shorts`, options);
        shortsCount = shortsRes.count;
      } catch (e: any) {
        const msg = e?.message || String(e);
        console.warn(`Could not ingest shorts for channel ${baseUrl}:`, e);
        addLog(`Shorts ingestion failed for channel ${baseUrl}: ${msg}`);
      }
    }
    
    // Live recordings only when asked for: here, else in the channel's saved options.
    const savedLives = metadata.channelId
      ? (db.prepare('SELECT download_lives FROM channels WHERE id = ?').get(metadata.channelId) as { download_lives: number | null } | undefined)?.download_lives
      : 0;
    const withLives = (options.download_lives ?? savedLives) === 1;
    const livesCount = withLives ? await ingestLivesTab(baseUrl, options, metadata.channelId ?? baseUrl) : 0;

    const synced = [
      ...(options.download_videos !== 0 ? ['Videos'] : []),
      ...(options.download_shorts !== 0 ? ['Shorts'] : []),
      ...(withLives ? ['Live recordings'] : []),
    ];
    const msg = synced.length > 0
      ? `Channel synchronized (${synced.join(', ')}).`
      : 'Channel registered (no content selected for sync).';

    return {
      success: true,
      message: msg,
      count: videosCount + shortsCount + livesCount,
      ...(metadata.savePathKept ? { savePathKept: true } : {}),
    };
  }

  console.log(`Ingesting URL: ${url}`);

  // Run with dump-json to inspect what we are dealing with.
  // We use --flat-playlist to get entries quickly.
  const args = ['--dump-single-json', '--flat-playlist'];
  if (options.channelMetadataOnly) {
    args.push('--playlist-end', '1');
  }
  // '--' ends option parsing: the URL can never be read as a yt-dlp option.
  args.push('--', url);
  
  let stdout = '';
  let stderr = '';
  let status: number | null = null;
  try {
    const child = await videoImportDeps.runYtdl(args, options.channelMetadataOnly ? CHANNEL_METADATA_TIMEOUT_MS : undefined);
    stdout = child.stdout;
    stderr = child.stderr;
    status = child.status;
  } catch (err: any) {
    return { success: false, message: `yt-dlp execution error: ${err.message || err}`, count: 0 };
  }

  if (status !== 0) {
    const error = stderr || 'Unknown error';
    return { success: false, message: `yt-dlp metadata fetch failed: ${error}`, count: 0 };
  }

  let data: any;
  try {
    data = JSON.parse(stdout);
  } catch (err) {
    return { success: false, message: 'Failed to parse JSON output from yt-dlp', count: 0 };
  }

  let videosAdded = 0;

  // Playlist detection — must run BEFORE Case A below, which would otherwise
  // wrongly treat a genuine playlist's yt-dlp response (also shaped as
  // {_type: 'playlist', entries: [...]}) as if it were a channel, attributing
  // every video in it to a fake "channel" keyed by the playlist's own id.
  // Each flat-playlist entry already carries its own real channel_id/channel
  // (the video's true uploader), independent of who created the playlist —
  // confirmed against real YouTube playlist responses — so no extra per-video
  // yt-dlp call is needed for correct attribution.
  const playlistPattern = /[?&]list=/;
  if (playlistPattern.test(url) && Array.isArray(data.entries) && !channelPattern.test(url.trim())) {
    const playlistTitle = data.title || 'Untitled Playlist';
    const totalEntries = data.entries.length;
    const entries = data.entries.slice(0, MAX_PLAYLIST_IMPORT_SIZE);

    const upsertPlaylistVideo = db.prepare(`
      INSERT INTO videos (id, title, description, channel_id, upload_date, duration, view_count, download_status, is_manually_queued, added_by_hand, is_short, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 1, 1, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        download_status = CASE WHEN download_status IN ('failed', 'pending') THEN 'pending' ELSE download_status END,
        is_manually_queued = CASE WHEN download_status != 'completed' THEN 1 ELSE is_manually_queued END,
        added_by_hand = 1,
        is_short = excluded.is_short
    `);
    const checkVideoStatus = db.prepare('SELECT download_status FROM videos WHERE id = ?');

    let videosQueued = 0;
    let skippedInvalid = 0;
    db.transaction(() => {
    for (const entry of entries) {
      if (!entry || !isValidMediaId(entry.id)) {
        skippedInvalid++;
        continue;
      }

      const entryChannelId = validChannelId(entry.channel_id) ?? validChannelId(entry.uploader_id) ?? 'unknown-channel';
      const entryChannelTitle = entry.channel || entry.uploader || 'Unknown Channel';
      ensureChannelExists(db, entryChannelId, entryChannelTitle);

      const entryUrl = entry.webpage_url || entry.url || '';
      const isShortFlag = (entryUrl.includes('/shorts/') || (typeof entry.duration === 'number' && entry.duration > 0 && entry.duration <= 60)) ? 1 : 0;
      // Flat-playlist entries carry `timestamp` (unix epoch seconds) rather than
      // the `upload_date` (YYYYMMDD string) field full single-video/channel dumps
      // have — convert when present so this stays comparable with every other
      // upload_date value already stored (e.g. the channel date_after filter
      // elsewhere in this file does a plain string comparison against this
      // format). In practice flat-playlist entries typically don't carry
      // `timestamp` either, so this commonly yields null — best-effort only.
      const uploadDate = entry.timestamp
        ? new Date(entry.timestamp * 1000).toISOString().slice(0, 10).replace(/-/g, '')
        : null;

      // A manual import re-queues a video a retention pass pruned (rule 5).
      unpruneManuallyAddedVideo(db, entry.id);

      const priorStatus = checkVideoStatus.get(entry.id) as { download_status: string } | undefined;

      upsertPlaylistVideo.run(
        entry.id,
        entry.title || `Video ${entry.id}`,
        entry.description || '',
        entryChannelId,
        uploadDate,
        entry.duration || null,
        entry.view_count || null,
        isShortFlag,
        Date.now()
      );

      if (!priorStatus || priorStatus.download_status !== 'completed') videosQueued++;
    }
    })();

    if (skippedInvalid > 0) addLog(`Playlist "${playlistTitle}": skipped ${skippedInvalid} entry(ies) without a valid video id.`);

    // Trigger queue processing unconditionally, same as single-video ingestion —
    // this is a deliberate, manual, one-time import, not a passive subscription.
    videoImportDeps.startWorker();

    const truncationNote = totalEntries > MAX_PLAYLIST_IMPORT_SIZE
      ? ` Playlist has ${totalEntries} entries — only the first ${MAX_PLAYLIST_IMPORT_SIZE} were processed.`
      : '';

    return {
      success: true,
      message: `Playlist "${playlistTitle}" imported. ${videosQueued} video(s) added to the download queue.${truncationNote}`,
      count: videosQueued
    };
  }

  // Case A: It's a playlist or channel (contains _type: "playlist" or entries array)
  if (data._type === 'playlist' || Array.isArray(data.entries)) {
    const channelId = validChannelId(data.channel_id) ?? validChannelId(data.id) ?? 'unknown-channel';
    const channelTitle = data.channel || data.title || 'Unknown Channel';
    const channelDesc = data.description || '';
    
    let avatarUrl = null;
    let bannerUrl = null;

    if (data.thumbnails && Array.isArray(data.thumbnails)) {
      const avatarObj = data.thumbnails.find((t: any) => t.id === 'avatar_uncropped' || (t.id && String(t.id).includes('avatar')));
      const bannerObj = data.thumbnails.find((t: any) => t.id === 'banner_uncropped' || (t.id && String(t.id).includes('banner')));
      
      if (avatarObj) {
        avatarUrl = avatarObj.url;
      }
      if (bannerObj) {
        bannerUrl = bannerObj.url;
      }

      if (!avatarUrl) {
        const squareThumb = data.thumbnails.find((t: any) => t.width && t.height && t.width === t.height);
        if (squareThumb) {
          avatarUrl = squareThumb.url;
        }
      }

      if (!avatarUrl && data.thumbnails.length > 0) {
        const nonBannerThumbs = data.thumbnails.filter((t: any) => !(t.id && String(t.id).includes('banner')) && !(t.width && t.width > 500 && t.height && t.height < 300));
        if (nonBannerThumbs.length > 0) {
          avatarUrl = nonBannerThumbs[nonBannerThumbs.length - 1].url;
        } else {
          avatarUrl = data.thumbnails[data.thumbnails.length - 1].url;
        }
      }
    }

    if (!avatarUrl) {
      avatarUrl = data.thumbnail || null;
    }

    // Check if channel already exists
    const existingChannel = db.prepare('SELECT download_videos, download_shorts, download_lives, date_after, custom_save_path FROM channels WHERE id = ?').get(channelId) as {
      download_videos: number;
      download_shorts: number;
      download_lives: number;
      date_after: string | null;
      custom_save_path: string | null;
    } | undefined;

    const initialSyncStatus = options.sync_status || 'paused';
    const initialVisibility = options.visibility || 'public';
    const dlVideos = options.download_videos !== undefined ? options.download_videos : 1;
    const dlShorts = options.download_shorts !== undefined ? options.download_shorts : 0;
    const dlLives = options.download_lives !== undefined ? options.download_lives : 0;
    const dateAfter = options.date_after !== undefined ? normalizeDateAfter(options.date_after) : null;
    const customSavePath = options.custom_save_path !== undefined ? options.custom_save_path : null;

    const { savePathKept } = upsertIngestedChannel(db, {
      id: channelId, title: channelTitle, description: channelDesc, avatarUrl, bannerUrl,
      syncStatus: initialSyncStatus, visibility: initialVisibility, downloadVideos: dlVideos, downloadShorts: dlShorts,
      downloadLives: dlLives, dateAfter, customSavePath,
    }, options);

    if (options.channelMetadataOnly) {
      return { 
        success: true, 
        message: `Channel metadata for "${channelTitle}" has been updated.`, 
        count: 0,
        channelId,
        ...(savePathKept ? { savePathKept: true } : {}),
      };
    }

    // Resolve channel preferences
    const channelPref = existingChannel || {
      download_videos: dlVideos,
      download_shorts: dlShorts,
      download_lives: dlLives,
      date_after: dateAfter
    };

    // Collect all nested leaf video entries recursively and tag their type
    const videoEntries: any[] = [];
    const seenIds = new Set<string>();
    function collectEntries(item: any, currentType: 'video' | 'short' | 'live' = 'video') {
      if (!item) return;
      let nextType = currentType;

      // Only a tab's own title names its type ("Channel - Live"): a video may
      // well be called "Concert - Live".
      const tabTitle = Array.isArray(item.entries) && typeof item.title === 'string' ? item.title.toLowerCase() : '';
      if (tabTitle.endsWith('- live') || item.webpage_url?.includes('/streams')) {
        nextType = 'live';
      } else if (tabTitle.endsWith('- shorts') || item.webpage_url?.includes('/shorts')) {
        nextType = 'short';
      } else if (tabTitle.endsWith('- videos') || item.webpage_url?.includes('/videos')) {
        nextType = 'video';
      }

      if (item._type === 'playlist' || Array.isArray(item.entries)) {
        for (const entry of item.entries) {
          collectEntries(entry, nextType);
        }
      } else if (item.id && (item._type === 'url' || item._type === 'url_transparent' || !item._type)) {
        if (!seenIds.has(item.id)) {
          seenIds.add(item.id);
          item.contentType = nextType;
          videoEntries.push(item);
        }
      }
    }
    collectEntries(data);

    // Insert new entries and update metadata for existing ones
    // A listing never erases what is known (flat entries have no description,
    // often no title, views or date), and an unchanged row is not written at all
    // (no FTS trigger churn on every re-sync). @listedTitle is the listed
    // title itself (null when the listing has none).
    const upsertVideo = db.prepare(`
      INSERT INTO videos (id, title, description, channel_id, upload_date, duration, view_count, download_status, is_short, was_live, created_at)
      VALUES (@id, @title, @description, @channelId, @uploadDate, @duration, @viewCount, 'pending', @isShort, @wasLive, @createdAt)
      ON CONFLICT(id) DO UPDATE SET
        title = COALESCE(@listedTitle, title),
        description = COALESCE(NULLIF(excluded.description, ''), description),
        view_count = COALESCE(excluded.view_count, view_count),
        duration = COALESCE(excluded.duration, duration),
        upload_date = COALESCE(excluded.upload_date, upload_date)
      WHERE COALESCE(@listedTitle, videos.title) IS NOT videos.title
        OR COALESCE(NULLIF(excluded.description, ''), videos.description) IS NOT videos.description
        OR COALESCE(excluded.view_count, videos.view_count) IS NOT videos.view_count
        OR COALESCE(excluded.duration, videos.duration) IS NOT videos.duration
        OR COALESCE(excluded.upload_date, videos.upload_date) IS NOT videos.upload_date
    `);

    const checkExists = db.prepare('SELECT 1 FROM videos WHERE id = ?');
    // A video a retention pass removed stays out of the archive until an admin
    // adds it by hand (rule 4): a listing never re-queues it.
    const isPrunedVideo = db.prepare('SELECT 1 FROM pruned_videos WHERE video_id = ?');

    // "Keep the last N": the tab lists the newest first, so whatever comes after
    // the Nth entry is never queued (it would be downloaded, then deleted), and
    // what an earlier listing queued beyond it leaves the queue. Each tab is
    // listed on its own, so videos, shorts and live recordings count apart here.
    const keepLast = readRetentionSettings(db, channelId)?.keepLast ?? null;
    const listedByType = new Map<string, number>();
    const isDroppable = db.prepare(`
      SELECT 1 FROM videos v
      WHERE v.id = ? AND v.download_status IN ('pending', 'failed') AND NOT ${chosenByHandSql('v')}
    `);
    const deleteVideoRow = db.prepare('DELETE FROM videos WHERE id = ?');

    let skippedInvalid = 0;
    let skippedPruned = 0;
    let skippedBeyondLimit = 0;
    // One transaction for the whole listing (thousands of rows): one commit, not one per row.
    db.transaction(() => {
    for (const entry of videoEntries) {
      if (entry.id === channelId) continue;
      if (!isValidMediaId(entry.id)) {
        skippedInvalid++;
        continue;
      }

      // Filter by content type
      if (entry.contentType === 'live' && channelPref.download_lives !== 1) continue;
      if (entry.contentType === 'short' && channelPref.download_shorts === 0) continue;
      if (entry.contentType === 'video' && channelPref.download_videos === 0) continue;

      // On air or announced (a stream, a premiere): nothing complete to download
      // yet. A later sync lists it again once it is over.
      if (entry.live_status === 'is_live' || entry.live_status === 'is_upcoming') continue;

      // Filter by upload date
      const uploadDate = entry.upload_date || null;
      if (channelPref.date_after && uploadDate && uploadDate < channelPref.date_after) {
        continue;
      }

      const position = (listedByType.get(entry.contentType) ?? 0) + 1;
      listedByType.set(entry.contentType, position);

      // Pruned by retention: skipped, never re-queued by a listing.
      if (isPrunedVideo.get(entry.id)) {
        skippedPruned++;
        continue;
      }

      if (keepLast !== null && position > keepLast) {
        if (isDroppable.get(entry.id)) {
          cleanupPartialFiles(entry.id, channelId); // needs the row to find them
          deleteVideoRow.run(entry.id);
        }
        if (!checkExists.get(entry.id)) {
          skippedBeyondLimit++;
          continue;
        }
      }

      const duration = entry.duration || null;
      const viewCount = entry.view_count || null;
      const isShortFlag = entry.contentType === 'short' ? 1 : 0;
      
      // Check if this is a genuinely new video before upserting
      const exists = checkExists.get(entry.id);
      
      upsertVideo.run({
        id: entry.id,
        title: entry.title || `Video ${entry.id}`,
        description: typeof entry.description === 'string' ? entry.description : null,
        channelId,
        uploadDate,
        duration,
        viewCount,
        isShort: isShortFlag,
        wasLive: entry.contentType === 'live' ? 1 : 0,
        createdAt: Date.now(),
        listedTitle: typeof entry.title === 'string' && entry.title ? entry.title : null,
      });

      if (!exists) {
        videosAdded++;
      }
    }
    })();

    if (skippedInvalid > 0) addLog(`Channel "${channelTitle}": skipped ${skippedInvalid} listing entry(ies) without a valid video id.`);
    if (skippedBeyondLimit > 0) addLog(`Channel "${channelTitle}": left out ${skippedBeyondLimit} video(s) older than the last ${keepLast} (retention).`);
    if (skippedPruned > 0) addLog(`Channel "${channelTitle}": kept ${skippedPruned} retention-pruned video(s) out of the queue.`);

    // Only trigger queue processing if the channel is already set to 'downloading'
    const channelState = db.prepare('SELECT sync_status FROM channels WHERE id = ?').get(channelId) as { sync_status: string } | undefined;
    if (channelState?.sync_status === 'downloading') {
      videoImportDeps.startWorker();
    }

    // A retention pass right after this channel's listing. It checks its own
    // limits and never runs during a library tidy. Dynamic import: retention
    // imports this module, so a static one would be a cycle.
    import('./retention')
      .then((m) => m.runRetentionPassForChannel(channelId))
      .catch((err) => console.error(`Retention pass failed for channel ${channelId}:`, err));

    // Automatically synchronize playlists for this channel in the background
    videoImportDeps.syncPlaylists(channelId).catch(err => {
      console.error(`Error during automatic playlists sync for channel ${channelId}:`, err);
    });

    const syncNote = channelState?.sync_status === 'downloading' 
      ? `${videosAdded} new videos added to the download queue.`
      : `${videosAdded} new videos cataloged. Enable channel synchronization to start downloading.`;

    return { 
      success: true, 
      message: `Channel/playlist "${channelTitle}" has been imported. ${syncNote}`, 
      count: videosAdded,
      ...(savePathKept ? { savePathKept: true } : {}),
    };
  } 
  
  // Case B: It's a single video
  const videoId = data.id;
  if (!isValidMediaId(videoId)) {
    addLog(`Ingest of ${url} skipped: yt-dlp returned no valid video id.`);
    return { success: false, message: 'yt-dlp returned no valid video id for this address.', count: 0 };
  }
  const channelId = validChannelId(data.channel_id) ?? 'unknown-channel';
  const channelTitle = data.channel || 'Unknown Channel';

  ensureChannelExists(db, channelId, channelTitle);

  // Insert or update video
  const isShortFlag = (
    url.includes('/shorts/') ||
    (data.webpage_url && data.webpage_url.includes('/shorts/')) ||
    (data.original_url && data.original_url.includes('/shorts/'))
  ) ? 1 : 0;

  const priorStatus = db.prepare('SELECT download_status FROM videos WHERE id = ?').get(videoId) as { download_status: string } | undefined;

  // A manual add re-queues a video a retention pass pruned (rule 5).
  unpruneManuallyAddedVideo(db, videoId);

  db.prepare(`
    INSERT INTO videos (id, title, description, channel_id, upload_date, duration, view_count, download_status, is_manually_queued, added_by_hand, is_short, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 1, 1, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      download_status = CASE WHEN download_status IN ('failed', 'pending') THEN 'pending' ELSE download_status END,
      is_manually_queued = CASE WHEN download_status != 'completed' THEN 1 ELSE is_manually_queued END,
      added_by_hand = 1,
      is_short = excluded.is_short
  `).run(
    videoId,
    data.title || `Video ${videoId}`,
    data.description || '',
    channelId,
    data.upload_date || null,
    data.duration || null,
    data.view_count || null,
    isShortFlag,
    Date.now()
  );

  // Trigger queue processing unconditionally since this is a manual ingest
  videoImportDeps.startWorker();

  if (!priorStatus) {
    return { success: true, message: `Video "${data.title}" has been added to the download queue.`, count: 1 };
  } else if (priorStatus.download_status === 'completed') {
    return { success: true, message: `Video "${data.title}" is already present in the archive.`, count: 0 };
  } else {
    return { success: true, message: `Video "${data.title}" has been re-added to the download queue.`, count: 1 };
  }
}

/**
 * Channels a sync-all re-checks: only the followed ones. A channel an admin
 * paused (or a passive reference channel, created paused) is left paused:
 * sync-all never resumes it.
 */
export function listChannelsToSync(db: any): { id: string; title: string }[] {
  return db.prepare("SELECT id, title FROM channels WHERE sync_status = 'downloading'").all() as { id: string; title: string }[];
}

/**
 * Re-checks every followed channel (see listChannelsToSync) with yt-dlp
 * metadata ingestion, then triggers the queue worker.
 */
export async function syncAllChannels(): Promise<void> {
  const db = getDb();

  await runSyncAllEntities<{ id: string; title: string }>({
    db,
    activeFlagSettingKey: 'sync_all_active',
    pausedSettingKey: 'downloader_paused',
    moduleId: 'video',
    syncType: 'video',
    fetchEntities: () => listChannelsToSync(db),
    processEntity: async (ch) => {
      // Paused by an admin since the list was read: leave it paused.
      const current = db.prepare('SELECT sync_status FROM channels WHERE id = ?').get(ch.id) as { sync_status: string | null } | undefined;
      if (current?.sync_status !== 'downloading') return;
      console.log(`Updating channel: ${ch.title} (${ch.id})`);
      const url = `https://www.youtube.com/channel/${ch.id}`;
      try {
        await ingestUrl(url);
      } catch (err) {
        console.error(`Error updating channel ${ch.title} (${ch.id}):`, err);
      }
    },
    onStart: (count) => console.log(`Starting metadata update for all ${count} channels...`),
    onPaused: () => console.log('Global sync-all task aborted: downloader is paused.'),
    onComplete: () => console.log('Update of all channels completed successfully.'),
    onFatalError: (err) => console.error('Fatal error during syncAllChannels:', err),
    afterLoop: refreshCompletedVideosMetadata,
    startWorker: startQueueWorker,
  });
}

/**
 * Refreshes metadata (views, likes, comments) for completed videos.
 * Targets videos downloaded in the last 7 days and recently watched videos 
 * to keep sync fast while ensuring fresh data for active content.
 */
export async function refreshCompletedVideosMetadata(): Promise<void> {
  const db = getDb();

  const sevenDaysAgo = Date.now() - (7 * 24 * 60 * 60 * 1000);

  // Get completed videos that were recently downloaded or recently watched
  const videosToRefresh = db.prepare(`
    SELECT DISTINCT v.id, v.title, v.is_short
    FROM videos v
    LEFT JOIN user_history h ON v.id = h.video_id
    WHERE v.download_status = 'completed'
      AND (
        v.created_at > ?
        OR h.watched_at > ?
      )
    ORDER BY v.is_short DESC
    LIMIT 100
  `).all(sevenDaysAgo, sevenDaysAgo) as { id: string; title: string; is_short: number }[];

  if (videosToRefresh.length === 0) {
    addLog('Metadata refresh: no recent videos to update.');
    return;
  }

  addLog(`Metadata refresh: updating ${videosToRefresh.length} recently active videos...`);

  let ytdlPath: string;
  try {
    ytdlPath = await getYtdlPath();
  } catch (err) {
    addLog('Metadata refresh: yt-dlp not available, skipping.');
    return;
  }

  const env = buildSpawnEnv();

  let updated = 0;
  let commentsUpdated = 0;

  for (const video of videosToRefresh) {
    if (isShuttingDown()) break;
    // Check if global download is paused, or the Video module is disabled
    if (isEffectivelyPaused(db, 'downloader_paused', 'video')) {
      addLog('Metadata refresh aborted: downloader is paused or the Video module is disabled.');
      break;
    }

    const targetUrl = video.is_short
      ? `https://www.youtube.com/shorts/${video.id}`
      : `https://www.youtube.com/watch?v=${video.id}`;

    try {
      const child = await runProcessAsync(ytdlPath, [
        '--skip-download',
        '--dump-json',
        '--get-comments',
        '--no-playlist',
        targetUrl
      ], env, undefined, YTDL_METADATA_TIMEOUT_MS);

      if (child.status !== 0) {
        console.warn(`Metadata refresh failed for ${video.id}: ${child.stderr}`);
        continue;
      }

      const infoData = JSON.parse(child.stdout);

      // Update video metadata
      db.prepare(`
        UPDATE videos SET
          title = COALESCE(?, title),
          description = COALESCE(?, description),
          view_count = COALESCE(?, view_count),
          like_count = COALESCE(?, like_count),
          duration = COALESCE(?, duration),
          upload_date = COALESCE(?, upload_date),
          categories = ?,
          tags = ?,
          metadata_enriched_at = ?
        WHERE id = ?
      `).run(
        infoData.title || null,
        infoData.description || null,
        infoData.view_count ?? null,
        infoData.like_count ?? null,
        infoData.duration ?? null,
        infoData.upload_date || null,
        JSON.stringify(sanitizeCategories(infoData.categories)),
        JSON.stringify(sanitizeTags(infoData.tags)),
        Date.now(),
        video.id
      );
      updated++;

      // Update comments
      if (infoData.comments && Array.isArray(infoData.comments) && infoData.comments.length > 0) {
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
              video.id,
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
        commentsUpdated += infoData.comments.length;
      }
    } catch (err: any) {
      console.warn(`Metadata refresh error for video ${video.id}:`, err.message || err);
    }
  }

  addLog(`Metadata refresh complete: ${updated} videos updated, ${commentsUpdated} comments refreshed.`);
}

/** Stops the video sync cron job (shutdown). */
export function stopScheduler(): void {
  getActiveCronJob()?.stop();
  setActiveCronJob(null);
}

/** Tells the persistent workers to stop and wakes them, so they exit now (shutdown). */
export function stopVideoWorkerNow(): void {
  setWorkerShouldRun(false);
  wakeWorker();
}

/**
 * Initializes the background scheduler from database settings.
 */
export function initScheduler(): void {
  const db = getDb();
  
  const enabledSetting = db.prepare("SELECT value FROM settings WHERE key = 'sync_cron_enabled'").get() as { value: string } | undefined;
  const scheduleSetting = db.prepare("SELECT value FROM settings WHERE key = 'sync_cron_schedule'").get() as { value: string } | undefined;
  
  const enabled = enabledSetting ? enabledSetting.value === '1' : false;
  const cronExpression = scheduleSetting?.value || SYNC_TYPE_CONFIG.video.defaultSchedule;

  if (getActiveCronJob()) {
    getActiveCronJob()!.stop();
    setActiveCronJob(null);
  }

  const usable = enabled ? usableStoredSchedule(db, 'sync_cron_enabled', cronExpression, 'video') : null;
  if (usable) {
    console.log(`Scheduling auto-sync cron job with expression: "${cronExpression}"`);
    try {
      const job = new Cron(usable, { protect: true, catch: (err: unknown) => console.error('Automated video sync failed:', err) }, async () => {
        if (!isModuleEnabled(db, 'video')) {
          console.log('Automated cron: Video module is disabled. Skipping.');
          return;
        }
        console.log('Automated cron trigger: starting channel synchronization...');
        const syncSetting = db.prepare("SELECT value FROM settings WHERE key = 'sync_all_active'").get() as { value: string } | undefined;
        if (syncSetting?.value === '1') {
          console.log('Automated cron: sync all is already active. Skipping.');
          return;
        }
        await syncAllChannels();
      });
      setActiveCronJob(job);
    } catch (err) {
      console.error(`Failed to register cron expression "${cronExpression}":`, err);
    }
  } else {
    console.log('Automated sync cron job is disabled.');
  }
}

/**
 * Synchronizes playlists for a specific channel.
 */
export async function syncChannelPlaylists(channelId: string): Promise<void> {
  const db = getDb();
  const ytdlPath = await getYtdlPath();
  const channel = db.prepare('SELECT title FROM channels WHERE id = ?').get(channelId) as { title: string } | undefined;
  if (!channel) {
    throw new Error(`Channel not found: ${channelId}`);
  }

  addLog(`Syncing playlists for channel: "${channel.title}" (${channelId})`);

  const env = buildSpawnEnv();

  // Flat playlist scan of the playlists tab
  const playlistsUrl = `https://www.youtube.com/channel/${channelId}/playlists`;
  const args = ['--dump-single-json', '--flat-playlist', '--', playlistsUrl];

  let stdout = '';
  let status: number | null = null;
  try {
    const child = await runProcessAsync(ytdlPath, args, env, undefined, YTDL_METADATA_TIMEOUT_MS);
    stdout = child.stdout;
    status = child.status;
  } catch (err: any) {
    addLog(`Failed to fetch playlists for ${channelId}: ${err.message || err}`);
    return;
  }

  if (status !== 0) {
    addLog(`No public playlist found or playlist access failed for ${channelId}`);
    return;
  }

  let data: any;
  try {
    data = JSON.parse(stdout);
  } catch (err) {
    addLog(`Failed to parse playlists JSON for ${channelId}`);
    return;
  }

  if (data._type === 'playlist' || Array.isArray(data.entries)) {
    const playlists = data.entries || [];
    addLog(`${playlists.length} playlists detected for channel ${channel.title}. Importing...`);

    const insertPlaylist = db.prepare(`
      INSERT INTO playlists (id, title, description, channel_id, thumbnail_url, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        thumbnail_url = COALESCE(excluded.thumbnail_url, thumbnail_url)
    `);

    const clearPlaylistVideos = db.prepare(`DELETE FROM playlist_videos WHERE playlist_id = ?`);
    const insertPlaylistVideo = db.prepare(`
      INSERT INTO playlist_videos (playlist_id, video_id, position)
      VALUES (?, ?, ?)
      ON CONFLICT DO NOTHING
    `);

    for (const pl of playlists) {
      if (!pl.id) continue;
      const plTitle = pl.title || `Playlist ${pl.id}`;
      const plThumb = pl.thumbnails && pl.thumbnails.length > 0 ? pl.thumbnails[pl.thumbnails.length - 1].url : null;

      // Fetch videos inside the playlist first
      const plUrl = `https://www.youtube.com/playlist?list=${pl.id}`;
      const plArgs = ['--dump-single-json', '--flat-playlist', '--', plUrl];
      
      try {
        const plChild = await runProcessAsync(ytdlPath, plArgs, env, undefined, YTDL_METADATA_TIMEOUT_MS);
        if (plChild.status === 0) {
          const plData = JSON.parse(plChild.stdout);
          const entries = plData.entries || [];

          // Collect completed videos to link
          const completedEntries = [];
          for (const entry of entries) {
            if (!isValidMediaId(entry?.id)) continue;
            const exists = db.prepare("SELECT 1 FROM videos WHERE id = ? AND download_status = 'completed'").get(entry.id);
            if (exists) {
              completedEntries.push(entry);
            }
          }

          if (completedEntries.length > 0) {
            // ONLY insert the playlist if there is at least one archived video!
            insertPlaylist.run(pl.id, plTitle, pl.description || '', channelId, plThumb, Date.now());

            // Clear existing playlist videos before inserting new list to refresh order/contents
            clearPlaylistVideos.run(pl.id);

            let pos = 1;
            for (const entry of completedEntries) {
              insertPlaylistVideo.run(pl.id, entry.id, pos++);
            }
            addLog(`Playlist "${plTitle}" synced: ${completedEntries.length} archived video(s) linked.`);
          } else {
            // Delete playlist if it exists from a previous run but is now empty
            db.prepare("DELETE FROM playlists WHERE id = ?").run(pl.id);
          }
        }
      } catch (err: any) {
        addLog(`Error while syncing playlist ${plTitle} (${pl.id}) : ${err.message || err}`);
      }
    }
  }
}
