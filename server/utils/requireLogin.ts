import type Database from 'better-sqlite3';
import { safeEqual } from './auth';
import { decodeUrlSegments, idFromVideoFolder } from './videoPaths';

// "Visitors must sign in": nobody sees public channels without an account.
// Without it, signing out is enough to leave a child account's limits.

const SETTING = 'require_login';

export function isLoginRequired(db: Database.Database): boolean {
  return (db.prepare('SELECT value FROM settings WHERE key = ?').get(SETTING) as { value: string } | undefined)?.value === '1';
}

export function setLoginRequired(db: Database.Database, on: boolean): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(SETTING, on ? '1' : '0');
}

/** What a request reads: one video (its page, its files) or one playlist. */
function sharedTarget(rawPath: string): { kind: 'video' | 'playlist'; id: string } | null {
  const parts = decodeUrlSegments(rawPath.split('?')[0]!.split('/').filter(Boolean));
  if (!parts) return null;
  const [root, section, ...rest] = parts;
  if (root === 'api' && section === 'videos' && (rest.length === 1 || (rest.length === 2 && rest[1] === 'loudness'))) return { kind: 'video', id: rest[0]! };
  if (root === 'api' && section === 'playlists') {
    const [id, ...more] = rest[0] === 'personal' ? rest.slice(1) : rest;
    return id && more.length === 0 ? { kind: 'playlist', id } : null;
  }
  if (root === 'downloads-dearrow' && section && rest.length === 0) return { kind: 'video', id: section };
  if (root !== 'downloads' || !section) return null;
  // <channel>/<Title [id]>/<file>, or the older <channel>/<id>.<ext>.
  const id = rest.length === 2 ? idFromVideoFolder(rest[0]!) : rest.length === 1 ? rest[0]!.split('.')[0] : null;
  return id ? { kind: 'video', id } : null;
}

/**
 * Whether `token` is a share link to exactly what this request reads: that
 * video, that playlist, or a video of the playlist the link is for. A link
 * opens what was shared, never the rest of the library.
 */
export function opensSharedItem(db: Database.Database, rawPath: string, token: unknown): boolean {
  if (typeof token !== 'string' || token.length < 8) return false;
  const target = sharedTarget(rawPath);
  if (!target) return false;
  if (target.kind === 'playlist') {
    const row = db.prepare("SELECT share_token AS t FROM personal_playlists WHERE id = ? AND visibility != 'private'").get(target.id) as { t: string | null } | undefined;
    return safeEqual(token, row?.t);
  }
  const row = db.prepare('SELECT share_token AS t FROM videos WHERE id = ?').get(target.id) as { t: string | null } | undefined;
  if (safeEqual(token, row?.t)) return true;
  return db.prepare(`
    SELECT 1 FROM personal_playlists p JOIN personal_playlist_videos pv ON pv.playlist_id = p.id
    WHERE p.share_token = ? AND p.visibility != 'private' AND pv.video_id = ?
  `).get(token, target.id) !== undefined;
}
