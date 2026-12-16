import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import listRoute from '../../server/api/admin/backups/index.get';
import runRoute from '../../server/api/admin/backups/index.post';
import settingsRoute from '../../server/api/admin/backups/settings.post';
import restoreRoute from '../../server/api/admin/backups/restore.post';
import cancelRoute from '../../server/api/admin/backups/restore.delete';
import downloadRoute from '../../server/api/admin/backups/[name].get';
import { getDataDir } from '../../server/utils/dataDir';
import { backupPath, describeBackups, isBackupOverdue, listBackups, prepareRestore, runBackup, setBackupSettings } from '../../server/utils/dbBackup';
import { applyPendingRestore, defaultBackupDir, pendingRestoreFile } from '../../server/utils/dbRestore';
import { resetNotificationState } from '../../server/utils/notifications';
import { assertInTmp, insertChannel, insertSession, insertUser, mockEvent, sessionCookie } from '../helpers/testDb';

const { openDatabase } = await vi.importActual<typeof import('../../server/utils/db')>('../../server/utils/db');

let db: Database.Database;
let data: string;
let other: string;
let admin: string;
const live = () => path.join(data, 'youkeep.db');
const dir = () => defaultBackupDir(data);
const touch = (folder: string, name: string) => fs.writeFileSync(path.join(folder, name), 'old');
const channels = (file: string) => {
  const copy = new Database(file, { readonly: true });
  try { return (copy.prepare('SELECT id FROM channels ORDER BY id').all() as { id: string }[]).map((r) => r.id); } finally { copy.close(); }
};

beforeEach(() => {
  data = getDataDir();
  assertInTmp(data);
  fs.rmSync(data, { recursive: true, force: true });
  fs.mkdirSync(data, { recursive: true });
  other = fs.mkdtempSync(path.join(os.tmpdir(), 'yk-backup-'));
  db = openDatabase(live());
  (globalThis as any).getDb = () => db;
  insertUser(db, { id: 'a', role: 'admin' });
  insertSession(db, { id: 's', userId: 'a' });
  admin = sessionCookie('s');
  insertChannel(db, { id: 'c1', title: 'One' });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  if (db.open) db.close();
  resetNotificationState();
  vi.restoreAllMocks();
  fs.rmSync(other, { recursive: true, force: true });
});

describe('making a backup', () => {
  it('is a complete private file on its own, made while the database is in use', async () => {
    const running = runBackup();
    insertChannel(db, { id: 'c2', title: 'Written meanwhile' });
    const file = await running;
    expect(file.name).toMatch(/^youkeep-\d{8}-\d{6}\.db$/);
    expect(fs.readdirSync(dir())).toEqual([file.name]); // no -wal, no .tmp
    expect(fs.statSync(path.join(dir(), file.name)).mode & 0o777).toBe(0o600);
    expect(channels(path.join(dir(), file.name))).toContain('c1');
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
  });

  it('two callers at once share one backup', async () => {
    const [a, b] = await Promise.all([runBackup(), runBackup()]);
    expect(a).toEqual(b);
    expect(listBackups(db)).toHaveLength(1);
  });

  it('keeps the newest N, three databases replaced by a restore, and files it did not make', async () => {
    fs.mkdirSync(dir());
    for (let i = 1; i <= 5; i++) {
      touch(dir(), `youkeep-2020010${i}-020000.db`);
      touch(dir(), `youkeep-before-restore-2020010${i}-030000.db`);
    }
    touch(dir(), 'my-own-copy.db');
    setBackupSettings(db, { keep: 3 });
    const made = await runBackup();
    expect(fs.readdirSync(dir()).sort()).toEqual([
      'my-own-copy.db', made.name, 'youkeep-20200104-020000.db', 'youkeep-20200105-020000.db',
      'youkeep-before-restore-20200103-030000.db', 'youkeep-before-restore-20200104-030000.db', 'youkeep-before-restore-20200105-030000.db',
    ].sort());
    expect(listBackups(db)[0]!.name).toBe(made.name);
  });

  it('a folder that disappeared is reported, never created, and removes nothing', async () => {
    const gone = path.join(other, 'share');
    fs.mkdirSync(dir());
    touch(dir(), 'youkeep-20200101-020000.db');
    setBackupSettings(db, { dir: gone, keep: 1 });
    await expect(runBackup()).rejects.toThrow('missing or not writable');
    expect(fs.existsSync(gone)).toBe(false);
    expect(describeBackups(db).lastError).toMatch(/missing or not writable/);
    expect(listBackups(db)).toHaveLength(1);
    setBackupSettings(db, { dir: other });
    await runBackup();
    expect(describeBackups(db).lastError).toBeNull();
    expect(fs.readdirSync(other)).toHaveLength(1);
  });

  it('a damaged copy is dropped and pushes no older backup out', async () => {
    fs.mkdirSync(dir());
    touch(dir(), 'youkeep-20200101-020000.db');
    setBackupSettings(db, { keep: 1 });
    const broken = { ...db, open: true, prepare: db.prepare.bind(db), pragma: db.pragma.bind(db), backup: async (to: string) => { fs.writeFileSync(to, 'not a database, just some text that is long enough'.repeat(20)); } };
    (globalThis as any).getDb = () => broken;
    await expect(runBackup()).rejects.toThrow();
    expect(fs.readdirSync(dir())).toEqual(['youkeep-20200101-020000.db']);
  });

  it('the server closing the database meanwhile leaves no partial file', async () => {
    for (let i = 0; i < 3000; i++) insertChannel(db, { id: `x${i}`, title: 'x'.repeat(500) });
    const running = runBackup();
    running.catch(() => {});
    db.close();
    await expect(running).rejects.toThrow();
    expect(fs.existsSync(dir()) ? fs.readdirSync(dir()) : []).toEqual([]);
  });

  it('is overdue with no copy or one over a day old', async () => {
    expect(isBackupOverdue(db)).toBe(true);
    await runBackup();
    expect(isBackupOverdue(db)).toBe(false);
    expect(isBackupOverdue(db, Date.now() + 25 * 3600_000)).toBe(true);
  });
});

