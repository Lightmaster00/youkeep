import fs from 'fs';
import { measureNewMedia } from './loudness';
import path from 'path';
import crypto from 'crypto';
import { Cron } from 'croner';
import { getDb } from './db';
import { getDataDir } from './dataDir';
import { getYtdlPath, buildSpawnEnv, runProcessAsync, isFfmpegAvailable, spawnYtdlp } from './ytdlp';
import { addLog } from './downloadLog';
import { isDirWritable, builtinDownloadsDirs } from './downloadFolders';
import { usableChannelHints, CHANNEL_METADATA_TIMEOUT_MS, type ChannelFollowHints } from './channelIngest';
import { parseMusicMetadataFromInfoData } from './musicMetadata';
import { parseMaxConcurrentDownloads, hasCapacityForMoreDownloads, hasEnoughDiskSpace, resetStaleDownloadsForTable, runSyncAllEntities, workerErrorBackoffMs } from './concurrency';
import { isEffectivelyPaused, isModuleEnabled } from './modules';
import { entityFolderName, isContained, isValidMediaId, removeEntityFolder } from './videoPaths';
import { enqueueBackgroundImport } from './backgroundImports';
import { enqueueAlbumMatch } from './albumMatchRunner';
import { notifyNewVideoCompleted, notifyDownloadFailed } from './notifications';
import { startProgressWriter, finishProgressWriter, stopProgressWriter } from './progressWriter';
import { isShuttingDown, killProcessTree } from './processTree';
import { isWipeInProgress } from './libraryWipe';
import { runInBackground } from './background';
import { usableStoredSchedule } from './validation';
import { SYNC_TYPE_CONFIG } from './autoSync';

/** How far a filesystem may round a file's mtime down (FAT and SMB shares keep 2 s). */
const MTIME_GRANULARITY_MS = 2000;

// Define global-backed state to survive development HMR module hot reloads,
// same pattern as downloadState.ts's own worker state.
const _g = globalThis as any;
const G_MUSIC_PROCESSING = Symbol.for('YouKeep.isMusicProcessing');
const G_MUSIC_SHOULD_RUN = Symbol.for('YouKeep.musicWorkerShouldRun');
const G_MUSIC_ACTIVE_DOWNLOAD_COUNT = Symbol.for('YouKeep.activeMusicDownloadCount');
const G_MUSIC_PROCESSES = Symbol.for('YouKeep.activeMusicProcesses');
const G_MUSIC_DOWNLOAD_START_TIMES = Symbol.for('YouKeep.activeMusicDownloadStartTimes');
const G_MUSIC_CLIP_BACKFILLS_IN_FLIGHT = Symbol.for('YouKeep.musicClipBackfillsInFlight');
// Deliberately a SEPARATE symbol from downloadState.ts's G_CRON — the music and
// video cron jobs must be independently startable/stoppable, never sharing
// a handle (stopping one must never stop the other).
const G_MUSIC_CRON = Symbol.for('YouKeep.activeMusicCronJob');
const G_MUSIC_KEEP_FILES = Symbol.for('YouKeep.musicKeepFilesOnExit');

if (!(G_MUSIC_PROCESSING in _g)) _g[G_MUSIC_PROCESSING] = false;
if (!(G_MUSIC_SHOULD_RUN in _g)) _g[G_MUSIC_SHOULD_RUN] = false;
if (!(G_MUSIC_ACTIVE_DOWNLOAD_COUNT in _g)) _g[G_MUSIC_ACTIVE_DOWNLOAD_COUNT] = 0;
if (!(G_MUSIC_PROCESSES in _g)) _g[G_MUSIC_PROCESSES] = new Map<string, any>();
if (!(G_MUSIC_DOWNLOAD_START_TIMES in _g)) _g[G_MUSIC_DOWNLOAD_START_TIMES] = new Map<string, number>();
if (!(G_MUSIC_CLIP_BACKFILLS_IN_FLIGHT in _g)) _g[G_MUSIC_CLIP_BACKFILLS_IN_FLIGHT] = new Set<string>();
if (!(G_MUSIC_CRON in _g)) _g[G_MUSIC_CRON] = null;
if (!(G_MUSIC_KEEP_FILES in _g)) _g[G_MUSIC_KEEP_FILES] = new Set<string>();
// Tracks whose yt-dlp process a pause killed: their partial files survive the exit.
const musicKeepFilesOnExit: Set<string> = _g[G_MUSIC_KEEP_FILES];

export function getActiveMusicCronJob(): Cron | null { return _g[G_MUSIC_CRON]; }
function setActiveMusicCronJob(val: Cron | null) { _g[G_MUSIC_CRON] = val; }

function getIsMusicProcessing(): boolean { return _g[G_MUSIC_PROCESSING]; }
function setIsMusicProcessing(val: boolean) { _g[G_MUSIC_PROCESSING] = val; }
function getMusicWorkerShouldRun(): boolean { return _g[G_MUSIC_SHOULD_RUN]; }
function setMusicWorkerShouldRun(val: boolean) { _g[G_MUSIC_SHOULD_RUN] = val; }
export function getActiveMusicDownloadCount(): number { return _g[G_MUSIC_ACTIVE_DOWNLOAD_COUNT]; }
function incrementActiveMusicDownloadCount() { _g[G_MUSIC_ACTIVE_DOWNLOAD_COUNT]++; }
function decrementActiveMusicDownloadCount() { _g[G_MUSIC_ACTIVE_DOWNLOAD_COUNT] = Math.max(0, _g[G_MUSIC_ACTIVE_DOWNLOAD_COUNT] - 1); }

let musicWorkerWakeResolver: (() => void) | null = null;

function sleepOrWakeableMusic(ms: number) {
  return new Promise<void>(resolve => {
    let timeoutId: any = null;
    const cleanResolve = () => {
      if (timeoutId) clearTimeout(timeoutId);
      musicWorkerWakeResolver = null;
      resolve();
    };
    musicWorkerWakeResolver = cleanResolve;
    timeoutId = setTimeout(cleanResolve, ms);
  });
}

export function wakeMusicWorker() {
  if (musicWorkerWakeResolver) {
    musicWorkerWakeResolver();
  }
}

// Maximum time (ms) a single audio download is allowed to run before being killed.
// Duplicated from videoDownload.ts's DOWNLOAD_TIMEOUT_MS (not exported there) rather
// than exporting it — this is a constant, not logic, so the duplication is cheap
// and avoids coupling this file to an unrelated module's internals.
const MUSIC_DOWNLOAD_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes

export const activeMusicProcesses: Map<string, any> = _g[G_MUSIC_PROCESSES];
export const activeMusicDownloadStartTimes: Map<string, number> = _g[G_MUSIC_DOWNLOAD_START_TIMES];
export const musicClipBackfillsInFlight: Set<string> = _g[G_MUSIC_CLIP_BACKFILLS_IN_FLIGHT];

export function getMusicDownloadsDir(): string {
  const defaultPath = builtinDownloadsDirs.music;
  if (isDirWritable(defaultPath)) {
    return defaultPath;
  }

  const localFallback = path.join(getDataDir(), 'downloads-music');
  try { fs.mkdirSync(localFallback, { recursive: true }); } catch (err) {}
  return localFallback;
}

