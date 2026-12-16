import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import type Database from 'better-sqlite3';
import getRoute from '../../server/api/admin/settings/ytdlp.get';
import postRoute from '../../server/api/admin/settings/ytdlp.post';
import { getDataDir } from '../../server/utils/dataDir';
import { latestLogs } from '../../server/utils/downloadLog';
import { getYtdlPath, runProcessAsync, buildSpawnEnv } from '../../server/utils/ytdlp';
import {
  buildConfigLines, deleteCookies, isBotCheck, maskProxy, maxCommentsWithin, normalizeLimitRate, parseCookieFile, proxyProblem,
  saveCookies, setYtdlpOptions, sweepYtdlpRuns, withYtdlpOptions,
} from '../../server/utils/ytdlpOptions';
import { assertInTmp, createTestDb, insertSession, insertUser, mockEvent, sessionCookie } from '../helpers/testDb';

const cookie = (domain: string, name = 'SID', prefix = '') => `${prefix}${domain}\tTRUE\t/\tTRUE\t1893456000\t${name}\tsecret-value`;
const JAR = ['# Netscape HTTP Cookie File', cookie('.youtube.com'), cookie('.youtube.com', 'LOGIN_INFO', '#HttpOnly_'), cookie('.google.com'), cookie('.mybank.com'), cookie('.notyoutube.com')].join('\r\n');

let db: Database.Database;
let admin: string;
const runs = () => path.join(getDataDir(), 'ytdlp-runs');
const jarFile = () => path.join(getDataDir(), 'ytdlp-cookies.txt');
const runFolders = () => (fs.existsSync(runs()) ? fs.readdirSync(runs()) : []);
const save = (body: unknown) => postRoute(mockEvent(admin, { method: 'POST', body })) as Promise<any>;
const read = () => getRoute(mockEvent(admin)) as Promise<any>;