describe('restoring', () => {
  it('changes nothing until the next start, then swaps the databases and keeps the old one', async () => {
    const backup = await runBackup();
    insertChannel(db, { id: 'later', title: 'After the backup' });
    await prepareRestore(backupPath(db, backup.name)!);
    expect(db.prepare('SELECT COUNT(*) n FROM channels').get()).toEqual({ n: 2 });

    // As after a crash: the last change is still in the -wal file.
    const crashed = path.join(other, 'crash');
    fs.mkdirSync(crashed);
    for (const f of fs.readdirSync(data)) if (f.startsWith('youkeep.db')) fs.copyFileSync(path.join(data, f), path.join(crashed, f));
    expect(fs.statSync(path.join(crashed, 'youkeep.db-wal')).size).toBeGreaterThan(0);

    const kept = applyPendingRestore(crashed)!;
    expect(channels(path.join(crashed, 'youkeep.db'))).toEqual(['c1']);
    expect(channels(kept)).toEqual(['c1', 'later']);
    expect(fs.statSync(kept).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(crashed).sort()).toEqual(['backups', 'youkeep.db']);
    expect(fs.readdirSync(path.dirname(kept))).toEqual([path.basename(kept)]);

    const restored = openDatabase(path.join(crashed, 'youkeep.db'));
    expect(restored.prepare('SELECT COUNT(*) n FROM users').get()).toEqual({ n: 1 });
    expect(restored.prepare('SELECT COUNT(*) n FROM sessions').get()).toEqual({ n: 0 });
    restored.close();
    expect(applyPendingRestore(crashed)).toBeNull();
  });

  it('finishes after being interrupted between the two moves', async () => {
    const backup = await runBackup();
    await prepareRestore(backupPath(db, backup.name)!);
    const half = path.join(other, 'half');
    fs.mkdirSync(half);
    fs.copyFileSync(pendingRestoreFile(data), pendingRestoreFile(half));
    applyPendingRestore(half);
    expect(channels(path.join(half, 'youkeep.db'))).toEqual(['c1']);
  });

  it('a damaged backup is refused and prepares nothing', async () => {
    fs.mkdirSync(dir());
    touch(dir(), 'youkeep-20200101-020000.db');
    await expect(restoreRoute(mockEvent(admin, { method: 'POST', body: { name: 'youkeep-20200101-020000.db' } }))).rejects.toMatchObject({ statusCode: 422 });
    expect(describeBackups(db).restorePreparedAt).toBeNull();
    expect(fs.existsSync(pendingRestoreFile(data))).toBe(false);
  });
});

describe('routes', () => {
  const post = (route: any, body: unknown, cookie = admin) => route(mockEvent(cookie, { method: 'POST', body })) as Promise<any>;

  it('back up, prepare a restore, cancel it, and leave a trace', async () => {
    const { backups } = await post(runRoute, undefined);
    expect(backups).toHaveLength(1);
    expect((await post(restoreRoute, { name: backups[0].name })).restorePreparedAt).toBeGreaterThan(0);
    expect((await cancelRoute(mockEvent(admin, { method: 'DELETE' })) as any).restorePreparedAt).toBeNull();
    expect(db.prepare('SELECT type FROM security_events').all()).toEqual([{ type: 'backup_restore_prepared' }]);
  });

  it('a name never reaches another file', async () => {
    fs.mkdirSync(dir());
    touch(data, 'youkeep-20200101-020000.db');
    fs.symlinkSync(live(), path.join(dir(), 'youkeep-20200102-020000.db'));
    for (const name of ['../youkeep.db', '../youkeep-20200101-020000.db', 'youkeep-20200101-020000.db', 'youkeep-20200102-020000.db', '']) {
      expect(backupPath(db, name)).toBeNull();
      await expect(downloadRoute(mockEvent(admin, { params: { name } }))).rejects.toMatchObject({ statusCode: 404 });
    }
  });

  it('refuse bad settings', async () => {
    for (const body of [{ keep: 0 }, { keep: 91 }, { dir: 'relative' }, { dir: '/a/../b' }, { dir: path.join(other, 'missing') }, { enabled: 'yes' }]) {
      await expect(post(settingsRoute, body)).rejects.toMatchObject({ statusCode: 400 });
    }
    expect((await post(settingsRoute, { enabled: false, keep: 2, dir: `${other}/` })).settings).toEqual({ enabled: false, keep: 2, dir: other });
    expect((await post(settingsRoute, { dir: '' })).settings.dir).toBe('');
  });

  it('are for admins only', async () => {
    insertUser(db, { id: 'u', role: 'user' });
    insertSession(db, { id: 'su', userId: 'u' });
    for (const [c, statusCode] of [['', 401], [sessionCookie('su'), 403]] as const) {
      for (const route of [listRoute, runRoute, settingsRoute, restoreRoute, cancelRoute, downloadRoute]) {
        await expect((route as any)(mockEvent(c, { method: 'POST', body: {}, params: { name: 'x' } }))).rejects.toMatchObject({ statusCode });
      }
    }
  });
});
