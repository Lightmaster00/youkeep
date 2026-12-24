import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import bcrypt from 'bcryptjs';
import type Database from 'better-sqlite3';
import serverInfo from '../../server/api/server.get';
import login from '../../server/api/auth/login.post';
import loginTotp from '../../server/api/auth/login/totp.post';
import logout from '../../server/api/auth/logout.post';
import me from '../../server/api/auth/me.get';
import pair from '../../server/api/auth/device/pair.post';
import startPair from '../../server/api/account/devices/pair.post';
import listDevicesRoute from '../../server/api/account/devices/index.get';
import removeDeviceRoute from '../../server/api/account/devices/[id].delete';
import listTokens from '../../server/api/account/tokens/index.get';
import createToken from '../../server/api/account/tokens/index.post';
import revokeToken from '../../server/api/account/tokens/[id].delete';
import adminRoute from '../../server/api/admin/settings/app-only.get';
import shareLink from '../../server/api/videos/[id]/share-link.get';
import password from '../../server/api/account/password.put';
import appOnly from '../../server/api/admin/settings/app-only.post';
import childLimits from '../../server/middleware/childLimits';
import requireLoginGate from '../../server/middleware/requireLogin';
import { hashApiToken } from '../../server/utils/apiTokens';
import * as auth from '../../server/utils/auth';
import { DEVICE_IDLE_MS, MAX_DEVICES_PER_USER, PAIRING_TTL_MS, connectDevice, listDevices, redeemPairing, startPairing } from '../../server/utils/devices';
import { resetAllRateLimits } from '../../server/utils/rateLimit';
import { isLoginRequired } from '../../server/utils/requireLogin';
import { encryptTotpSecret, generateTotpSecret, totpAt } from '../../server/utils/totp';
import { pairingLink } from '../../shared/mobileApi';
import { assertInTmp, insertApiToken, insertSession, insertUser, mockEvent, sessionCookie } from '../helpers/testDb';

vi.setConfig({ testTimeout: 30_000 });
const { openDatabase } = await vi.importActual<typeof import('../../server/utils/db')>('../../server/utils/db');
const PHONE = { name: 'Pixel 9', platform: 'android' };
let db: Database.Database;
let dir: string;

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yk-devices-'));
  assertInTmp(dir);
  db = openDatabase(path.join(dir, 'youkeep.db'));
  Object.assign(globalThis, { getDb: () => db, ...auth });
  resetAllRateLimits();
  for (const [id, role] of [['boss', 'admin'], ['ann', 'user'], ['kid', 'user']] as const) {
    insertUser(db, { id, role });
    insertSession(db, { id: `s-${id}`, userId: id });
    db.prepare('UPDATE users SET username = ?, password_hash = ? WHERE id = ?').run(id, bcrypt.hashSync('right-password', 4), id);
  }
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const event = (opts: any = {}) => mockEvent(opts.sid && sessionCookie(opts.sid), { method: opts.body === undefined ? 'GET' : 'POST', ...opts, headers: opts.token ? { authorization: `Bearer ${opts.token}` } : {} }) as any;
const status = (p: any) => Promise.resolve(p).then(() => 200, (e: any) => e.statusCode);
const signIn = (username: string, extra: object = {}) => login(event({ body: { username, password: 'right-password', device: PHONE, ...extra } })) as Promise<any>;