/** A stand-in for yt-dlp at the managed path: prints its arguments and config file. */
function fakeYtdlp(script: string): string {
  const file = path.join(getDataDir(), 'bin', 'yt-dlp');
  assertInTmp(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return file;
}

beforeEach(() => {
  assertInTmp(getDataDir());
  db = createTestDb();
  (globalThis as any).getDb = () => db;
  insertUser(db, { id: 'a', role: 'admin' });
  insertSession(db, { id: 's', userId: 'a' });
  admin = sessionCookie('s');
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  deleteCookies();
  sweepYtdlpRuns();
  fs.rmSync(path.join(getDataDir(), 'bin'), { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('cookies file', () => {
  it('keeps only the YouTube and Google lines, HttpOnly ones included', () => {
    const { lines, youtube } = parseCookieFile(JAR);
    expect(youtube).toBe(2);
    expect(lines).toHaveLength(3);
    expect(lines.join()).not.toMatch(/bank|notyoutube/);
    expect(lines[1]).toMatch(/^#HttpOnly_\.youtube\.com\t/);
  });

  it('is stored for the server user only, and a useless file is refused without touching the stored one', () => {
    expect(saveCookies(JAR)).toBeNull();
    expect(fs.statSync(jarFile()).mode & 0o777).toBe(0o600);
    const before = fs.readFileSync(jarFile(), 'utf8');
    for (const bad of ['', 'SID=abc; LOGIN=1', '[{"domain":".youtube.com"}]', cookie('.google.com')]) expect(saveCookies(bad)).toMatch(/No YouTube cookie/);
    expect(fs.readFileSync(jarFile(), 'utf8')).toBe(before);
  });
});

describe('option values', () => {
  it.each([['5M', '5M'], [' 500k ', '500K'], ['1.5m', '1.5M'], ['', ''], ['5', null], ['0M', null], ['5M --exec x', null]])('speed %j -> %j', (value, expected) => {
    expect(normalizeLimitRate(value)).toBe(expected);
  });

  it('accepts http and socks proxies, refuses anything that could leave the quotes or is no proxy', () => {
    for (const ok of ['http://host:8080', 'socks5://user:p%40ss@10.0.0.2:1080', 'socks5h://host:1']) expect(proxyProblem(ok)).toBeNull();
    for (const bad of ["http://h:1' --exec 'x", 'http://h:1\n--exec x', 'file:///etc/passwd', 'host:8080', 'ftp://h']) expect(proxyProblem(bad)).toBeTruthy();
  });

  it('masks only the password', () => {
    expect(maskProxy('socks5://me:hunter2@h:1080')).toBe('socks5://me:••••@h:1080');
    expect(maskProxy('http://h:8080')).toBe('http://h:8080');
    expect(maskProxy('')).toBe('');
  });

  it('asks for fewer comments when every request waits', () => {
    expect(maxCommentsWithin(600_000, 10_000)).toBe(10_000);
    setYtdlpOptions(db, { sleepRequests: 5 });
    expect(maxCommentsWithin(600_000, 10_000)).toBe(1200);
  });
});

describe('a yt-dlp run', () => {
  it('gets its arguments untouched when nothing is set', () => {
    expect(withYtdlpOptions(['-J', 'u']).args).toEqual(['-J', 'u']);
    expect(runFolders()).toEqual([]);
  });

  it('reads the options from a config file that disappears with the run; secrets are in no argument', async () => {
    saveCookies(JAR);
    setYtdlpOptions(db, { proxy: 'http://me:hunter2@h:8080', limitRate: '5M', sleepInterval: 10, sleepRequests: 1 });
    const bin = fakeYtdlp('echo "ARGS $*"; cat "$2"; echo changed >> "$(dirname "$2")/cookies.txt"');
    const res = await runProcessAsync(await getYtdlPath(), ['-J', 'u'], buildSpawnEnv());
    expect(await getYtdlPath()).toBe(bin);
    const [args, ...config] = res.stdout.trim().split('\n');
    expect(args).toMatch(/^ARGS --config-locations \S+yt-dlp\.conf -J u$/);
    expect(args).not.toContain('hunter2');
    expect(config[0]).toMatch(/^--cookies '.*\/run-\w+\/cookies\.txt'$/);
    expect(config.slice(1)).toEqual(["--proxy 'http://me:hunter2@h:8080'", '--limit-rate 5M', '--sleep-interval 10', '--sleep-requests 1']);
    expect(runFolders()).toEqual([]);
    // yt-dlp rewrites its own copy, never the stored file.
    expect(fs.readFileSync(jarFile(), 'utf8')).not.toContain('changed');
  });

  it('cleans up after a process that cannot start or is killed', async () => {
    setYtdlpOptions(db, { limitRate: '5M' });
    const bin = fakeYtdlp('sleep 30');
    setYtdlpOptions(db, { sleepRequests: 0 });
    await expect(runProcessAsync(bin, ['u'], buildSpawnEnv(), undefined, 50)).rejects.toThrow('Timed out');
    await vi.waitFor(() => expect(runFolders()).toEqual([]));
    fs.chmodSync(bin, 0o644);
    await expect(runProcessAsync(bin, ['u'], buildSpawnEnv())).rejects.toThrow();
    await vi.waitFor(() => expect(runFolders()).toEqual([]));
  });

  it('leaves other programs alone', async () => {
    setYtdlpOptions(db, { limitRate: '5M' });
    const res = await runProcessAsync('/bin/echo', ['hi'], buildSpawnEnv());
    expect(res.stdout).toBe('hi\n');
  });

  it('says what to do when YouTube asks for a sign-in', async () => {
    expect(isBotCheck('ERROR: [youtube] x: Sign in to confirm you’re not a bot. Use --cookies')).toBe(true);
    expect(isBotCheck('ERROR: Sign in to confirm your age')).toBe(false);
    const bin = fakeYtdlp('echo "ERROR: [youtube] x: Sign in to confirm you\'re not a bot." >&2; exit 1');
    await runProcessAsync(bin, ['u'], buildSpawnEnv());
    expect(latestLogs.at(-1)).toMatch(/Add or renew the cookies/);
  });

  it('quotes a cookies path holding a quote', () => {
    expect(buildConfigLines({ proxy: '', limitRate: '', sleepInterval: 0, sleepRequests: 0 }, "/a'b/c")[0]).toBe(`--cookies '/a'"'"'b/c'`);
  });
});

describe('settings routes', () => {
  it('never send a secret back', async () => {
    const saved = await save({ cookies: JAR, proxy: 'http://me:hunter2@h:8080', limitRate: '2m', sleepInterval: 5 });
    expect(saved).toMatchObject({ proxy: 'http://me:••••@h:8080', limitRate: '2M', sleepInterval: 5, sleepRequests: 0, cookies: { configured: true } });
    expect(JSON.stringify([saved, await read()])).not.toMatch(/hunter2|secret-value/);
  });

  it('keep the proxy sent back masked, refuse a masked one that changed, and clear it when empty', async () => {
    await save({ proxy: 'http://me:hunter2@h:8080' });
    await save({ proxy: 'http://me:••••@h:8080', limitRate: '1M' });
    expect(withYtdlpOptionsConfig()).toContain("--proxy 'http://me:hunter2@h:8080'");
    await expect(save({ proxy: 'http://me:••••@evil:8080' })).rejects.toMatchObject({ statusCode: 400 });
    expect((await save({ proxy: '' })).proxy).toBe('');
  });

  it('refuse bad values without changing anything, and delete the cookies on ""', async () => {
    await save({ cookies: JAR });
    for (const bad of [{ limitRate: 'fast' }, { sleepInterval: 301 }, { sleepRequests: 1.5 }, { proxy: 'nope' }, { cookies: 'x', limitRate: '9M' }]) {
      await expect(save(bad)).rejects.toMatchObject({ statusCode: 400 });
    }
    expect(await read()).toMatchObject({ limitRate: '', cookies: { configured: true } });
    expect((await save({ cookies: '' })).cookies).toEqual({ configured: false, savedAt: null });
  });

  it('are for admins only', async () => {
    insertUser(db, { id: 'u', role: 'user' });
    insertSession(db, { id: 'su', userId: 'u' });
    for (const [c, status] of [['', 401], [sessionCookie('su'), 403]] as const) {
      await expect(getRoute(mockEvent(c))).rejects.toMatchObject({ statusCode: status });
      await expect(postRoute(mockEvent(c, { method: 'POST', body: { limitRate: '1M' } }))).rejects.toMatchObject({ statusCode: status });
    }
  });
});

function withYtdlpOptionsConfig(): string {
  const run = withYtdlpOptions([]);
  try { return fs.readFileSync(run.args[1]!, 'utf8'); } finally { run.cleanup(); }
}
