import type Database from 'better-sqlite3';

// "Visitors must sign in": nobody sees public channels without an account.
// Without it, signing out is enough to leave a child account's limits.

const SETTING = 'require_login';

export function isLoginRequired(db: Database.Database): boolean {
  return (db.prepare('SELECT value FROM settings WHERE key = ?').get(SETTING) as { value: string } | undefined)?.value === '1';
}

export function setLoginRequired(db: Database.Database, on: boolean): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(SETTING, on ? '1' : '0');
}

/** A share link someone gave: it keeps working for who has it. */
export function isShareToken(db: Database.Database, token: unknown): boolean {
  if (typeof token !== 'string' || token.length < 8) return false;
  return db.prepare('SELECT 1 FROM videos WHERE share_token = ?').get(token) !== undefined
    || db.prepare("SELECT 1 FROM personal_playlists WHERE share_token = ? AND visibility != 'private'").get(token) !== undefined;
}
