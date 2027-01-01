import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type Database from 'better-sqlite3';
import { normaliseKey } from './albumMatch';
import { recomputeCategoriesOfVideos } from './channelCategories';
import { ensureChannelExists } from './channelIngest';
import { cancelDownload } from './downloadCancel';
import { getDownloadsDir, sanitizeFolderName } from './downloadFolders';
import { measureNewMedia } from './loudness';
import { getMusicDownloadsDir } from './musicDownloader';
import { getPodcastDownloadsDir } from './podcastDownloader';
import { indexNewVideoSubtitles } from './subtitleIndex';
import { deleteVideoCompletely } from './videoDeletion';
import { buildVideoPaths, channelWriteBaseDir, entityFolderName, isContained, resolveStoredPath, videoChannelFolder } from './videoPaths';
import type { ImportExtra } from './mediaIdentify';
import type { ImportKind, ImportMeta } from '../../shared/mediaImports';

/**
 * Puts a file added by hand into the library, as if it had been downloaded:
 * same folders, same tables. What was created for it (channel, artist, show)
 * is never synced: nobody publishes it.
 */

export interface ReadyFile {
  file: string;
  ext: string;
  /** A JPEG, or null. */
  cover: string | null;
  /** Writes the subtitles of a video into its folder. */
  subtitles?: (dir: string, baseName: string) => Promise<void>;
  duration: number | null;
}

export const newLocalId = (): string => `local-${crypto.randomBytes(8).toString('hex')}`;

