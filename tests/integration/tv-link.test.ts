import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import bcrypt from 'bcryptjs';
import type Database from 'better-sqlite3';
import start from '../../server/api/auth/tv/start.post';
import poll from '../../server/api/auth/tv/poll.post';
import describeRoute from '../../server/api/account/tv-link/index.get';
import answer from '../../server/api/account/tv-link/index.post';
import me from '../../server/api/auth/me.get';
import listDevicesRoute from '../../server/api/account/devices/index.get';
import requireLoginGate from '../../server/middleware/requireLogin';
import * as auth from '../../server/utils/auth';
import { resetAllRateLimits } from '../../server/utils/rateLimit';
import { TV_LINK_TTL_MS, clearTvLinks, startTvLink } from '../../server/utils/tvLink';
import { formatTvCode, normalizeTvCode, platformLabel } from '../../shared/mobileApi';
import { assertInTmp, insertSession, insertUser, mockEvent, sessionCookie } from '../helpers/testDb';

vi.setConfig({ testTimeout: 30_000 });
const { openDatabase } = await vi.importActual<typeof import('../../server/utils/db')>('../../server/utils/db');
const TV = { name: 'Salon', platform: 'android-tv' };
let db: Database.Database;
let dir: string;

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yk-tv-'));
  assertInTmp(dir);
  db = openDatabase(path.join(dir, 'youkeep.db'));
  Object.assign(globalThis, { getDb: () => db, ...auth });
  resetAllRateLimits();
  clearTvLinks();
  for (const [id, role] of [['boss', 'admin'], ['ann', 'user']] as const) {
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
const login = async () => (await import('../../server/api/auth/login.post')).default;
/** The mobile app on a phone, signed in as [user]: its device token. */
const phoneOf = async (user: string, platform = 'android') =>
  ((await (await login())(event({ body: { username: user, password: 'right-password', device: { name: `Phone of ${user}`, platform } } }))) as any).token as string;
const begin = () => start(event({ body: { device: TV } })) as Promise<any>;
const ask = (deviceCode: string) => {
  const e = event({ body: { deviceCode } });
  return Promise.resolve(poll(e)).then((r: any) => ({ status: e.node.res.statusCode ?? 200, body: r }), (err: any) => ({ status: err.statusCode, body: null }));
};

describe('connecting a TV with a code', () => {
  it('the TV gets a short code to show and a secret to keep', async () => {
    const link = await begin();
    expect(link).toEqual({ userCode: expect.stringMatching(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/), deviceCode: expect.any(String), expiresAt: expect.any(Number), interval: 5, page: '/tv' });
    expect(link.deviceCode.length).toBeGreaterThanOrEqual(40);
    // Both routes work before anyone signs in, also when visitors must sign in.
    db.prepare("INSERT INTO settings (key, value) VALUES ('require_login', '1')").run();
    await (requireLoginGate as any)(event({ path: '/api/auth/tv/start' }));
    await (requireLoginGate as any)(event({ path: '/api/auth/tv/poll' }));
  });

  it('waits, then gets its own device token once the mobile app says yes', async () => {
    const ann = await phoneOf('ann');
    const link = await begin();
    expect(await ask(link.deviceCode)).toEqual({ status: 202, body: { pending: true } });

    // The app shows which TV asks, from the code typed in any form.
    const typed = link.userCode.toLowerCase().replace('-', ' ');
    expect(await describeRoute(event({ token: ann, path: `/api/account/tv-link?code=${encodeURIComponent(typed)}` }))).toEqual({ device: TV, expiresAt: link.expiresAt });
    expect(await answer(event({ token: ann, body: { code: typed, approve: true } }))).toEqual({ success: true, device: TV });

    const done = await ask(link.deviceCode);
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ success: true, token: expect.stringMatching(/^yk_/), user: { id: 'ann' } });
    expect(((await me(event({ token: done.body.token }))) as any).user).toMatchObject({ id: 'ann', deviceId: expect.any(String) });
    expect(((await listDevicesRoute(event({ sid: 's-ann' }))) as any).devices).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Salon', platform: 'android-tv' })]));

    // Used up: the secret gets nothing more, and the code names nothing.
    expect((await ask(link.deviceCode)).status).toBe(410);
    expect(await status(describeRoute(event({ token: ann, path: `/api/account/tv-link?code=${encodeURIComponent(link.userCode)}` })))).toBe(404);
  });

  it('an iPhone can say yes too', async () => {
    const link = await begin();
    expect(await answer(event({ token: await phoneOf('ann', 'ios'), body: { code: link.userCode, approve: true } }))).toMatchObject({ success: true });
  });

  it('a refusal ends the link', async () => {
    const ann = await phoneOf('ann');
    const link = await begin();
    await answer(event({ token: ann, body: { code: link.userCode, approve: false } }));
    expect((await ask(link.deviceCode)).status).toBe(410);
    expect(await status(answer(event({ token: ann, body: { code: link.userCode, approve: true } })))).toBe(404);
  });

  it('only the mobile app on a phone can answer, and the short code alone opens nothing', async () => {
    const link = await begin();
    expect(await status(describeRoute(event({ path: `/api/account/tv-link?code=${encodeURIComponent(link.userCode)}` })))).toBe(401);
    expect(await status(answer(event({ body: { code: link.userCode, approve: true } })))).toBe(401);
    // Not the site, not another TV, not an API token: the TV apps are free, the mobile app connects them.
    expect(await status(describeRoute(event({ sid: 's-ann', path: `/api/account/tv-link?code=${encodeURIComponent(link.userCode)}` })))).toBe(403);
    expect(await status(answer(event({ sid: 's-ann', body: { code: link.userCode, approve: true } })))).toBe(403);
    const { connectDevice } = await import('../../server/utils/devices');
    const otherTv = connectDevice(db, 'ann', { name: 'Chambre', platform: 'samsung-tv' }).token;
    expect(await status(answer(event({ token: otherTv, body: { code: link.userCode, approve: true } })))).toBe(403);
    const { createApiToken } = await import('../../server/utils/apiTokens');
    const apiToken = createApiToken('ann', 'script', { scope: 'full' }).token;
    expect(await status(answer(event({ token: apiToken, body: { code: link.userCode, approve: true } })))).toBe(403);
    // The TV's question with the short code instead of the secret: nothing.
    expect((await ask(link.userCode)).status).toBe(410);
    expect((await ask(link.deviceCode)).status).toBe(202);
  });

  it('an account that must first change its password is told so, and the link stays usable', async () => {
    const ann = await phoneOf('ann');
    db.prepare('UPDATE users SET must_change_password = 1 WHERE id = ?').run('ann');
    const link = await begin();
    expect(await status(answer(event({ token: ann, body: { code: link.userCode, approve: true } })))).toBe(403);
    expect(await answer(event({ token: await phoneOf('boss'), body: { code: link.userCode, approve: true } }))).toMatchObject({ success: true });
  });

  it('a TV cannot sign in with a password or the site\'s QR code: only with a code the app approves', async () => {
    for (const platform of ['android-tv', 'apple-tv', 'samsung-tv', 'lg-tv']) {
      expect(await status((await login())(event({ body: { username: 'ann', password: 'right-password', device: { name: 'TV', platform } } })))).toBe(403);
      const pair = (await import('../../server/api/auth/device/pair.post')).default;
      expect(await status(pair(event({ body: { code: 'x'.repeat(32), device: { name: 'TV', platform } } })))).toBe(403);
    }
    // A browser (no device) and phones still sign in as before.
    expect(await phoneOf('ann', 'ios')).toMatch(/^yk_/);
  });

  it('codes expire after ten minutes', async () => {
    const ann = await phoneOf('ann');
    vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
    const link = await begin();
    vi.setSystemTime(Date.now() + TV_LINK_TTL_MS + 1);
    expect(await status(describeRoute(event({ token: ann, path: `/api/account/tv-link?code=${encodeURIComponent(link.userCode)}` })))).toBe(404);
    expect((await ask(link.deviceCode)).status).toBe(410);
  });

  it('one place cannot keep many TVs waiting', async () => {
    for (let i = 0; i < 5; i++) expect(startTvLink(TV as any, 'here').ok).toBe(true);
    expect(startTvLink(TV as any, 'here')).toEqual({ ok: false, reason: 'busy' });
    expect(startTvLink(TV as any, 'elsewhere').ok).toBe(true);
  });

  it('refuses a device without a name or with an unknown platform', async () => {
    expect(await status(start(event({ body: { device: { name: 'X', platform: 'toaster' } } })))).toBe(400);
    expect(await status(start(event({ body: {} })))).toBe(400);
  });
});

describe('TV codes', () => {
  it('are read the way people type them', () => {
    expect(normalizeTvCode('bcdf-ghjk')).toBe('BCDFGHJK');
    expect(normalizeTvCode(' BCDF GHJK ')).toBe('BCDFGHJK');
    expect(normalizeTvCode('BCDF-GHJ')).toBeNull();
    expect(normalizeTvCode('BCDF-GHJ0')).toBeNull(); // 0 and O are left out: easy to mix up
    expect(normalizeTvCode(42)).toBeNull();
    expect(formatTvCode('BCDFGHJK')).toBe('BCDF-GHJK');
  });

  it('platforms read well on the account page', () => {
    expect(['android', 'ios', 'android-tv', 'apple-tv', 'samsung-tv', 'lg-tv', null].map((p) => platformLabel(p as any))).toEqual(['Android', 'iPhone', 'Android TV', 'Apple TV', 'Samsung TV', 'LG TV', 'Android']);
  });
});
