import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import type { AddressInfo } from 'net';
import bcrypt from 'bcryptjs';
import type Database from 'better-sqlite3';
import { createApp, createRouter, eventHandler, toNodeListener } from 'h3';
import loginHandler from '../../server/api/auth/login.post';
import setupHandler from '../../server/api/auth/setup.post';
import setupStatus from '../../server/api/auth/setup-status.get';
import exposure from '../../server/api/admin/exposure.get';
import setLocalOnly from '../../server/api/admin/settings/admin-local-only.post';
import videoVisibility from '../../server/api/admin/videos/[id]/visibility.put';
import channelVisibility from '../../server/api/admin/channels/[id]/visibility.put';
import modules from '../../server/api/settings/modules.get';
import totpStart from '../../server/api/account/totp/start.post';
import requestLimits from '../../server/middleware/0.requestLimits';
import adminLocalOnly from '../../server/middleware/adminLocalOnly';
import { setAdminLocalOnly, isAdminLocalOnly } from '../../server/utils/adminAccess';
import * as auth from '../../server/utils/auth';
import { addressKey, clientScope } from '../../server/utils/clientAddress';
import { MAX_ATTEMPTS_PER_ACCOUNT, resetAllRateLimits } from '../../server/utils/rateLimit';
import { REQUEST_LIMITS, requestKind, resetRequestLimits, takeRequest } from '../../server/utils/requestLimits';
import { isLoginRequired } from '../../server/utils/requireLogin';
import { FAILED_LOGIN_MAX_ROWS, recordSecurityEvent } from '../../server/utils/securityLog';
import { getSetupCode } from '../../server/utils/setupCode';
import { assertInTmp, insertChannel, insertSession, insertUser, insertVideo, mockEvent, sessionCookie } from '../helpers/testDb';

vi.setConfig({ testTimeout: 60_000 });
const { openDatabase } = await vi.importActual<typeof import('../../server/utils/db')>('../../server/utils/db');
const LAN = '192.168.1.20';
const WEB = '203.0.113.7';
let db: Database.Database;
let dir: string;