/** Moves a file, also from one disk to another (then under another name until it is whole). */
export async function moveFile(from: string, to: string): Promise<void> {
  await fs.promises.mkdir(path.dirname(to), { recursive: true });
  try {
    await fs.promises.rename(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
    await fs.promises.copyFile(from, `${to}.part`);
    await fs.promises.rename(`${to}.part`, to);
    await fs.promises.unlink(from);
  }
}

const TABLES = {
  video: { media: 'videos', owners: 'channels', ownerKey: 'channel_id', name: 'title' },
  music: { media: 'music_tracks', owners: 'music_artists', ownerKey: 'artist_id', name: 'name' },
  podcast: { media: 'podcast_episodes', owners: 'podcast_shows', ownerKey: 'show_id', name: 'title' },
} as const;

const digits = (date: string) => date ? `${date.replace(/-/g, '')}0101`.slice(0, 8) : null;
/** 'YYYYMM' + '0101' would be a wrong day: months are completed with 01. */
const uploadDate = (date: string) => (date.length === 7 ? `${date.replace('-', '')}01` : digits(date));
const instant = (date: string) => {
  const day = uploadDate(date);
  return day ? Date.UTC(Number(day.slice(0, 4)), Number(day.slice(4, 6)) - 1, Number(day.slice(6, 8)), 12) : null;
};

interface Owner { id: string; name: string }

/** The channel, artist or show of that name; created when the library has none. */
function ownerFor(db: Database.Database, kind: ImportKind, name: string, extra: ImportExtra): Owner {
  const t = TABLES[kind];
  const wanted = name.trim();
  if (kind === 'video' && extra.channelId && normaliseKey(extra.channelTitle) === normaliseKey(wanted)) {
    ensureChannelExists(db, extra.channelId, wanted);
    return db.prepare('SELECT id, title AS name FROM channels WHERE id = ?').get(extra.channelId) as Owner;
  }
  const key = normaliseKey(wanted);
  const known = (db.prepare(`SELECT id, ${t.name} AS name FROM ${t.owners} ORDER BY created_at, id`).all() as Owner[])
    .filter((o) => o.name === wanted || (key && normaliseKey(o.name) === key));
  const found = known.find((o) => o.name === wanted) ?? known[0];
  if (found) return found;
  const id = newLocalId();
  const now = Date.now();
  if (kind === 'podcast') {
    db.prepare("INSERT INTO podcast_shows (id, feed_url, title, sync_status, created_at) VALUES (?, ?, ?, 'paused', ?)").run(id, `local:${id}`, wanted, now);
  } else {
    db.prepare(`INSERT INTO ${t.owners} (id, ${t.name}, sync_status, created_at) VALUES (?, ?, 'paused', ?)`).run(id, wanted, now);
  }
  return { id, name: wanted };
}

/** An owner created here that has nothing left goes away with its last media. */
function dropEmptyOwner(db: Database.Database, kind: ImportKind, ownerId: string): void {
  const t = TABLES[kind];
  if (!ownerId.startsWith('local-')) return;
  db.prepare(`DELETE FROM ${t.owners} WHERE id = ? AND NOT EXISTS (SELECT 1 FROM ${t.media} WHERE ${t.ownerKey} = ?)`).run(ownerId, ownerId);
}

function albumFor(db: Database.Database, artistId: string, meta: ImportMeta, extra: ImportExtra): string | null {
  const title = meta.album.trim();
  if (!title) return null;
  const key = normaliseKey(title);
  const known = (db.prepare('SELECT id, title FROM music_albums WHERE artist_id = ? ORDER BY created_at, id').all(artistId) as Array<{ id: string; title: string }>)
    .find((al) => al.title === title || (key && normaliseKey(al.title) === key));
  const year = Number(meta.date.slice(0, 4)) || null;
  const cover = extra.coverUrl && extra.collectionId ? extra.coverUrl : null;
  if (known) {
    db.prepare('UPDATE music_albums SET release_year = COALESCE(release_year, ?), cover_url = COALESCE(cover_url, ?) WHERE id = ?').run(year, cover, known.id);
    return known.id;
  }
  const id = crypto.randomUUID();
  // One album per catalogue entry and artist: another name for it goes without.
  const taken = extra.collectionId && db.prepare('SELECT 1 FROM music_albums WHERE artist_id = ? AND external_id = ?').get(artistId, extra.collectionId);
  db.prepare(`
    INSERT INTO music_albums (id, artist_id, title, release_year, cover_url, source, created_at, external_id, album_type)
    VALUES (?, ?, ?, ?, ?, 'manual', ?, ?, ?)
  `).run(id, artistId, title, year, cover, Date.now(), taken ? null : extra.collectionId ?? null, extra.albumType ?? 'album');
  return id;
}

function dropEmptyAlbum(db: Database.Database, albumId: string | null): void {
  if (albumId) db.prepare("DELETE FROM music_albums WHERE id = ? AND source = 'manual' AND NOT EXISTS (SELECT 1 FROM music_tracks WHERE album_id = ?)").run(albumId, albumId);
}

const audioBase = (kind: 'music' | 'podcast') => (kind === 'music' ? getMusicDownloadsDir() : getPodcastDownloadsDir());
const audioUrl = (kind: 'music' | 'podcast', folder: string, file: string) => `/downloads-${kind === 'music' ? 'music' : 'podcasts'}/${encodeURIComponent(folder)}/${file}`;

function audioDir(kind: 'music' | 'podcast', owner: Owner): { dir: string; folder: string } {
  const folder = entityFolderName(owner.name, owner.id);
  const dir = path.resolve(audioBase(kind), folder);
  if (!isContained(audioBase(kind), dir)) throw new Error('This name cannot be a folder.');
  return { dir, folder };
}

/** Whether the library already has this YouTube video (being downloaded counts). */
export function existingVideo(db: Database.Database, youtubeId: string | undefined): { title: string } | null {
  if (!youtubeId) return null;
  return (db.prepare("SELECT title FROM videos WHERE id = ? AND download_status IN ('completed', 'downloading')").get(youtubeId) as { title: string } | undefined) ?? null;
}

/** Whether the library has it already: the same video, or the same title, owner and length. */
export function isInLibrary(db: Database.Database, kind: ImportKind, meta: ImportMeta, duration: number | null, youtubeId?: string): boolean {
  if (existingVideo(db, youtubeId)) return true;
  if (duration === null || !meta.title || !meta.owner) return false;
  const t = TABLES[kind];
  return (db.prepare(`
    SELECT m.title, o.${t.name} AS owner FROM ${t.media} m JOIN ${t.owners} o ON o.id = m.${t.ownerKey}
    WHERE m.download_status = 'completed' AND m.duration BETWEEN ? AND ?
  `).all(Math.floor(duration) - 2, Math.ceil(duration) + 2) as Array<{ title: string; owner: string }>)
    .some((m) => normaliseKey(m.title) === normaliseKey(meta.title) && normaliseKey(m.owner) === normaliseKey(meta.owner));
}

/** Files the media and returns its id. Throws without leaving a row behind. */
export async function fileMedia(db: Database.Database, kind: ImportKind, meta: ImportMeta, extra: ImportExtra, ready: ReadyFile): Promise<string> {
  const size = (await fs.promises.stat(ready.file)).size;
  const duration = ready.duration ? Math.max(1, Math.round(ready.duration)) : null;
  const now = Date.now();
  const owner = ownerFor(db, kind, meta.owner, extra);

  if (kind === 'video') {
    const id = extra.youtubeId && !existingVideo(db, extra.youtubeId) ? extra.youtubeId : newLocalId();
    const channel = db.prepare('SELECT custom_save_path, visibility FROM channels WHERE id = ?').get(owner.id) as { custom_save_path: string | null; visibility: string | null };
    const paths = buildVideoPaths({ baseDir: channelWriteBaseDir(channel.custom_save_path, getDownloadsDir()), channelFolder: videoChannelFolder(owner.name, owner.id), title: meta.title, id });
    const file = path.join(paths.dir, `${paths.baseName}.${ready.ext}`);
    try {
      await fs.promises.mkdir(paths.dir, { recursive: true });
      await ready.subtitles?.(paths.dir, paths.baseName);
      if (ready.cover) await moveFile(ready.cover, path.join(paths.dir, `${paths.baseName}.jpg`));
      await moveFile(ready.file, file);
      const info = extra.info;
      db.prepare(`
        INSERT INTO videos (id, title, description, channel_id, upload_date, duration, view_count, like_count, local_video_path, local_thumbnail_path,
          download_status, download_progress, size_bytes, visibility, is_short, added_by_hand, categories, tags, metadata_enriched_at, created_at)
        VALUES (@id, @title, @description, @owner, @date, @duration, @views, @likes, @file, @cover, 'completed', 100, @size, @visibility, @short, 1, @categories, @tags, @now, @now)
        ON CONFLICT(id) DO UPDATE SET title = excluded.title, description = excluded.description, channel_id = excluded.channel_id, upload_date = excluded.upload_date,
          duration = excluded.duration, view_count = excluded.view_count, like_count = excluded.like_count, local_video_path = excluded.local_video_path,
          local_thumbnail_path = excluded.local_thumbnail_path, download_status = 'completed', download_progress = 100, last_error = NULL, size_bytes = excluded.size_bytes,
          is_short = excluded.is_short, added_by_hand = 1, categories = excluded.categories, tags = excluded.tags, metadata_enriched_at = excluded.metadata_enriched_at
      `).run({
        id, title: meta.title, description: meta.description, owner: owner.id, date: uploadDate(meta.date), duration, now, size,
        views: info?.views ?? null, likes: info?.likeCount ?? null, file: paths.videoUrlFor(ready.ext), cover: ready.cover ? paths.thumbUrlFor('jpg') : null,
        visibility: channel.visibility ?? 'public', short: meta.isShort ? 1 : 0,
        categories: JSON.stringify(info?.categories ?? []), tags: JSON.stringify(info?.tags ?? []),
      });
    } catch (err) {
      await fs.promises.rm(file, { force: true }).catch(() => {});
      dropEmptyOwner(db, kind, owner.id);
      throw err;
    }
    recomputeCategoriesOfVideos(db, [id]);
    measureNewMedia('video', id);
    indexNewVideoSubtitles(id);
    return id;
  }

  const id = newLocalId();
  const { dir, folder } = audioDir(kind, owner);
  const file = path.join(dir, `${id}.${ready.ext}`);
  const picture = path.join(dir, `${id}.jpg`);
  try {
    if (ready.cover) await moveFile(ready.cover, picture);
    await moveFile(ready.file, file);
    const url = audioUrl(kind, folder, `${id}.${ready.ext}`);
    const cover = ready.cover ? audioUrl(kind, folder, `${id}.jpg`) : null;
    db.transaction(() => {
      if (kind === 'music') {
        const album = albumFor(db, owner.id, meta, extra);
        db.prepare(`
          INSERT INTO music_tracks (id, artist_id, album_id, title, track_number, genre, duration, upload_date, download_status, download_progress,
            local_file_path, local_thumbnail_path, size_bytes, album_match_status, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'completed', 100, ?, ?, ?, 'manual', ?)
        `).run(id, owner.id, album, meta.title, meta.trackNumber, meta.genre || null, duration, uploadDate(meta.date), url, cover, size, now);
        db.prepare("INSERT INTO music_track_artists (track_id, artist_id, role) VALUES (?, ?, 'primary')").run(id, owner.id);
      } else {
        const at = instant(meta.date);
        db.prepare(`
          INSERT INTO podcast_episodes (id, show_id, title, description, audio_url, local_file_path, local_thumbnail_path, duration, episode_number, season_number,
            pub_date, pub_ts, download_status, download_progress, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', 100, ?)
        `).run(id, owner.id, meta.title, meta.description, `local:${id}`, url, cover, duration, meta.episode, meta.season, at ? new Date(at).toUTCString() : null, at, now);
        db.prepare('UPDATE podcast_shows SET cover_url = COALESCE(cover_url, ?) WHERE id = ?').run(extra.coverUrl ?? cover, owner.id);
      }
    })();
  } catch (err) {
    await Promise.all([file, picture].map((f) => fs.promises.rm(f, { force: true }).catch(() => {})));
    dropEmptyOwner(db, kind, owner.id);
    throw err;
  }
  measureNewMedia(kind, id);
  return id;
}

interface FiledRow { owner: string; file: string | null; cover: string | null; album_id?: string | null }

function filedRow(db: Database.Database, kind: ImportKind, id: string): FiledRow | undefined {
  const t = TABLES[kind];
  return db.prepare(`SELECT ${t.ownerKey} AS owner, ${kind === 'video' ? 'local_video_path' : 'local_file_path'} AS file, local_thumbnail_path AS cover${kind === 'music' ? ', album_id' : ''} FROM ${t.media} WHERE id = ?`).get(id) as FiledRow | undefined;
}

/** The names of a media file and its companions in the folder of an owner: `<id>.<ext>`. */
async function moveAudio(kind: 'music' | 'podcast', id: string, from: Owner, to: Owner): Promise<string> {
  const source = audioDir(kind, from);
  const target = audioDir(kind, to);
  if (source.dir !== target.dir) {
    for (const name of await fs.promises.readdir(source.dir).catch(() => [] as string[])) {
      if (name.startsWith(`${id}.`)) await moveFile(path.join(source.dir, name), path.join(target.dir, name));
    }
  }
  return target.folder;
}

/** Corrects a filed media: its details, and its folder when its owner changed. False when it is no longer in the library. */
export async function correctMedia(db: Database.Database, kind: ImportKind, id: string, meta: ImportMeta, extra: ImportExtra): Promise<boolean> {
  const t = TABLES[kind];
  const row = filedRow(db, kind, id);
  if (!row) return false;
  const before = db.prepare(`SELECT id, ${t.name} AS name FROM ${t.owners} WHERE id = ?`).get(row.owner) as Owner;
  const owner = ownerFor(db, kind, meta.owner, extra);

  if (kind === 'video') {
    let { file, cover } = row;
    if (owner.id !== row.owner) {
      const from = resolveStoredPath(db, { id, title: meta.title, channel_id: row.owner, local_video_path: row.file }, { downloadsDir: getDownloadsDir() });
      const channel = db.prepare('SELECT custom_save_path FROM channels WHERE id = ?').get(owner.id) as { custom_save_path: string | null };
      const to = buildVideoPaths({ baseDir: channelWriteBaseDir(channel.custom_save_path, getDownloadsDir()), channelFolder: videoChannelFolder(owner.name, owner.id), title: meta.title, id, folderName: from.baseName });
      for (const name of await fs.promises.readdir(from.dir)) {
        if (name.startsWith(`${from.baseName}.`)) await moveFile(path.join(from.dir, name), path.join(to.dir, name));
      }
      await fs.promises.rmdir(from.dir).catch(() => {});
      const move = (url: string | null) => url && `${to.urlDir}/${url.slice(url.lastIndexOf('/') + 1)}`;
      file = move(file);
      cover = move(cover);
    }
    db.prepare('UPDATE videos SET title = ?, description = ?, channel_id = ?, upload_date = ?, is_short = ?, local_video_path = ?, local_thumbnail_path = ? WHERE id = ?')
      .run(meta.title, meta.description, owner.id, uploadDate(meta.date), meta.isShort ? 1 : 0, file, cover, id);
  } else {
    const folder = await moveAudio(kind, id, before, owner);
    const move = (url: string | null) => url && audioUrl(kind, folder, url.slice(url.lastIndexOf('/') + 1));
    db.transaction(() => {
      if (kind === 'music') {
        const album = albumFor(db, owner.id, meta, extra);
        db.prepare('UPDATE music_tracks SET title = ?, artist_id = ?, album_id = ?, track_number = ?, genre = ?, upload_date = ?, local_file_path = ?, local_thumbnail_path = ? WHERE id = ?')
          .run(meta.title, owner.id, album, meta.trackNumber, meta.genre || null, uploadDate(meta.date), move(row.file), move(row.cover), id);
        if (owner.id !== row.owner) {
          db.prepare("DELETE FROM music_track_artists WHERE track_id = ? AND role = 'primary'").run(id);
          db.prepare("INSERT OR REPLACE INTO music_track_artists (track_id, artist_id, role) VALUES (?, ?, 'primary')").run(id, owner.id);
        }
        if (album !== row.album_id) dropEmptyAlbum(db, row.album_id ?? null);
      } else {
        const at = instant(meta.date);
        const cover = move(row.cover);
        db.prepare('UPDATE podcast_episodes SET title = ?, description = ?, show_id = ?, season_number = ?, episode_number = ?, pub_date = ?, pub_ts = ?, local_file_path = ?, local_thumbnail_path = ? WHERE id = ?')
          .run(meta.title, meta.description, owner.id, meta.season, meta.episode, at ? new Date(at).toUTCString() : null, at, move(row.file), cover, id);
        db.prepare('UPDATE podcast_shows SET cover_url = COALESCE(cover_url, ?) WHERE id = ?').run(extra.coverUrl ?? cover, owner.id);
      }
    })();
  }
  if (owner.id !== row.owner) dropEmptyOwner(db, kind, row.owner);
  return true;
}

/** Takes a media added by hand out of the library, with its files. */
export async function removeMedia(db: Database.Database, kind: ImportKind, id: string): Promise<void> {
  const row = filedRow(db, kind, id);
  if (!row) return;
  const t = TABLES[kind];
  const owner = db.prepare(`SELECT id, ${t.name} AS name FROM ${t.owners} WHERE id = ?`).get(row.owner) as Owner;
  if (kind === 'video') {
    deleteVideoCompletely(id, { cancelDownload, getDownloadsDir, sanitizeFolderName });
  } else {
    const { dir } = audioDir(kind, owner);
    db.prepare(`DELETE FROM ${t.media} WHERE id = ?`).run(id);
    for (const name of await fs.promises.readdir(dir).catch(() => [] as string[])) {
      if (name.startsWith(`${id}.`)) await fs.promises.rm(path.join(dir, name), { force: true }).catch((err) => console.error(`[imports] ${name} could not be removed:`, err));
    }
    dropEmptyAlbum(db, row.album_id ?? null);
    // An empty folder only: rmdir refuses any other.
    await fs.promises.rmdir(dir).catch(() => {});
  }
  dropEmptyOwner(db, kind, row.owner);
}

/** Where a filed media is shown; null once it is gone. */
export function mediaLink(db: Database.Database, kind: ImportKind, id: string): string | null {
  const row = filedRow(db, kind, id);
  if (!row) return null;
  if (kind === 'video') return `/watch/${encodeURIComponent(id)}`;
  return kind === 'music' ? `/music?artistId=${encodeURIComponent(row.owner)}` : `/podcasts?showId=${encodeURIComponent(row.owner)}`;
}
