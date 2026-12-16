// Replacing the database by a backup chosen in the settings, at the next start.
import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';

/**
 * A running server never swaps its own database: the settings page only
 * prepares a checked copy (youkeep.db.restore, see dbBackup.ts), and the next
 * start puts it in place before anything opens the database. The replaced
 * database is kept in the backups folder, so a restore can be undone.
 */

export function pendingRestoreFile(dataDir: string): string {
  return path.join(dataDir, 'youkeep.db.restore');
}

export function defaultBackupDir(dataDir: string): string {
  return path.join(dataDir, 'backups');
}

/** "20261216-021000", local time, as used in backup file names. */
export function backupStamp(date = new Date()): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`;
}

/** Makes a database file complete on its own, without -wal and -shm companions. */
export function makeStandalone(file: string): void {
  const db = new Database(file);
  try {
    db.pragma('journal_mode = DELETE');
  } finally {
    db.close();
  }
}

/**
 * Puts a prepared restore in place. Returns the file the previous database
 * was kept in, or null when nothing was pending. Safe to run again after an
 * interruption: the prepared copy is moved last, in one rename.
 */
export function applyPendingRestore(dataDir: string): string | null {
  const pending = pendingRestoreFile(dataDir);
  if (!fs.existsSync(pending)) return null;
  const live = path.join(dataDir, 'youkeep.db');
  const dir = defaultBackupDir(dataDir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const kept = path.join(dir, `youkeep-before-restore-${backupStamp()}.db`);
  // With its -wal and -shm files: they hold the last changes after a crash,
  // and would corrupt the restored database if they stayed next to it.
  for (const suffix of ['', '-wal', '-shm']) {
    if (fs.existsSync(live + suffix)) fs.renameSync(live + suffix, kept + suffix);
  }
  fs.renameSync(pending, live);
  if (fs.existsSync(kept)) fs.chmodSync(kept, 0o600);
  console.log(`[backup] Database restored. The previous one was kept as ${kept}.`);
  try {
    if (fs.existsSync(kept)) makeStandalone(kept);
  } catch (err) {
    // A damaged database may be why it was replaced: it stays as it is.
    console.warn('[backup] The previous database could not be checked:', (err as Error)?.message ?? err);
  }
  return kept;
}