const from = (ip: string, opts: any = {}, cookie?: string) => {
  const e = mockEvent(cookie, opts);
  e.node.req.socket = { remoteAddress: ip };
  return e;
};
const status = (p: any) => Promise.resolve(p).then(() => 200, (e: any) => e.statusCode);

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yk-exposure-'));
  assertInTmp(dir);
  db = openDatabase(path.join(dir, 'youkeep.db'));
  Object.assign(globalThis, { getDb: () => db, ...auth });
  resetAllRateLimits();
  resetRequestLimits();
  delete process.env.TRUST_PROXY;
});
afterEach(() => {
  delete process.env.TRUST_PROXY;
  vi.restoreAllMocks();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('where a request comes from', () => {
  it.each([
    ['127.0.0.1', 'local'], ['::1', 'local'], [LAN, 'local'], ['::ffff:10.1.2.3', 'local'], ['172.17.0.1', 'local'],
    ['100.100.1.1', 'local'], ['fd00::5', 'local'], ['fe80::1%eth0', 'local'],
    [WEB, 'public'], ['::ffff:203.0.113.7', 'public'], ['2001:4860:4860::8888', 'public'], ['172.32.0.1', 'public'], ['', 'unknown'],
  ])('%s is %s', (ip, scope) => expect(clientScope(from(ip))).toBe(scope));

  it('behind an undeclared proxy nobody counts as local; behind a declared one the visitor does', () => {
    const viaProxy = (ip: string) => from('172.17.0.1', { headers: { 'x-forwarded-for': ip } });
    expect(clientScope(viaProxy(LAN))).toBe('public');
    process.env.TRUST_PROXY = '1';
    expect(clientScope(viaProxy(LAN))).toBe('local');
    expect(clientScope(viaProxy(`${LAN}, ${WEB}`))).toBe('public'); // a forged first entry
  });

  it('counts an IPv6 /64 as one client, however it is written', () => {
    expect(addressKey('2001:db8:1:2:aaaa::1')).toBe(addressKey('2001:0db8:0001:0002:ffff:1:2:3'));
    expect(addressKey('2001:db8:1:2::1')).not.toBe(addressKey('2001:db8:1:3::1'));
    expect(addressKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(addressKey('::ffff:203.0.113.7')).toBe(WEB);
  });
});

describe('request allowance', () => {
  it('sorts requests by cost and leaves static files alone', () => {
    expect(requestKind('/api/videos', false)).toBe('api');
    expect(requestKind('/api/videos', true)).toBe('search');
    expect(requestKind('/api/videos/subtitle-search', false)).toBe('search');
    expect(requestKind('/downloads-music/a/b.m4a', false)).toBe('media');
    expect(requestKind('/watch/abc', false)).toBe('page');
    expect(requestKind('/_nuxt/entry.js', false)).toBeNull();
    expect(requestKind('/icon.svg', false)).toBeNull();
  });

  it('refuses past the burst, then refills with time', () => {
    for (let i = 0; i < REQUEST_LIMITS.search; i++) expect(takeRequest('search', WEB, 1000)).toBe(0);
    expect(takeRequest('search', WEB, 1000)).toBe(1);
    expect(takeRequest('search', '198.51.100.1', 1000)).toBe(0);
    expect(takeRequest('api', WEB, 1000)).toBe(0);
    expect(takeRequest('search', WEB, 2100)).toBe(0);
    expect(takeRequest('search', WEB, 2100)).toBe(1);
  });
});

describe('over HTTP', () => {
  let server: http.Server;
  let base: string;
  beforeAll(async () => {
    const app = createApp();
    app.use(requestLimits);
    app.use(adminLocalOnly);
    app.use(createRouter().get('/api/**', eventHandler(() => 'ok')));
    server = http.createServer(toNodeListener(app));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise((resolve) => server.close(resolve)));
  const get = (p: string, ip: string) => fetch(base + p, { headers: { 'x-forwarded-for': ip } });

  it('limits internet addresses one by one, never the local network', async () => {
    process.env.TRUST_PROXY = '1';
    const burst = async (ip: string) => (await Promise.all(Array.from({ length: REQUEST_LIMITS.search + 5 }, () => get('/api/videos?q=cat', ip)))).map((r) => r.status);
    expect((await burst(WEB)).filter((s) => s === 429).length).toBeGreaterThanOrEqual(4);
    const refused = await get('/api/videos?q=cat', WEB);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await get('/api/videos', WEB)).status).toBe(200);
    expect((await get('/api/videos?q=cat', '198.51.100.9')).status).toBe(200);
    expect(await burst(LAN)).not.toContain(429);
  });

  it('administration from the local network only, however the path is written', async () => {
    process.env.TRUST_PROXY = '1';
    expect((await get('/api/admin/stats', WEB)).status).toBe(200);
    setAdminLocalOnly(db, true);
    for (const p of ['/api/admin/stats', '/API/admin/stats', '/api//admin/stats', '/api/admin/stats/?x=1']) expect((await get(p, WEB)).status, p).toBe(403);
    expect((await get('/api/videos', WEB)).status).toBe(200);
    expect((await get('/api/admin/stats', LAN)).status).toBe(200);
    delete process.env.TRUST_PROXY;
    expect((await get('/api/admin/stats', LAN)).status).toBe(403);
  });
});

describe('one account guessed from many addresses', () => {
  const login = (ip: string, password: string, username = 'alice', cookie?: string) => {
    const e = from(ip, { method: 'POST', body: { username, password } }, cookie);
    return { event: e, result: loginHandler(e) as Promise<any> };
  };
  const attack = async (username = 'alice') => {
    for (let i = 0; i < MAX_ATTEMPTS_PER_ACCOUNT; i++) expect(await status(login(`198.51.100.${i}`, 'guess', username).result)).toBe(401);
  };
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    insertUser(db, { id: 'u1', role: 'user' });
    db.prepare("UPDATE users SET username = 'alice', password_hash = ? WHERE id = 'u1'").run(bcrypt.hashSync('right-password', 4));
  });

  it('closes to new devices, and stays open to the owner\'s device and address', async () => {
    const first = login(LAN, 'right-password');
    await first.result;
    const device = /youkeep_device=[^;]+/.exec([first.event.node.res.headers['set-cookie']].flat().join('\n'))![0];
    await attack();
    expect(await status(login('198.51.100.200', 'right-password').result)).toBe(429);
    expect(await status(login('203.0.113.50', 'right-password', 'alice', device).result)).toBe(200);
    expect(await status(login(LAN, 'right-password').result)).toBe(200);
    expect(await status(login('203.0.113.51', 'right-password', 'alice', 'youkeep_device=forged').result)).toBe(429);
    // Bound to the password: changing it retires every earlier mark.
    db.prepare("UPDATE users SET password_hash = ? WHERE id = 'u1'").run(bcrypt.hashSync('new-password', 4));
    expect(await status(login('203.0.113.52', 'new-password', 'alice', device).result)).toBe(429);
  });

  it('a known device still has only five tries per address', async () => {
    const first = login(LAN, 'right-password');
    await first.result;
    const device = /youkeep_device=[^;]+/.exec([first.event.node.res.headers['set-cookie']].flat().join('\n'))![0];
    for (let i = 0; i < 5; i++) expect(await status(login(WEB, 'guess', 'alice', device).result)).toBe(401);
    expect(await status(login(WEB, 'right-password', 'alice', device).result)).toBe(429);
  });

  it('a name nobody has answers the same way', async () => {
    await attack('nobody');
    expect(await status(login('198.51.100.200', 'x', 'nobody').result)).toBe(429);
  });

  it('logs a locked-out client once, and failures never push out the other events', async () => {
    for (let i = 0; i < 12; i++) await status(login(WEB, 'guess').result);
    const locked = db.prepare("SELECT COUNT(*) AS n FROM security_events WHERE details LIKE '%rate_limited%'").get() as { n: number };
    expect(locked.n).toBe(1);
    recordSecurityEvent(null, 'password_changed', { userId: 'u1' });
    const insert = db.prepare("INSERT INTO security_events (created_at, type) VALUES (1, 'login_failed')");
    db.transaction(() => { for (let i = 0; i < 6000; i++) insert.run(); })();
    recordSecurityEvent(null, 'login_failed', { username: 'x' });
    expect((db.prepare("SELECT COUNT(*) AS n FROM security_events WHERE type = 'login_failed'").get() as any).n).toBe(FAILED_LOGIN_MAX_ROWS);
    expect(db.prepare("SELECT 1 FROM security_events WHERE type = 'password_changed'").get()).toBeDefined();
  });

  it('a stolen session cannot guess the password through the two-factor setup', async () => {
    insertSession(db, { id: 's1', userId: 'u1' });
    const start = (password: string) => status(totpStart(from(WEB, { method: 'POST', body: { password } }, sessionCookie('s1')) as any));
    for (let i = 0; i < 5; i++) expect(await start('guess')).toBe(403);
    expect(await start('right-password')).toBe(429);
  });
});