export function cleanupPartialMusicFiles(trackId: string, artistId: string, opts: { newerThan?: number } = {}): void {
  // An id that is not a plain YouTube id never names a file to remove.
  if (!isValidMediaId(trackId)) return;
  const db = getDb();
  const artist = db.prepare('SELECT name FROM music_artists WHERE id = ?').get(artistId) as { name: string } | undefined;
  const basePath = getMusicDownloadsDir();
  const artistDir = path.join(basePath, entityFolderName(artist?.name, artistId));

  // A name like '..', '.' or blank must never point at the base folder or above.
  if (!isContained(basePath, artistDir) || !fs.existsSync(artistDir)) return;

  const prefix = `${trackId}.`;
  let entries: string[];
  try {
    entries = fs.readdirSync(artistDir);
  } catch (e) {
    return;
  }

  for (const entry of entries) {
    if (!entry.startsWith(prefix)) continue;
    const fullPath = path.join(artistDir, entry);
    if (!isContained(artistDir, fullPath)) continue;
    if (opts.newerThan !== undefined) {
      // A file that predates this download attempt is a previously-completed
      // file (e.g. the audio a manual clip backfill is trying to supplement),
      // not a partial artifact of the attempt being aborted — leave it alone.
      try {
        // Filesystems round mtimes down (to the kernel tick, or 2 s on FAT/SMB shares): a file
        // written right after the attempt began can look older than it, so allow that margin.
        if (fs.statSync(fullPath).mtimeMs < opts.newerThan - MTIME_GRANULARITY_MS) continue;
      } catch (e) {
        continue;
      }
    }
    try { fs.unlinkSync(fullPath); } catch (e) {}
  }
}

export function deleteMusicArtist(artistId: string, opts: { baseDir?: string } = {}): { success: true } | { success: false; error: string } {
  const db = getDb();

  const artist = db.prepare('SELECT name FROM music_artists WHERE id = ?').get(artistId) as { name: string } | undefined;
  if (!artist) {
    return { success: false, error: 'Artist not found.' };
  }

  // 1. Find all tracks for this artist and kill any active downloads —
  // mirrors channels.delete.ts's identical loop for videos.
  // Only running downloads need killing; their partial files go with the
  // artist's own files below (one readdir, not one per track).
  const tracks = db.prepare('SELECT id, local_file_path, local_thumbnail_path FROM music_tracks WHERE artist_id = ?').all(artistId) as
    { id: string; local_file_path: string | null; local_thumbnail_path: string | null }[];
  for (const t of tracks) {
    const child = activeMusicProcesses.get(t.id);
    if (!child) continue;
    stopProgressWriter('music_tracks', t.id);
    killProcessTree(child);
    activeMusicProcesses.delete(t.id);
    activeMusicDownloadStartTimes.delete(t.id);
  }

  // 2. Delete the artist row (cascades to music_albums, music_tracks,
  // music_track_artists, music_play_history via ON DELETE CASCADE).
  const res = db.prepare('DELETE FROM music_artists WHERE id = ?').run(artistId);
  if (res.changes === 0) {
    return { success: false, error: 'Artist not found.' };
  }

  // 3. Delete the artist's media folder. Music has no custom_save_path
  // equivalent (unlike channels), so this is always relative to
  // getMusicDownloadsDir(). Never the base folder or above (a name like '..'),
  // and only this artist's own files when another artist shares the folder.
  const others = db.prepare('SELECT id, name FROM music_artists').all() as { id: string; name: string }[];
  removeEntityFolder({
    baseDir: opts.baseDir ?? getMusicDownloadsDir(),
    folder: entityFolderName(artist.name, artistId),
    ownIds: tracks.map((t) => t.id),
    otherFolders: others.map((o) => entityFolderName(o.name, o.id)),
    label: `Artist "${artist.name}"`,
    storedFiles: tracks.flatMap((t) => [t.local_file_path, t.local_thumbnail_path]),
  });

  return { success: true };
}

const CHANNEL_URL_PATTERN = /youtube\.com\/(channel\/[a-zA-Z0-9_-]+|@[a-zA-Z0-9._-]+|c\/[a-zA-Z0-9_-]+|user\/[a-zA-Z0-9_-]+)\/?$/;

/**
 * The yt-dlp runner and the queue worker starter used by follow/import.
 * Tests replace these so no real yt-dlp process or download worker ever starts.
 */
export const musicImportDeps = {
  /** Runs yt-dlp with `args` and returns its parsed JSON output; throws a readable error otherwise. */
  runYtdlJson: async (args: string[], timeoutMs?: number): Promise<any> => {
    const ytdlPath = await getYtdlPath();
    const env = buildSpawnEnv();
    let child: { stdout: string; stderr: string; status: number | null };
    try {
      child = await runProcessAsync(ytdlPath, args, env, undefined, timeoutMs);
    } catch (err: any) {
      throw new Error(`yt-dlp execution error: ${err.message || err}`);
    }
    if (child.status !== 0) {
      throw new Error(`yt-dlp metadata fetch failed: ${child.stderr || 'Unknown error'}`);
    }
    try {
      return JSON.parse(child.stdout);
    } catch (err) {
      throw new Error('Failed to parse JSON output from yt-dlp');
    }
  },
  startWorker: (): void => { startMusicQueueWorker(); },
};

/** The URL whose flat listing holds every upload of a followed artist. */
export function artistListingUrl(channelId: string): string {
  return `https://www.youtube.com/channel/${channelId}/videos`;
}

interface ArtistListingMeta {
  channelId: string;
  name: string;
  description: string;
  avatarUrl: string | null;
  bannerUrl: string | null;
}

function parseArtistListingMeta(data: any): ArtistListingMeta {
  let avatarUrl: string | null = null;
  let bannerUrl: string | null = null;
  if (data.thumbnails && Array.isArray(data.thumbnails)) {
    const avatarObj = data.thumbnails.find((t: any) => t.id === 'avatar_uncropped' || (t.id && String(t.id).includes('avatar')));
    const bannerObj = data.thumbnails.find((t: any) => t.id === 'banner_uncropped' || (t.id && String(t.id).includes('banner')));
    if (avatarObj) avatarUrl = avatarObj.url;
    if (bannerObj) bannerUrl = bannerObj.url;
    if (!avatarUrl && data.thumbnails.length > 0) {
      avatarUrl = data.thumbnails[data.thumbnails.length - 1].url;
    }
  }
  return {
    channelId: data.channel_id || data.uploader_id || 'unknown-channel',
    name: data.channel || data.uploader || data.title || 'Unknown Artist',
    description: data.description || '',
    avatarUrl,
    bannerUrl,
  };
}

function collectTrackEntries(data: any): any[] {
  const entries: any[] = [];
  const seen = new Set<string>();
  function collect(item: any) {
    if (!item) return;
    if (item._type === 'playlist' || Array.isArray(item.entries)) {
      for (const entry of item.entries || []) collect(entry);
    } else if (item.id && (item._type === 'url' || item._type === 'url_transparent' || !item._type)) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        entries.push(item);
      }
    }
  }
  collect(data);
  return entries;
}