describe('signing in from a phone', () => {
  it('the server introduces itself without an account, even when visitors must sign in', async () => {
    expect(await serverInfo(event())).toEqual({ app: 'youkeep', apiVersion: 1, features: ['deviceLogin', 'devicePairing', 'tvLink', 'mediaLinks', 'tvLinkApp'] });
    db.prepare("INSERT INTO settings (key, value) VALUES ('require_login', '1')").run();
    await (requireLoginGate as any)(event({ path: '/api/server' }));
    await expect((requireLoginGate as any)(event({ path: '/api/servers' }))).rejects.toMatchObject({ statusCode: 401 });
  });

  it('gives a token, no cookie, and the token opens the account', async () => {
    const e = event({ body: { username: 'ann', password: 'right-password', device: PHONE } });
    const r: any = await login(e);
    expect(r).toEqual({
      success: true, token: expect.stringMatching(/^yk_/),
      user: { id: 'ann', username: 'ann', role: 'user', mustChangePassword: false, totpEnabled: false, totpSetupRequired: false, child: null },
    });
    expect(e.node.res.headers['set-cookie']).toBeUndefined();
    expect(((await me(event({ token: r.token }))) as any).user).toMatchObject({ id: 'ann', via: 'token', deviceId: expect.any(String) });
    expect(((await listDevicesRoute(event({ sid: 's-ann' }))) as any).devices).toEqual([{ id: expect.any(String), name: 'Pixel 9', platform: 'android', createdAt: expect.any(Number), lastUsedAt: expect.any(Number) }]);
    expect(((await listTokens(event({ sid: 's-ann' }))) as any).tokens).toEqual([]);
  });

  it('a browser still gets its cookie and no token', async () => {
    const e = event({ body: { username: 'ann', password: 'right-password' } });
    const r: any = await login(e);
    expect(r.token).toBeUndefined();
    expect([e.node.res.headers['set-cookie']].flat().join()).toContain('youkeep_session=');
  });

  it.each([[{}], [null], ['Pixel'], [{ name: '', platform: 'android' }], [{ name: 'x', platform: 'windows' }], [{ name: 5, platform: 'ios' }]])('refuses a device described as %j', async (device) => {
    expect(await status(signIn('ann', { device }))).toBe(400);
    expect(listDevices(db, 'ann')).toEqual([]);
  });

  it('needs the two-factor code when it is on', async () => {
    const secret = generateTotpSecret();
    db.prepare("UPDATE users SET totp_enabled = 1, totp_secret_enc = ? WHERE id = 'ann'").run(encryptTotpSecret(secret));
    const first = await signIn('ann');
    expect(first).toMatchObject({ totpRequired: true, challenge: expect.any(String) });
    expect(first.token).toBeUndefined();
    const step = (code: string) => loginTotp(event({ body: { challenge: first.challenge, code, device: PHONE } })) as Promise<any>;
    expect(await status(step('000000'))).toBe(401);
    expect(await step(totpAt(secret, Date.now()))).toMatchObject({ success: true, token: expect.stringMatching(/^yk_/), user: { totpEnabled: true } });
  });

  it('sends an account with a temporary password to the site first', async () => {
    db.prepare("UPDATE users SET must_change_password = 1 WHERE id = 'ann'").run();
    await expect(signIn('ann')).rejects.toMatchObject({ statusCode: 403, data: { reason: 'passwordChange' } });
    db.prepare("UPDATE users SET must_change_password = 0 WHERE id = 'ann'").run();
    db.prepare("INSERT INTO settings (key, value) VALUES ('force_totp', '1') ON CONFLICT(key) DO UPDATE SET value = '1'").run();
    await expect(signIn('ann')).rejects.toMatchObject({ statusCode: 403, data: { reason: 'twoFactorSetup' } });
    expect(listDevices(db, 'ann')).toEqual([]);
  });
});

describe('QR code', () => {
  const redeem = (code: unknown) => pair(event({ body: { code, device: PHONE } })) as Promise<any>;

  it('connects the phone to the account that shows it, once', async () => {
    const { code, expiresAt }: any = await startPair(event({ sid: 's-ann', body: {} }));
    expect(expiresAt - Date.now()).toBeGreaterThan(PAIRING_TTL_MS - 5000);
    expect(pairingLink('https://tv.example.org', code)).toBe(`youkeep://pair?server=https%3A%2F%2Ftv.example.org&code=${code}`);
    expect(await redeem(code)).toMatchObject({ token: expect.stringMatching(/^yk_/), user: { id: 'ann' } });
    expect(await status(redeem(code))).toBe(401);
  });

  it('expires, and a newer code replaces the older one', () => {
    const old = startPairing('ann', 0).code;
    const fresh = startPairing('ann', 1000).code;
    expect(redeemPairing(old, 1001)).toBeNull();
    expect(redeemPairing(fresh, 1000 + PAIRING_TTL_MS)).toBeNull();
    expect(redeemPairing(startPairing('ann', 0).code, PAIRING_TTL_MS - 1)).toBe('ann');
  });

  it('guessing locks the address', async () => {
    for (let i = 0; i < 5; i++) expect(await status(redeem('nope'))).toBe(401);
    expect(await status(redeem(startPairing('ann').code))).toBe(429);
  });

  it('is shown only to a signed-in browser, with a fresh code when two-factor is on', async () => {
    expect(await status(startPair(event({ body: {} })))).toBe(401);
    expect(await status(startPair(event({ token: (await signIn('ann')).token, body: {} })))).toBe(403);
    db.prepare("UPDATE users SET totp_enabled = 1 WHERE id = 'ann'").run();
    expect(await status(startPair(event({ sid: 's-ann', body: {} })))).toBe(403);
    db.prepare("UPDATE sessions SET totp_verified_at = ? WHERE id = 's-ann'").run(Date.now());
    expect(await status(startPair(event({ sid: 's-ann', body: {} })))).toBe(200);
  });
});

