// Adds channels, playlists and single videos from their YouTube address.
import { getDb } from './db';
import { readRetentionSettings, chosenByHandSql } from './retentionLimits';
import { enqueueBackgroundImport } from './backgroundImports';
import { isValidMediaId } from './videoPaths';
import { addLog } from './downloadLog';
import { getYtdlPath, runProcessAsync, buildSpawnEnv } from './ytdlp';
import { startQueueWorker } from './queueWorker';
import { syncChannelPlaylists } from './playlistSync';
import { normalizeDateAfter } from './dateAfter';
import { cleanupPartialFiles } from './downloadCancel';

/** A YouTube channel id as reported by yt-dlp, or null when it is not a plain one. */
function validChannelId(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value) ? value : null;
}

/**
 * Ensures a channel row exists for the given id, creating it as a passive,
 * paused reference (never actively followed) if it doesn't. Used both by
 * single-video ingestion and playlist ingestion, whenever a video's real
 * uploader channel isn't already known to YouKeep.
 */
export function ensureChannelExists(db: any, channelId: string, channelTitle: string): void {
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
async function ingestLivesTab(baseUrl: string, options: IngestOptions, label: string): Promise<number> {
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

/** A channel's base address, without a tab. */
const CHANNEL_URL_RE = /youtube\.com\/(channel\/[a-zA-Z0-9_-]+|@[a-zA-Z0-9._-]+|c\/[a-zA-Z0-9_-]+|user\/[a-zA-Z0-9_-]+)\/?$/;

export interface IngestOptions {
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
}

export interface IngestResult {
  success: boolean;
  message: string;
  count: number;
  savePathKept?: boolean;
  importing?: boolean;
  channelId?: string;
}

/** Follows a channel: registers it at once and lists its tabs in the background. */
async function followChannelInBackground(db: ReturnType<typeof getDb>, baseUrl: string, options: IngestOptions): Promise<IngestResult> {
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

/** Lists a channel's tabs one after the other, as chosen in the options. */
async function ingestChannelTabs(db: ReturnType<typeof getDb>, baseUrl: string, options: IngestOptions): Promise<IngestResult> {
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

/** Queues the videos of an ordinary playlist, each under its own channel. */
function ingestPlaylist(db: ReturnType<typeof getDb>, data: any): IngestResult {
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

/** The avatar and banner among a channel listing's thumbnails. */
function channelImages(data: any): { avatarUrl: string | null; bannerUrl: string | null } {
  let avatarUrl: string | null = null;
  let bannerUrl: string | null = null;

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
  return { avatarUrl, bannerUrl };
}

/** The videos of a channel listing (nested tabs included), each tagged with its `contentType`. */
function collectVideoEntries(data: any): any[] {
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
  return videoEntries;
}

/** Registers or updates a channel from a listing, and queues its new videos. */
function ingestChannelListing(db: ReturnType<typeof getDb>, data: any, options: IngestOptions): IngestResult {
  const channelId = validChannelId(data.channel_id) ?? validChannelId(data.id) ?? 'unknown-channel';
  const channelTitle = data.channel || data.title || 'Unknown Channel';
  const channelDesc = data.description || '';
  
  const { avatarUrl, bannerUrl } = channelImages(data);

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

  const videoEntries = collectVideoEntries(data);
  let videosAdded = 0;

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
  // limits and never runs during a library tidy.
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

/** Queues one video. */
function ingestSingleVideo(db: ReturnType<typeof getDb>, url: string, data: any): IngestResult {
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
 * Asks yt-dlp what is behind an address (a channel, one of its tabs, a
 * playlist or a video) and adds it to the database.
 */
export async function ingestUrl(url: string, options: IngestOptions = {}): Promise<IngestResult> {
  const db = getDb();
  const isChannelUrl = CHANNEL_URL_RE.test(url.trim());

  // A base channel URL is split into one call per tab, to retrieve everything.
  if (isChannelUrl && !options.channelMetadataOnly) {
    const baseUrl = url.trim().replace(/\/$/, '');
    return options.background
      ? followChannelInBackground(db, baseUrl, options)
      : ingestChannelTabs(db, baseUrl, options);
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

  // Playlist detection — must run BEFORE the channel case below, which would otherwise
  // wrongly treat a genuine playlist's yt-dlp response (also shaped as
  // {_type: 'playlist', entries: [...]}) as if it were a channel, attributing
  // every video in it to a fake "channel" keyed by the playlist's own id.
  // Each flat-playlist entry already carries its own real channel_id/channel
  // (the video's true uploader), independent of who created the playlist —
  // confirmed against real YouTube playlist responses — so no extra per-video
  // yt-dlp call is needed for correct attribution.
  if (/[?&]list=/.test(url) && Array.isArray(data.entries) && !isChannelUrl) return ingestPlaylist(db, data);

  // A channel or one of its tabs.
  if (data._type === 'playlist' || Array.isArray(data.entries)) return ingestChannelListing(db, data, options);

  return ingestSingleVideo(db, url, data);
}
