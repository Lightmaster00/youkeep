// Nightly copies of the database, and preparing one for a restore.
import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { Cron } from 'croner';
import { getDataDir } from './dataDir';
import { getDb } from './db';
import { backupStamp, defaultBackupDir, makeStandalone, pendingRestoreFile } from './dbRestore';
import { isDirWritable } from './downloadFolders';
import { notifyBackupFailed } from './notifications';

/**
 * A backup is a complete SQLite file made with SQLite's online backup, so the
 * server keeps running and a copy never holds half a change. It is written
 * under a temporary name and only kept once its integrity is checked. A copy
 * that fails the check is dropped and nothing older is removed, so a damaged
 * database never pushes the good backups out.
 */

export const BACKUP_KEEP_DEFAULT = 7;
export const BACKUP_KEEP_MAX = 90;
/** Databases set aside by a restore, kept on top of the others. */
const KEEP_BEFORE_RESTORE = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
const STARTUP_DELAY_MS = 3 * 60 * 1000;
const NAME_RE = /^youkeep-(before-restore-)?\d{8}-\d{6}\.db$/;
const KEYS = { enabled: 'backup_enabled', keep: 'backup_keep', dir: 'backup_dir', lastError: 'backup_last_error' } as const;

export interface BackupSettings { enabled: boolean; keep: number; dir: string }
export interface BackupFile { name: string; size: number; createdAt: number; beforeRestore: boolean }