/** Upserts every listed track for an artist in one transaction; returns how many are new. */
function upsertArtistTracks(db: ReturnType<typeof getDb>, artistId: string, channelId: string, entries: any[]): number {
  // A listing never erases what is known, and an unchanged row is not written
  // (no FTS trigger churn on every re-sync). @listedTitle is the listed title (or null).
  const upsertTrack = db.prepare(`
    INSERT INTO music_tracks (id, artist_id, title, duration, view_count, upload_date, download_status, created_at)
    VALUES (@id, @artistId, @title, @duration, @viewCount, @uploadDate, 'pending', @createdAt)
    ON CONFLICT(id) DO UPDATE SET
      title = COALESCE(@listedTitle, title),
      view_count = COALESCE(excluded.view_count, view_count),
      duration = COALESCE(excluded.duration, duration),
      upload_date = COALESCE(excluded.upload_date, upload_date)
    WHERE COALESCE(@listedTitle, music_tracks.title) IS NOT music_tracks.title
      OR COALESCE(excluded.view_count, music_tracks.view_count) IS NOT music_tracks.view_count
      OR COALESCE(excluded.duration, music_tracks.duration) IS NOT music_tracks.duration
      OR COALESCE(excluded.upload_date, music_tracks.upload_date) IS NOT music_tracks.upload_date
  `);
  const checkExists = db.prepare('SELECT 1 FROM music_tracks WHERE id = ?');
  let tracksAdded = 0;
  let skippedInvalid = 0;
  db.transaction(() => {
    for (const entry of entries) {
      if (entry.id === channelId) continue;
      if (!isValidMediaId(entry.id)) {
        skippedInvalid++;
        continue;
      }
      const exists = checkExists.get(entry.id);
      upsertTrack.run({
        id: entry.id, artistId, title: entry.title || `Track ${entry.id}`, duration: entry.duration || null, viewCount: entry.view_count || null,
        uploadDate: entry.upload_date || null, createdAt: Date.now(), listedTitle: typeof entry.title === 'string' && entry.title ? entry.title : null,
      });
      if (!exists) tracksAdded++;
    }
  })();
  if (skippedInvalid > 0) addLog(`Artist listing: skipped ${skippedInvalid} entry(ies) without a valid track id.`);
  return tracksAdded;
}

/**
 * Creates the artist row for `channelId`, or updates the existing one. Same
 * sync_status / visibility semantics as always: a new artist gets the given
 * values (defaults: paused, public); an existing one keeps its own unless a
 * value is given.
 */