describe('what a connected phone may do', () => {
  it('never administration or credentials, even for an administrator', async () => {
    const { token } = await signIn('boss');
    expect(await status(adminRoute(event({ sid: 's-boss' })))).toBe(200);
    expect(await status(adminRoute(event({ token })))).toBe(403);
    expect(await status(shareLink(event({ token, params: { id: 'abc' } })))).toBe(403);
    expect(await status(createToken(event({ token, body: { name: 'x' } })))).toBe(403);
    expect(await status(listDevicesRoute(event({ token })))).toBe(403);
    expect(await status(password(event({ token, body: { currentPassword: 'right-password', password: 'another-password' } })))).toBe(403);
  });

  it('stays connected while used, ends after 90 days unused', async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
    const { token } = connectDevice(db, 'ann', PHONE as any);
    const open = async () => ((await me(event({ token }))) as any).user?.id;
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(DEVICE_IDLE_MS - 1000);
      expect(await open()).toBe('ann');
    }
    vi.advanceTimersByTime(DEVICE_IDLE_MS + 1);
    expect(await open()).toBeUndefined();
  });

  it('is cut off by removal, sign-out and a password change', async () => {
    const tokens = [(await signIn('ann')).token, (await signIn('ann')).token, (await signIn('ann')).token];
    const open = () => Promise.all(tokens.map(async (token) => !!((await me(event({ token }))) as any).user));
    const id = ((await me(event({ token: tokens[0] }))) as any).user.deviceId;
    expect(await status(removeDeviceRoute(event({ sid: 's-kid', method: 'DELETE', params: { id } })))).toBe(404);
    expect(await status(revokeToken(event({ sid: 's-ann', method: 'DELETE', params: { id } })))).toBe(404);
    expect(await status(removeDeviceRoute(event({ sid: 's-ann', method: 'DELETE', params: { id } })))).toBe(200);
    expect(await open()).toEqual([false, true, true]);
    await logout(event({ token: tokens[1], body: {} }));
    expect(await open()).toEqual([false, false, true]);
    await password(event({ sid: 's-ann', method: 'PUT', body: { currentPassword: 'right-password', password: 'another-password' } }));
    expect(await open()).toEqual([false, false, false]);
  });

  it('keeps the most recently used phones, and never drops the new one', () => {
    for (let i = 0; i < MAX_DEVICES_PER_USER + 3; i++) {
      const { id } = connectDevice(db, 'ann', { name: `phone ${i}`, platform: 'ios' });
      db.prepare('UPDATE api_tokens SET created_at = ? WHERE id = ?').run(i, id);
    }
    const names = listDevices(db, 'ann').map((d) => d.name);
    expect(names).toHaveLength(MAX_DEVICES_PER_USER);
    expect(names[0]).toBe(`phone ${MAX_DEVICES_PER_USER + 2}`);
    expect(names).not.toContain('phone 0');
  });

  it('a child account connects, and loses playback when its time is over', async () => {
    db.prepare("UPDATE users SET child_rules = ? WHERE id = 'kid'").run(JSON.stringify({ music: true, podcasts: false, dailyMinutes: 1, from: null, to: null }));
    const { token, user } = await signIn('kid');
    expect(user.child).toMatchObject({ music: true, dailyMinutes: 1 });
    const play = () => status((childLimits as any)(event({ token, path: '/downloads-music/a/b.m4a' })));
    expect(await play()).toBe(200);
    const now = new Date();
    const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    db.prepare("INSERT INTO child_screen_time (user_id, day, seconds, updated_at) VALUES ('kid', ?, 60, ?)").run(day, Date.now());
    expect(await play()).toBe(403);
  });
});

describe('site and app only', () => {
  it('turns hand-made tokens off, keeps phones and the site, and closes the door to visitors', async () => {
    const { token: phone } = await signIn('ann');
    const script = 'yk_script-token-for-tests';
    insertApiToken(db, { id: 'tk', userId: 'ann', tokenHash: hashApiToken(script) });
    const open = (token: string) => status(me(event({ token })));
    expect([await open(script), await open(phone)]).toEqual([200, 200]);
    const set = (sid: string, enabled: boolean) => appOnly(event({ sid, body: { enabled } })) as Promise<any>;
    expect(await status(set('s-ann', true))).toBe(403);
    expect(await set('s-boss', true)).toEqual({ enabled: true, loginRequired: true });
    expect([await open(script), await open(phone)]).toEqual([403, 200]);
    expect(await status(createToken(event({ sid: 's-ann', body: { name: 'x' } })))).toBe(403);
    expect(isLoginRequired(db)).toBe(true);
    expect(await set('s-boss', false)).toEqual({ enabled: false, loginRequired: true });
    expect(await open(script)).toBe(200);
  });
});