function readSetting(db: Database.Database, key: string): string | undefined {
  return (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value;
}

function writeSetting(db: Database.Database, key: string, value: string): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

/** On unless an admin turned them off. `dir` is '' for the data folder's own. */
export function getBackupSettings(db: Database.Database): BackupSettings {
  const keep = Number(readSetting(db, KEYS.keep));
  return {
    enabled: readSetting(db, KEYS.enabled) !== '0',
    keep: Number.isInteger(keep) && keep >= 1 && keep <= BACKUP_KEEP_MAX ? keep : BACKUP_KEEP_DEFAULT,
    dir: readSetting(db, KEYS.dir) ?? '',
  };
}

export function setBackupSettings(db: Database.Database, changes: Partial<BackupSettings>): void {
  if (changes.enabled !== undefined) writeSetting(db, KEYS.enabled, changes.enabled ? '1' : '0');
  if (changes.keep !== undefined) writeSetting(db, KEYS.keep, String(changes.keep));
  if (changes.dir !== undefined) writeSetting(db, KEYS.dir, changes.dir);
}

/** The chosen folder first, then the data folder's own (older copies, restores). */
function backupDirs(db: Database.Database): string[] {
  const { dir } = getBackupSettings(db);
  return [...new Set([dir || defaultBackupDir(getDataDir()), defaultBackupDir(getDataDir())])];
}

function filesIn(dir: string): (BackupFile & { path: string })[] {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names.filter((n) => NAME_RE.test(n)).flatMap((name) => {
    try {
      const stat = fs.lstatSync(path.join(dir, name));
      if (!stat.isFile()) return [];
      return [{ name, path: path.join(dir, name), size: stat.size, createdAt: Math.round(stat.mtimeMs), beforeRestore: name.includes('before-restore') }];
    } catch {
      return [];
    }
  });
}

/** Newest first: the names hold the time. */
function byNewest(a: { name: string }, b: { name: string }): number {
  const time = (name: string) => name.slice(-18);
  return time(b.name).localeCompare(time(a.name));
}

export function listBackups(db: Database.Database): BackupFile[] {
  return backupDirs(db).flatMap(filesIn).sort(byNewest).map(({ path: _path, ...file }) => file);
}

/** The file of a listed backup, or null: a name never reaches another file. */
export function backupPath(db: Database.Database, name: string): string | null {
  if (!NAME_RE.test(name)) return null;
  return backupDirs(db).flatMap(filesIn).find((f) => f.name === name)?.path ?? null;
}

function assertHealthy(file: string): void {
  const db = new Database(file, { readonly: true });
  try {
    const result = db.pragma('quick_check(1)', { simple: true });
    if (result !== 'ok') throw new Error(`the integrity check failed (${String(result).slice(0, 200)})`);
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'").get()) throw new Error('it is not a YouKeep database');
  } finally {
    db.close();
  }
}

/** Copies `source` to `dest`, complete and checked; `dest` does not exist until then. */
async function copyDatabase(source: Database.Database, dest: string, finish: (file: string) => void = () => {}): Promise<void> {
  const tmp = `${dest}.tmp`;
  const clean = () => { for (const suffix of ['', '-wal', '-shm', '-journal']) fs.rmSync(tmp + suffix, { force: true }); };
  clean();
  try {
    // Created first so the copy is never readable by others, even while written.
    fs.closeSync(fs.openSync(tmp, 'w', 0o600));
    await source.backup(tmp);
    makeStandalone(tmp);
    assertHealthy(tmp);
    finish(tmp);
    fs.renameSync(tmp, dest);
  } catch (err) {
    clean();
    throw err;
  }
}

function prune(dir: string, keep: number): void {
  const files = filesIn(dir).sort(byNewest);
  const extra = [
    ...files.filter((f) => !f.beforeRestore).slice(keep),
    ...files.filter((f) => f.beforeRestore).slice(KEEP_BEFORE_RESTORE),
  ];
  for (const file of extra) {
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(file.path + suffix, { force: true });
  }
}

let running: Promise<BackupFile> | null = null;

export function isBackupRunning(): boolean {
  return running !== null;
}

/** Makes one backup now, then removes the oldest ones. One at a time: a second caller shares the first one's. */
export function runBackup(): Promise<BackupFile> {
  running ??= makeBackup().finally(() => { running = null; });
  return running;
}

async function makeBackup(): Promise<BackupFile> {
  const db = getDb();
  const { keep, dir: chosen } = getBackupSettings(db);
  const dir = chosen || defaultBackupDir(getDataDir());
  try {
    if (!chosen) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    // A chosen folder that is missing is an unmounted share: never created.
    if (!isDirWritable(dir)) throw new Error(`the folder ${dir} is missing or not writable`);
    const size = Number(db.pragma('page_count', { simple: true })) * Number(db.pragma('page_size', { simple: true }));
    const disk = await fs.promises.statfs(dir);
    if (disk.bavail * disk.bsize < size * 1.2) throw new Error(`not enough free space in ${dir}`);
    const name = `youkeep-${backupStamp()}.db`;
    await copyDatabase(db, path.join(dir, name));
    prune(dir, keep);
    writeSetting(db, KEYS.lastError, '');
    console.log(`[backup] Database saved as ${path.join(dir, name)}.`);
    return listBackups(db).find((f) => f.name === name)!;
  } catch (err) {
    const reason = (err as Error)?.message || String(err);
    // The server stopping closes the database under a running copy: no alert.
    if (db.open) {
      console.error(`[backup] The database was not saved: ${reason}`);
      writeSetting(db, KEYS.lastError, `${new Date().toISOString()} ${reason}`.slice(0, 500));
      notifyBackupFailed(reason);
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Restore
// ---------------------------------------------------------------------------

/** When a restore waits for the next start: when it was prepared. */
export function pendingRestoreSince(): number | null {
  try {
    return Math.round(fs.statSync(pendingRestoreFile(getDataDir())).mtimeMs);
  } catch {
    return null;
  }
}

/**
 * Prepares a backup for the next start (applyPendingRestore). Sign-ins are
 * left out of the copy: one ended since the backup must not come back.
 */
export async function prepareRestore(file: string): Promise<void> {
  const source = new Database(file, { fileMustExist: true });
  try {
    await copyDatabase(source, pendingRestoreFile(getDataDir()), (copy) => {
      const db = new Database(copy);
      try {
        db.prepare('DELETE FROM sessions').run();
      } finally {
        db.close();
      }
    });
  } finally {
    source.close();
  }
}

export function cancelRestore(): void {
  fs.rmSync(pendingRestoreFile(getDataDir()), { force: true });
}

// ---------------------------------------------------------------------------
// Schedule and settings screen
// ---------------------------------------------------------------------------

function runScheduled(): void {
  if (!getBackupSettings(getDb()).enabled) return;
  runBackup().catch(() => { /* logged and notified by makeBackup */ });
}

/** True when the newest automatic copy is over a day old (the server was off at night), or none exists. */
export function isBackupOverdue(db: Database.Database, now = Date.now()): boolean {
  const newest = listBackups(db).find((f) => !f.beforeRestore);
  return !newest || now - newest.createdAt > DAY_MS;
}

/** Every night at 2:10, and shortly after a start when the last one is old. Returns how to stop. */
export function startBackupScheduler(): () => void {
  const job = new Cron('10 2 * * *', { protect: true, catch: (err: unknown) => console.error('[backup] The scheduled backup failed:', err) }, runScheduled);
  const timer = setTimeout(() => {
    try {
      if (isBackupOverdue(getDb())) runScheduled();
    } catch (err) {
      console.error('[backup] The startup check failed:', err);
    }
  }, STARTUP_DELAY_MS);
  timer.unref?.();
  return () => {
    job.stop();
    clearTimeout(timer);
  };
}

export function describeBackups(db: Database.Database) {
  return {
    settings: getBackupSettings(db),
    defaultDir: defaultBackupDir(getDataDir()),
    backups: listBackups(db),
    running: isBackupRunning(),
    lastError: readSetting(db, KEYS.lastError) || null,
    restorePreparedAt: pendingRestoreSince(),
  };
}