function upsertArtistRow(
  db: ReturnType<typeof getDb>,
  meta: { channelId: string; name: string; description?: string | null; avatarUrl: string | null; bannerUrl?: string | null },
  options: { sync_status?: string; visibility?: string },
  importStatus?: 'importing',
): string {
  const existingArtist = db.prepare('SELECT id FROM music_artists WHERE channel_id = ?').get(meta.channelId) as { id: string } | undefined;
  const artistId = existingArtist?.id || crypto.randomUUID();
  if (existingArtist) {
    db.prepare(`
      UPDATE music_artists
      SET name = ?, description = COALESCE(NULLIF(?, ''), description), avatar_url = COALESCE(?, avatar_url), banner_url = COALESCE(?, banner_url),
          sync_status = COALESCE(?, sync_status), visibility = COALESCE(?, visibility)
      WHERE id = ?
    `).run(meta.name, meta.description ?? null, meta.avatarUrl, meta.bannerUrl ?? null, options.sync_status ?? null, options.visibility ?? null, artistId);
  } else {
    db.prepare(`
      INSERT INTO music_artists (id, channel_id, name, description, avatar_url, banner_url, sync_status, visibility, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(artistId, meta.channelId, meta.name, meta.description ?? '', meta.avatarUrl, meta.bannerUrl ?? null, options.sync_status || 'paused', options.visibility || 'public', Date.now());
  }
  if (importStatus) {
    db.prepare('UPDATE music_artists SET import_status = ?, import_error = NULL WHERE id = ?').run(importStatus, artistId);
  }
  return artistId;
}

function startWorkerIfDownloading(db: ReturnType<typeof getDb>, artistId: string) {
  const artistState = db.prepare('SELECT sync_status FROM music_artists WHERE id = ?').get(artistId) as { sync_status: string } | undefined;
  if (artistState?.sync_status === 'downloading') {
    musicImportDeps.startWorker();
  }
}

/**
 * Lists every upload of an artist's channel (the slow, whole-channel yt-dlp
 * listing) and upserts the tracks. Also refreshes the artist's name,
 * description and pictures from the listing. Throws on failure. Does not
 * touch import_status and does not start the download worker.
 */
export async function importArtistTracks(artistId: string, fetchUrl: string): Promise<{ count: number; name: string }> {
  const data = await musicImportDeps.runYtdlJson(['--dump-single-json', '--flat-playlist', '--', fetchUrl]);
  const db = getDb();
  const artist = db.prepare('SELECT channel_id, name FROM music_artists WHERE id = ?').get(artistId) as { channel_id: string | null; name: string } | undefined;
  // Unfollowed while the listing ran: nothing to import into.
  if (!artist) return { count: 0, name: '' };

  const meta = parseArtistListingMeta(data);
  const name = data.channel || data.uploader || data.title || artist.name;
  db.prepare(`
    UPDATE music_artists
    SET name = ?, description = COALESCE(NULLIF(?, ''), description), avatar_url = COALESCE(?, avatar_url), banner_url = COALESCE(?, banner_url)
    WHERE id = ?
  `).run(name, meta.description, meta.avatarUrl, meta.bannerUrl, artistId);

  const count = upsertArtistTracks(db, artistId, artist.channel_id || meta.channelId, collectTrackEntries(data));
  return { count, name };
}

/**
 * Marks the artist as importing and queues its full track listing in the
 * background (at most MAX_CONCURRENT_IMPORTS at once). When the listing ends
 * the artist is 'done' (or 'failed' with the error), and the download worker
 * starts if the artist is followed with downloads on. Never throws.
 * Returns false when the artist does not exist or has no channel.
 */
export function startArtistImport(artistId: string): boolean {
  const db = getDb();
  const artist = db.prepare('SELECT channel_id FROM music_artists WHERE id = ?').get(artistId) as { channel_id: string | null } | undefined;
  if (!artist?.channel_id) return false;
  const channelId = artist.channel_id;

  db.prepare("UPDATE music_artists SET import_status = 'importing', import_error = NULL WHERE id = ?").run(artistId);
  enqueueBackgroundImport(`music:${artistId}`, async () => {
    const db = getDb();
    try {
      const result = await importArtistTracks(artistId, artistListingUrl(channelId));
      db.prepare("UPDATE music_artists SET import_status = 'done', import_error = NULL WHERE id = ?").run(artistId);
      addLog(`Artist "${result.name}" imported in the background: ${result.count} new track(s).`);
    } catch (err: any) {
      const message = err?.message || String(err);
      addLog(`Background import of artist ${artistId} failed: ${message}`);
      try {
        db.prepare("UPDATE music_artists SET import_status = 'failed', import_error = ? WHERE id = ?").run(message.slice(0, 1000), artistId);
      } catch (dbErr) {
        console.error(`[import] Could not record the failed import of artist ${artistId}:`, dbErr);
      }
    }
    try {
      startWorkerIfDownloading(db, artistId);
    } catch (err) {
      console.error(`[import] Could not start the music worker after importing artist ${artistId}:`, err);
    }
  });
  return true;
}

/** Queues again every artist import a restart interrupted. Returns how many were queued. */
export function resumeInterruptedArtistImports(): number {
  const db = getDb();
  const rows = db.prepare("SELECT id FROM music_artists WHERE import_status = 'importing'").all() as { id: string }[];
  let resumed = 0;
  for (const row of rows) {
    if (startArtistImport(row.id)) resumed++;
  }
  if (resumed > 0) addLog(`Resuming ${resumed} interrupted artist import(s).`);
  return resumed;
}

/**
 * Metadata Ingestion for music.
 * Following a channel answers at once: the artist row is created (from the
 * search result's hints, or from a quick one-entry lookup of a pasted URL)
 * and the full track listing runs in the background (see startArtistImport).
 * A single video or a playlist is small and stays synchronous.
 * music_artists.id is a generated id (not the YouTube channel id), so artist
 * lookup/upsert is always by channel_id.
 */
export async function ingestMusicUrl(
  url: string,
  options: {
    sync_status?: string;
    visibility?: string;
    hints?: ChannelFollowHints;
  } = {}
): Promise<{ success: boolean; message: string; count: number; importing?: boolean; artistId?: string }> {
  const db = getDb();

  const trimmedUrl = url.trim();
  const isChannelUrl = CHANNEL_URL_PATTERN.test(trimmedUrl);
  const fetchUrl = isChannelUrl ? `${trimmedUrl.replace(/\/$/, '')}/videos` : trimmedUrl;
  const hints = usableChannelHints(options.hints);

  if (hints || isChannelUrl) {
    let meta: { channelId: string; name: string; description?: string | null; avatarUrl: string | null; bannerUrl?: string | null };
    if (hints) {
      meta = { ...hints, description: null, bannerUrl: null };
    } else {
      let data: any;
      try {
        data = await musicImportDeps.runYtdlJson(['--dump-single-json', '--flat-playlist', '--playlist-end', '1', '--', fetchUrl], CHANNEL_METADATA_TIMEOUT_MS);
      } catch (err: any) {
        return { success: false, message: err?.message || String(err), count: 0 };
      }
      const parsed = parseArtistListingMeta(data);
      if (parsed.channelId === 'unknown-channel') {
        return { success: false, message: 'Could not find the channel behind this address.', count: 0 };
      }
      meta = parsed;
    }

    const artistId = upsertArtistRow(db, meta, options, 'importing');
    startArtistImport(artistId);
    return {
      success: true,
      message: `Now following "${meta.name}". Its tracks are being imported in the background.`,
      count: 0,
      importing: true,
      artistId,
    };
  }

  let data: any;
  try {
    data = await musicImportDeps.runYtdlJson(['--dump-single-json', '--flat-playlist', '--', fetchUrl]);
  } catch (err: any) {
    return { success: false, message: err?.message || String(err), count: 0 };
  }

  // Case A: playlist listing (small: imported synchronously)
  if (data._type === 'playlist' || Array.isArray(data.entries)) {
    const meta = parseArtistListingMeta(data);
    const artistId = upsertArtistRow(db, meta, options);
    const tracksAdded = upsertArtistTracks(db, artistId, meta.channelId, collectTrackEntries(data));
    startWorkerIfDownloading(db, artistId);

    return {
      success: true,
      message: `Artist "${meta.name}" ingested. ${tracksAdded} new track(s) added.`,
      count: tracksAdded
    };
  }

  // Case B: single track
  const trackId = data.id;
  if (!isValidMediaId(trackId)) {
    addLog(`Music ingest of ${trimmedUrl} skipped: yt-dlp returned no valid track id.`);
    return { success: false, message: 'yt-dlp returned no valid track id for this address.', count: 0 };
  }
  const channelId = data.channel_id || data.uploader_id || 'unknown-channel';
  const channelTitle = data.channel || data.uploader || 'Unknown Artist';

  const existingArtist = db.prepare('SELECT id FROM music_artists WHERE channel_id = ?').get(channelId) as { id: string } | undefined;
  let artistId: string;
  if (existingArtist) {
    artistId = existingArtist.id;
    if (options.sync_status !== undefined || options.visibility !== undefined) {
      db.prepare(`
        UPDATE music_artists
        SET sync_status = COALESCE(?, sync_status), visibility = COALESCE(?, visibility)
        WHERE id = ?
      `).run(options.sync_status ?? null, options.visibility ?? null, artistId);
    }
  } else {
    artistId = crypto.randomUUID();
    const initialSyncStatus = options.sync_status || 'paused';
    const initialVisibility = options.visibility || 'public';
    db.prepare(`
      INSERT INTO music_artists (id, channel_id, name, sync_status, visibility, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(artistId, channelId, channelTitle, initialSyncStatus, initialVisibility, Date.now());
  }

  const exists = db.prepare('SELECT 1 FROM music_tracks WHERE id = ?').get(trackId);
  db.prepare(`
    INSERT INTO music_tracks (id, artist_id, title, duration, view_count, upload_date, download_status, created_at)
    VALUES (@id, @artistId, @title, @duration, @viewCount, @uploadDate, 'pending', @createdAt)
    ON CONFLICT(id) DO UPDATE SET title = COALESCE(@listedTitle, title)
    WHERE COALESCE(@listedTitle, music_tracks.title) IS NOT music_tracks.title
  `).run({
    id: trackId, artistId, title: data.title || `Track ${trackId}`, duration: data.duration || null, viewCount: data.view_count || null,
    uploadDate: data.upload_date || null, createdAt: Date.now(), listedTitle: typeof data.title === 'string' && data.title ? data.title : null,
  });

  startWorkerIfDownloading(db, artistId);

  return {
    success: true,
    message: `Track "${data.title || trackId}" ingested.`,
    count: exists ? 0 : 1
  };
}

/**
 * Downloads a track's file using the spawned yt-dlp process. Depending on the
 * `wantClip` option, this either does audio-only extraction or downloads a
 * merged video+audio clip. Mirrors downloadVideoFile in videoDownload.ts.
 */
/** Exported for tests only. */
export function downloadMusicTrackFile(trackId: string, artistId: string, opts: { wantClip?: boolean } = {}): Promise<{ hasClip: boolean }> {
  const wantClip = opts.wantClip === true;
  const attemptStartedAt = Date.now();
  return new Promise<{ hasClip: boolean }>(async (resolve, reject) => {
    try {
      if (!isValidMediaId(trackId)) throw new Error(`Invalid track id: ${JSON.stringify(String(trackId)).slice(0, 80)}`);
      const ytdlPath = await getYtdlPath();
      const db = getDb();

      if (!isFfmpegAvailable()) {
        reject(new Error('ffmpeg is required for audio extraction and was not found on the system.'));
        return;
      }

      const artist = db.prepare('SELECT name FROM music_artists WHERE id = ?').get(artistId) as { name: string } | undefined;
      const folderName = entityFolderName(artist?.name, artistId);
      const baseDir = getMusicDownloadsDir();
      const artistDir = path.join(baseDir, folderName);

      if (!fs.existsSync(artistDir)) {
        fs.mkdirSync(artistDir, { recursive: true });
      }

      // Literal `%` (an artist name like "100% Hits") doubled so yt-dlp does not read it as a field.
      const outputTemplate = `${path.join(artistDir, trackId).replace(/%/g, '%%')}.%(ext)s`;
      const targetUrl = `https://www.youtube.com/watch?v=${trackId}`;

      const args = wantClip
        ? [
            '-f', 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best',
            '--merge-output-format', 'mp4',
            '-o', outputTemplate,
            '--write-thumbnail',
            '--write-info-json',
            '--no-playlist',
            targetUrl
          ]
        : [
            '-x',
            '-f', 'bestaudio/best',
            '-o', outputTemplate,
            '--write-thumbnail',
            '--write-info-json',
            '--no-playlist',
            targetUrl
          ];

      const env = buildSpawnEnv();
      addLog(`Starting ${wantClip ? 'clip' : 'audio'} download: ${ytdlPath} ${args.join(' ')}`);
      // Own process group: killing it also kills the ffmpeg yt-dlp started.
      const child = spawnYtdlp(ytdlPath, args, env);
      activeMusicProcesses.set(trackId, child);
      musicKeepFilesOnExit.delete(trackId); // a fresh attempt: no pause pending for it
      activeMusicDownloadStartTimes.set(trackId, attemptStartedAt);
      // Progress is persisted at most once per second (see progressWriter.ts).
      const progressWriter = startProgressWriter(db, 'music_tracks', trackId);
      const endProgress = () => finishProgressWriter('music_tracks', trackId, progressWriter);

      let settled = false;
      const settle = (fn: () => void) => { if (!settled) { settled = true; fn(); } };

      const watchdog = setTimeout(() => {
        if (!settled) {
          endProgress();
          addLog(`yt-dlp [${trackId}] timed out after ${MUSIC_DOWNLOAD_TIMEOUT_MS / 60000} minutes. Cancelling.`);
          killProcessTree(child);
          activeMusicProcesses.delete(trackId);
          activeMusicDownloadStartTimes.delete(trackId);
          cleanupPartialMusicFiles(trackId, artistId, { newerThan: attemptStartedAt });
          settle(() => reject(new Error(`Timeout: the download exceeded ${MUSIC_DOWNLOAD_TIMEOUT_MS / 60000} minutes`)));
        }
      }, MUSIC_DOWNLOAD_TIMEOUT_MS);

      child.on('error', (err) => {
        clearTimeout(watchdog);
        endProgress();
        addLog(`yt-dlp [${trackId}] process error : ${err.message || err}`);
        activeMusicProcesses.delete(trackId);
        activeMusicDownloadStartTimes.delete(trackId);
        cleanupPartialMusicFiles(trackId, artistId, { newerThan: attemptStartedAt });
        settle(() => reject(err));
      });

      child.stdout!.on('data', (data) => {
        const lines = data.toString().split(/[\r\n]+/);
        for (let i = lines.length - 1; i >= 0; i--) {
          const line = lines[i];
          if (!line) continue;
          // Match progress like: [download]  12.5% of  4.32MiB at  1.10MiB/s ETA 00:03
          const progressMatch = line.match(/\[download\]\s+([0-9.]+)%\s+of\s+~?\s*([0-9.]+)([a-zA-Z]+)\s+at\s+(\S+)\s+ETA\s+(\S+)/);
          if (progressMatch) {
            const progress = Math.round(parseFloat(progressMatch[1]));
            const speed = progressMatch[4];
            const eta = progressMatch[5];
            progressWriter.update({ progress, speed, eta });
            break;
          }
        }
      });

      let lastStderr = '';
      child.stderr!.on('data', (data) => {
        const msg = data.toString().trim();
        addLog(`yt-dlp [${trackId}] stderr : ${msg}`);
        if (msg) lastStderr = msg;
      });

      child.on('close', (code) => {
        clearTimeout(watchdog);
        endProgress();
        activeMusicProcesses.delete(trackId);
        activeMusicDownloadStartTimes.delete(trackId);
        if (settled) return;

        if (code === 0) {
          const scanExtensions = wantClip ? ['mp4'] : ['m4a', 'opus', 'webm', 'mp3', 'ogg', 'wav'];
          let audioFile: string | null = null;
          let localFilePath: string | null = null;
          for (const ext of scanExtensions) {
            const testPath = path.join(artistDir, `${trackId}.${ext}`);
            if (fs.existsSync(testPath)) {
              audioFile = testPath;
              localFilePath = `/downloads-music/${folderName}/${trackId}.${ext}`;
              break;
            }
          }

          if (!localFilePath) {
            const errorMsg = lastStderr ? `yt-dlp finished but no audio file was found : ${lastStderr}` : `yt-dlp finished but no audio file was found`;
            settle(() => reject(new Error(errorMsg)));
            return;
          }

          let thumbnailUrlPath: string | null = null;
          const thumbExtensions = ['jpg', 'jpeg', 'webp', 'png'];
          for (const ext of thumbExtensions) {
            const testPath = path.join(artistDir, `${trackId}.${ext}`);
            if (fs.existsSync(testPath)) {
              thumbnailUrlPath = `/downloads-music/${folderName}/${trackId}.${ext}`;
              break;
            }
          }

          const infoJsonFile = path.join(artistDir, `${trackId}.info.json`);
          let albumId: string | null = null;
          let genre: string | null = null;
          let trackNumber: number | null = null;

          if (fs.existsSync(infoJsonFile)) {
            try {
              const infoData = JSON.parse(fs.readFileSync(infoJsonFile, 'utf8'));
              const parsed = parseMusicMetadataFromInfoData(infoData);
              genre = parsed.genre;
              trackNumber = parsed.trackNumber;

              // A matched or manually edited album is never replaced by yt-dlp's.
              const matchRow = db.prepare('SELECT album_match_status FROM music_tracks WHERE id = ?').get(trackId) as { album_match_status: string | null } | undefined;
              const albumIsSettled = matchRow?.album_match_status === 'matched' || matchRow?.album_match_status === 'manual';
              if (parsed.album && !albumIsSettled) {
                const existingAlbum = db.prepare('SELECT id FROM music_albums WHERE artist_id = ? AND title = ?').get(artistId, parsed.album) as { id: string } | undefined;
                if (existingAlbum) {
                  albumId = existingAlbum.id;
                } else {
                  albumId = crypto.randomUUID();
                  db.prepare(`
                    INSERT INTO music_albums (id, artist_id, title, release_year, source, created_at)
                    VALUES (?, ?, ?, ?, 'youtube', ?)
                  `).run(albumId, artistId, parsed.album, parsed.releaseYear, Date.now());
                }
              }

              fs.unlinkSync(infoJsonFile);
            } catch (err) {
              console.error(`Failed to parse info JSON for track ${trackId}:`, err);
            }
          }

          const fileSize = audioFile && fs.existsSync(audioFile) ? fs.statSync(audioFile).size : null;

          try {
            db.prepare(`
              UPDATE music_tracks
              SET local_file_path = ?, local_thumbnail_path = ?, album_id = COALESCE(?, album_id),
                  genre = COALESCE(?, genre), track_number = COALESCE(?, track_number), size_bytes = ?, has_clip = ?,
                  album_match_status = CASE WHEN ? IS NOT NULL THEN 'manual' ELSE album_match_status END
              WHERE id = ?
            `).run(localFilePath, thumbnailUrlPath, albumId, genre, trackNumber, fileSize, wantClip ? 1 : 0, albumId, trackId);

            db.prepare(`
              INSERT INTO music_track_artists (track_id, artist_id, role)
              VALUES (?, ?, 'primary')
              ON CONFLICT(track_id, artist_id) DO NOTHING
            `).run(trackId, artistId);

            settle(() => resolve({ hasClip: wantClip }));
          } catch (dbErr: any) {
            // The audio/thumbnail files downloaded successfully, but the DB write that
            // records them failed. Treat this identically to an ordinary yt-dlp failure —
            // same rejection, no file cleanup here (the download itself was fine) — so the
            // promise always settles instead of hanging forever.
            settle(() => reject(dbErr));
          }
        } else {
          const errorMsg = lastStderr ? `yt-dlp failed (code ${code}): ${lastStderr}` : `yt-dlp failed with code ${code}`;
          // A pause (or a shutdown) keeps the partial files for resume.
          if (!musicKeepFilesOnExit.delete(trackId) && !isShuttingDown()) cleanupPartialMusicFiles(trackId, artistId, { newerThan: attemptStartedAt });
          settle(() => reject(new Error(errorMsg)));
        }
      });
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * Manually back-fills a clip for a track that was already ingested audio-only.
 * Unlike the automatic queue path, there is no audio-only fallback here — the
 * track already has working audio, so a failed clip attempt just leaves it
 * untouched. The pre-existing audio file (a different extension than the new
 * .mp4, so yt-dlp cannot clobber it) is only deleted after the new clip file
 * is confirmed on disk and the DB row is updated.
 */
export async function downloadTrackClip(trackId: string): Promise<void> {
  const db = getDb();
  const track = db.prepare('SELECT id, artist_id, local_file_path, has_clip FROM music_tracks WHERE id = ?').get(trackId) as
    { id: string; artist_id: string; local_file_path: string | null; has_clip: number } | undefined;
  if (!track) {
    throw new Error('Track not found');
  }
  if (track.has_clip === 1) {
    throw new Error('Track already has a clip');
  }

  const concurrencySetting = db.prepare("SELECT value FROM settings WHERE key = 'music_max_concurrent_downloads'").get() as { value: string } | undefined;
  const maxConcurrent = parseMaxConcurrentDownloads(concurrencySetting?.value);
  while (!hasCapacityForMoreDownloads(getActiveMusicDownloadCount(), maxConcurrent)) {
    await sleepOrWakeableMusic(1000);
  }

  incrementActiveMusicDownloadCount();
  const previousFilePath = track.local_file_path;
  const attemptStartedForCleanup = Date.now();
  try {
    await downloadMusicTrackFile(trackId, track.artist_id, { wantClip: true });

    if (previousFilePath) {
      const artist = db.prepare('SELECT name FROM music_artists WHERE id = ?').get(track.artist_id) as { name: string } | undefined;
      const folderName = entityFolderName(artist?.name, track.artist_id);
      const artistDir = path.join(getMusicDownloadsDir(), folderName);
      const previousAudioExtensions = ['m4a', 'opus', 'webm', 'mp3', 'ogg', 'wav'];
      for (const ext of previousAudioExtensions) {
        const oldFile = path.join(artistDir, `${trackId}.${ext}`);
        if (isContained(artistDir, oldFile) && fs.existsSync(oldFile)) {
          try { fs.unlinkSync(oldFile); } catch (e) {}
        }
      }
    }
    addLog(`Clip downloaded successfully for track ${trackId}.`);
  } catch (err: any) {
    const errMsg = err.message || String(err);
    addLog(`Clip download failed for track ${trackId}: ${errMsg}`);
    try {
      db.prepare('UPDATE music_tracks SET last_error = ? WHERE id = ?').run(errMsg, trackId);
    } catch (dbErr) {
      // best-effort — don't let a failure to record the error mask the original error
    }
    cleanupPartialMusicFiles(trackId, track.artist_id, { newerThan: attemptStartedForCleanup });
    throw err;
  } finally {
    decrementActiveMusicDownloadCount();
    musicClipBackfillsInFlight.delete(trackId);
    wakeMusicWorker();
  }
}

export async function startMusicQueueWorker() {
  if (getIsMusicProcessing()) {
    addLog('Music worker already running. Waking the worker...');
    wakeMusicWorker();
    return;
  }
  setIsMusicProcessing(true);
  setMusicWorkerShouldRun(true);
  addLog('Starting the music worker (persistent mode)...');

  try {
    const db = getDb();
    let consecutiveSystemErrors = 0;

    while (getMusicWorkerShouldRun()) {
      try {
        if (isEffectivelyPaused(db, 'music_downloader_paused', 'music')) {
          await sleepOrWakeableMusic(5000);
          continue;
        }

        // A library wipe is deleting artists/tracks right now — don't start
        // any new download while that's happening.
        if (isWipeInProgress()) {
          await sleepOrWakeableMusic(5000);
          continue;
        }

        // Check disk space first — it's the only await in this sequence, so running it
        // before the capacity checks below ensures nothing yields the event loop between
        // those checks passing and the counter increment, closing the race window on this
        // pipeline's own cap.
        if (!(await hasEnoughDiskSpace(getMusicDownloadsDir()))) {
          await sleepOrWakeableMusic(5000);
          continue;
        }

        const concurrencySetting = db.prepare("SELECT value FROM settings WHERE key = 'music_max_concurrent_downloads'").get() as { value: string } | undefined;
        const maxConcurrent = parseMaxConcurrentDownloads(concurrencySetting?.value);
        if (!hasCapacityForMoreDownloads(getActiveMusicDownloadCount(), maxConcurrent)) {
          await sleepOrWakeableMusic(1000);
          continue;
        }

        const track = db.prepare(`
          SELECT t.id, t.title, t.artist_id
          FROM music_tracks t
          JOIN music_artists a ON t.artist_id = a.id
          WHERE t.download_status = 'pending' AND a.sync_status = 'downloading'
            AND t.id IS NOT NULL AND t.id != ''
            AND t.id NOT IN (SELECT value FROM json_each(?))
          ORDER BY
            CASE WHEN t.download_progress > 0 THEN 0 ELSE 1 END,
            COALESCE(t.retry_count, 0) ASC,
            t.created_at ASC
          LIMIT 1
        `).get(JSON.stringify([...activeMusicProcesses.keys()])) as { id: string; title: string; artist_id: string } | undefined;

        consecutiveSystemErrors = 0;
        if (!track) {
          await sleepOrWakeableMusic(3000);
          continue;
        }

        consecutiveSystemErrors = 0;
        addLog(`Starting audio download: "${track.title}" (ID: ${track.id})`);

        db.prepare(`
          UPDATE music_tracks
          SET download_status = 'downloading',
              download_progress = COALESCE(download_progress, 0),
              download_speed = '0KB/s',
              download_eta = '--:--',
              last_error = null
          WHERE id = ?
        `).run(track.id);

        incrementActiveMusicDownloadCount();
        runInBackground('runSingleMusicDownload', () => runSingleMusicDownload(track.id, track.title, track.artist_id));
      } catch (loopErr: any) {
        consecutiveSystemErrors++;
        // Never stops for good: waits longer after each error in a row (at most 60 s).
        const delay = workerErrorBackoffMs(consecutiveSystemErrors);
        addLog(`System error in the music worker loop (${consecutiveSystemErrors} in a row, retrying in ${delay / 1000} s): ${loopErr.message || loopErr}`);
        await sleepOrWakeableMusic(delay);
      }
    }
  } catch (err: any) {
    addLog(`Fatal music worker error: ${err.message || err}`);
  } finally {
    setIsMusicProcessing(false);
    setMusicWorkerShouldRun(false);
    addLog('Music worker stopped.');
  }
}

/**
 * Records a track download attempt that ended in an error. Mirrors
 * recordFailedAttempt in queueWorker.ts: a pause (status set back to 'pending',
 * or the global music pause) keeps the track queued with its progress; an
 * admin cancel (status set to 'failed' by the cancel route) leaves it failed,
 * so the worker does not restart it until the admin retries it. Otherwise it
 * is a genuine failure: re-queued at the end of the queue, or marked failed
 * after MAX_RETRY_COUNT attempts.
 */
export function recordFailedMusicAttempt(trackId: string, trackTitle: string, errMsg: string): void {
  // Killed by a server shutdown: left as is, reset to pending at the next start.
  if (isShuttingDown()) return;
  const db = getDb();
  const MAX_RETRY_COUNT = 3;
  addLog(`Download FAILED for track "${trackTitle}" (${trackId}): ${errMsg}`);

  const currentTrack = db.prepare('SELECT download_status, retry_count FROM music_tracks WHERE id = ?').get(trackId) as { download_status: string; retry_count: number | null } | undefined;
  const pausedSetting = db.prepare("SELECT value FROM settings WHERE key = 'music_downloader_paused'").get() as { value: string } | undefined;
  const isPausedGlobal = pausedSetting?.value === '1';

  if (currentTrack?.download_status === 'failed') {
    addLog(`Download of track "${trackTitle}" (${trackId}) was cancelled; it stays failed until it is retried.`);
    return;
  }

  if (isPausedGlobal || currentTrack?.download_status === 'pending') {
    addLog(`Download of track "${trackTitle}" (${trackId}) was interrupted or intentionally paused.`);
    // Deliberate interruption, not a genuine failure — retry_count is untouched.
    db.prepare(`
      UPDATE music_tracks
      SET download_status = 'pending', download_speed = null, download_eta = null
      WHERE id = ?
    `).run(trackId);
  } else {
    const nextRetryCount = (currentTrack?.retry_count ?? 0) + 1;
    if (nextRetryCount >= MAX_RETRY_COUNT) {
      db.prepare(`
        UPDATE music_tracks
        SET download_status = 'failed', download_progress = 0, download_speed = null, download_eta = null, last_error = ?, retry_count = ?
        WHERE id = ?
      `).run(errMsg, nextRetryCount, trackId);
      addLog(`Track "${trackTitle}" (${trackId}) permanently marked as failed after ${nextRetryCount} attempts.`);
      notifyDownloadFailed({ title: trackTitle, error: errMsg });
    } else {
      db.prepare(`
        UPDATE music_tracks
        SET download_status = 'pending', download_progress = 0, download_speed = null, download_eta = null, last_error = ?, retry_count = ?
        WHERE id = ?
      `).run(errMsg, nextRetryCount, trackId);
    }
  }
}

/**
 * Records a finished track download, then queues the track for album
 * matching (a matching problem never affects the download).
 */
export function markMusicTrackCompleted(trackId: string, lastError: string | null): void {
  getDb().prepare(`
    UPDATE music_tracks
    SET download_status = 'completed', download_progress = 100, download_speed = null, download_eta = null, last_error = ?, retry_count = 0
    WHERE id = ?
  `).run(lastError, trackId);
  measureNewMedia('music', trackId);
  try {
    enqueueAlbumMatch(trackId);
  } catch (err) {
    console.error(`[album-match] Could not queue track ${trackId}:`, err);
  }
}

/**
 * Runs a single track download to completion and updates its DB status accordingly.
 * Not awaited by the orchestrator loop above — mirrors runSingleDownload in queueWorker.ts.
 */
async function runSingleMusicDownload(trackId: string, trackTitle: string, artistId: string): Promise<void> {
  const db = getDb();
  try {
    const clipsSetting = db.prepare("SELECT value FROM settings WHERE key = 'music_download_clips'").get() as { value: string } | undefined;
    const wantClip = clipsSetting?.value === '1';

    let result: { hasClip: boolean };
    let clipFallbackError: string | null = null;
    if (wantClip) {
      try {
        result = await downloadMusicTrackFile(trackId, artistId, { wantClip: true });
      } catch (clipErr: any) {
        clipFallbackError = clipErr.message || String(clipErr);
        addLog(`Clip download failed for "${trackTitle}" (${trackId}), falling back to audio only: ${clipFallbackError}`);

        const pausedSetting = db.prepare("SELECT value FROM settings WHERE key = 'music_downloader_paused'").get() as { value: string } | undefined;
        const currentTrackState = db.prepare('SELECT download_status FROM music_tracks WHERE id = ?').get(trackId) as { download_status: string } | undefined;
        if (pausedSetting?.value === '1' || currentTrackState?.download_status !== 'downloading') {
          // A pause deliberately preserves partial files for resume (see pause.post.ts's
          // keepProgressAndFiles=true) — a cancel already cleans up via cancelMusicDownload.
          // Only clean up here when we're actually about to retry below.
          throw clipErr;
        }

        // No newerThan guard here (unlike other cleanup call sites in this file): this is the
        // automatic ingestion queue path, which only ever downloads fresh tracks — there is no
        // pre-existing file this attempt could clobber, so a start-time guard has nothing to protect.
        cleanupPartialMusicFiles(trackId, artistId);
        result = await downloadMusicTrackFile(trackId, artistId, { wantClip: false });
      }
    } else {
      result = await downloadMusicTrackFile(trackId, artistId, { wantClip: false });
    }

    markMusicTrackCompleted(trackId, clipFallbackError ? `Clip unavailable, falling back to audio only: ${clipFallbackError}` : null);
    addLog(`${result.hasClip ? 'Clip' : 'Audio'} download SUCCEEDED: "${trackTitle}"`);
    // Fire-and-forget: a notification never slows the queue down.
    notifyNewVideoCompleted({ title: trackTitle, kind: 'music', id: trackId });
  } catch (err: any) {
    recordFailedMusicAttempt(trackId, trackTitle, err.message || String(err));
    await new Promise(resolve => setTimeout(resolve, 2000));
  } finally {
    decrementActiveMusicDownloadCount();
    wakeMusicWorker();
  }
}

/**
 * Terminates an active music download process and deletes temporary files.
 * Mirrors cancelDownload in downloadCancel.ts.
 */
export function cancelMusicDownload(trackId: string, targetStatus: 'failed' | 'pending' = 'pending', keepProgressAndFiles = false): boolean {
  const child = activeMusicProcesses.get(trackId);
  const startedAt = activeMusicDownloadStartTimes.get(trackId);
  const db = getDb();
  // A pause keeps the latest progress: write what the throttle still holds first.
  stopProgressWriter('music_tracks', trackId);

  if (child) {
    if (keepProgressAndFiles) musicKeepFilesOnExit.add(trackId);
    else musicKeepFilesOnExit.delete(trackId);
    killProcessTree(child);
    activeMusicProcesses.delete(trackId);
    activeMusicDownloadStartTimes.delete(trackId);
  }

  if (keepProgressAndFiles) {
    db.prepare(`
      UPDATE music_tracks
      SET download_status = ?, download_speed = null, download_eta = null
      WHERE id = ?
    `).run(targetStatus, trackId);
  } else {
    db.prepare(`
      UPDATE music_tracks
      SET download_status = ?, download_progress = 0, download_speed = null, download_eta = null
      WHERE id = ?
    `).run(targetStatus, trackId);
  }

  if (!keepProgressAndFiles) {
    const track = db.prepare('SELECT artist_id FROM music_tracks WHERE id = ?').get(trackId) as { artist_id: string } | undefined;
    if (track) {
      cleanupPartialMusicFiles(trackId, track.artist_id, startedAt !== undefined ? { newerThan: startedAt } : {});
    }
  }

  return true;
}

/**
 * Resets any stale music downloads stuck in 'downloading' status back to 'pending'.
 * Mirrors resetStaleDownloads in queueWorker.ts.
 */
export function resetStaleMusicDownloads() {
  resetStaleDownloadsForTable(getDb(), 'music_tracks', 'interrupted music downloads', 'music downloads', addLog);
}

/**
 * Re-fetches every followed music artist's channel feed to discover new
 * tracks, then starts the download queue for anything newly pending.
 * Mirrors syncAllChannels in videoSync.ts.
 */
/**
 * Artists a sync-all re-checks: only the followed ones. An artist an admin
 * paused is left paused: sync-all never resumes it.
 */
export function listMusicArtistsToSync(db: any): { id: string; name: string; channel_id: string }[] {
  return db.prepare("SELECT id, name, channel_id FROM music_artists WHERE channel_id IS NOT NULL AND sync_status = 'downloading'").all() as { id: string; name: string; channel_id: string }[];
}

export async function syncAllMusicArtists(): Promise<void> {
  const db = getDb();

  await runSyncAllEntities<{ id: string; name: string; channel_id: string }>({
    db,
    activeFlagSettingKey: 'music_sync_all_active',
    pausedSettingKey: 'music_downloader_paused',
    moduleId: 'music',
    syncType: 'music',
    fetchEntities: () => listMusicArtistsToSync(db),
    processEntity: async (artist) => {
      // Paused by an admin since the list was read: leave it paused.
      const current = db.prepare('SELECT sync_status FROM music_artists WHERE id = ?').get(artist.id) as { sync_status: string | null } | undefined;
      if (current?.sync_status !== 'downloading') return;
      addLog(`Resyncing artist: ${artist.name} (${artist.id})`);

      try {
        await importArtistTracks(artist.id, artistListingUrl(artist.channel_id));
        // A successful resync also clears an earlier failed import.
        db.prepare("UPDATE music_artists SET import_status = 'done', import_error = NULL WHERE id = ? AND import_status = 'failed'").run(artist.id);
        startWorkerIfDownloading(db, artist.id);
      } catch (err: any) {
        addLog(`Failed to resync artist ${artist.name} (${artist.id}) : ${err.message || err}`);
      }
    },
    onStart: (count) => addLog(`Starting automatic resync of ${count} music artist(s)...`),
    onPaused: () => addLog('Automatic music resync interrupted: downloads are paused.'),
    onComplete: () => addLog('Automatic music resync finished.'),
    onFatalError: (err) => console.error('Fatal error during syncAllMusicArtists:', err),
    // No afterLoop — syncAllMusicArtists has no equivalent of video's
    // refreshCompletedVideosMetadata() post-loop hook (Global Constraints: don't add one).
    startWorker: startMusicQueueWorker,
  });
}

/** Stops the music sync cron job (shutdown). */
export function stopMusicScheduler(): void {
  getActiveMusicCronJob()?.stop();
  setActiveMusicCronJob(null);
}

/** Tells the music worker to stop and wakes it, so it exits now (shutdown). */
export function stopMusicWorkerNow(): void {
  setMusicWorkerShouldRun(false);
  wakeMusicWorker();
}

/**
 * Registers (or re-registers, on settings change) the music resync cron
 * job. Mirrors initScheduler in videoSync.ts, using a separate settings
 * namespace and active-job handle so it never interacts with the video
 * cron.
 */
export function initMusicScheduler(): void {
  const db = getDb();

  const enabledSetting = db.prepare("SELECT value FROM settings WHERE key = 'music_sync_cron_enabled'").get() as { value: string } | undefined;
  const scheduleSetting = db.prepare("SELECT value FROM settings WHERE key = 'music_sync_cron_schedule'").get() as { value: string } | undefined;

  const enabled = enabledSetting ? enabledSetting.value === '1' : false;
  const cronExpression = scheduleSetting?.value || SYNC_TYPE_CONFIG.music.defaultSchedule;

  if (getActiveMusicCronJob()) {
    getActiveMusicCronJob()!.stop();
    setActiveMusicCronJob(null);
  }

  const usable = enabled ? usableStoredSchedule(db, 'music_sync_cron_enabled', cronExpression, 'music') : null;
  if (usable) {
    console.log(`Scheduling music auto-sync cron job with expression: "${cronExpression}"`);
    try {
      const job = new Cron(usable, { protect: true, catch: (err: unknown) => console.error('Automated music sync failed:', err) }, async () => {
        if (!isModuleEnabled(db, 'music')) {
          console.log('Automated music cron: Music module is disabled. Skipping.');
          return;
        }
        console.log('Automated music cron trigger: starting artist synchronization...');
        const syncSetting = db.prepare("SELECT value FROM settings WHERE key = 'music_sync_all_active'").get() as { value: string } | undefined;
        if (syncSetting?.value === '1') {
          console.log('Automated music cron: sync all is already active. Skipping.');
          return;
        }
        await syncAllMusicArtists();
      });
      setActiveMusicCronJob(job);
    } catch (err) {
      console.error(`Failed to register music cron expression "${cronExpression}":`, err);
    }
  } else {
    console.log('Automated music sync cron job is disabled.');
  }
}
