import type Database from 'better-sqlite3';

// "Administration from the local network only": the /api/admin routes refuse
// requests from the internet, whatever the account.

const SETTING = 'admin_local_only';
export const ADMIN_LOCAL_ONLY_MESSAGE = 'Administration is only open from the local network.';

export function isAdminLocalOnly(db: Database.Database): boolean {
  return (db.prepare('SELECT value FROM settings WHERE key = ?').get(SETTING) as { value: string } | undefined)?.value === '1';
}

export function setAdminLocalOnly(db: Database.Database, on: boolean): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(SETTING, on ? '1' : '0');
}