describe('first-run setup', () => {
  const setup = (ip: string, extra = {}) => setupHandler(from(ip, { method: 'POST', body: { username: 'boss', password: 'first-admin-pw', ...extra } }) as any) as Promise<any>;

  it('from the local network: no code, and visitors must sign in from the start', async () => {
    expect(await setupStatus(from(LAN))).toEqual({ setupRequired: true });
    expect(isLoginRequired(db)).toBe(false);
    await setup(LAN);
    expect(isLoginRequired(db)).toBe(true);
    expect(await setupStatus(from(WEB))).toEqual({ setupRequired: false });
  });

  it('from the internet: only with the code written in the log', async () => {
    expect(await setupStatus(from(WEB))).toEqual({ setupRequired: true, setupCodeRequired: true });
    const code = getSetupCode();
    expect(code).toMatch(/^[0-9A-F]{10}$/);
    await expect(setup(WEB)).rejects.toMatchObject({ statusCode: 403, data: { setupCodeRequired: true } });
    await expect(setup(WEB, { setupCode: '0000000000' })).rejects.toMatchObject({ statusCode: 403 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM users').get()).toEqual({ n: 0 });
    expect(await setup(WEB, { setupCode: ` ${code.toLowerCase()} ` })).toMatchObject({ success: true });
  });
});

describe('settings and share links', () => {
  beforeEach(() => {
    insertUser(db, { id: 'ad', role: 'admin' });
    insertUser(db, { id: 'me', role: 'user' });
    for (const id of ['ad', 'me']) insertSession(db, { id: `s-${id}`, userId: id });
  });
  const as = (id: string, ip: string, opts: any = {}) => from(ip, opts, sessionCookie(`s-${id}`)) as any;

  it('the local-only switch cannot be turned on from outside, and needs an admin', async () => {
    const set = (id: string, ip: string, enabled: boolean) => status(setLocalOnly(as(id, ip, { method: 'POST', body: { enabled } })));
    expect(await set('ad', WEB, true)).toBe(409);
    expect(await set('me', LAN, true)).toBe(403);
    expect(isAdminLocalOnly(db)).toBe(false);
    expect(await set('ad', LAN, true)).toBe(200);
    expect(isAdminLocalOnly(db)).toBe(true);
  });

  it('tells an administrator outside the local network, and nobody else', async () => {
    const closed = async (id: string | null, ip: string) => ((await modules(id ? as(id, ip) : (from(ip) as any))) as any).adminClosed;
    expect(await closed('ad', WEB)).toBeUndefined();
    setAdminLocalOnly(db, true);
    expect([await closed('ad', WEB), await closed('ad', LAN), await closed('me', WEB), await closed(null, WEB)]).toEqual([true, undefined, undefined, undefined]);
  });

  it('reports what is missing', async () => {
    expect(await status(exposure(as('me', LAN)))).toBe(403);
    expect(await exposure(as('ad', LAN))).toEqual({ https: false, proxyTrusted: true, loginRequired: false, adminsWithoutTwoFactor: ['user_ad'], adminLocalOnly: false });
    expect(await exposure(as('ad', '172.17.0.1', { headers: { 'x-forwarded-for': WEB } }))).toMatchObject({ proxyTrusted: false });
  });

  it('restricting a video or its channel ends the links already shared', async () => {
    insertChannel(db, { id: 'c', title: 'C' });
    for (const id of ['a', 'b']) insertVideo(db, { id, channelId: 'c', shareToken: `token-${id}` });
    const token = (id: string) => (db.prepare('SELECT share_token AS t FROM videos WHERE id = ?').get(id) as any).t;
    const put = (handler: any, id: string, visibility: string) => handler(as('ad', LAN, { method: 'PUT', params: { id }, body: { visibility } }));
    await put(videoVisibility, 'a', 'public');
    expect(token('a')).toBe('token-a');
    await put(videoVisibility, 'a', 'private');
    expect([token('a'), token('b')]).toEqual([null, 'token-b']);
    await put(channelVisibility, 'c', 'ultra_private');
    expect(token('b')).toBeNull();
    db.prepare("UPDATE videos SET share_token = 'fresh' WHERE id = 'a'").run();
    await put(videoVisibility, 'a', 'public');
    expect(token('a')).toBe('fresh');
  });
});
