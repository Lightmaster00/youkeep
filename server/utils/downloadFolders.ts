// Where downloads are written: the downloads folder, a channel's own save folder, and folder names.
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { getDb } from './db';
import { getDataDir } from './dataDir';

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
