import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import crypto from 'crypto';

import loginHandler from '../../server/api/auth/login.post';
import totpLoginHandler from '../../server/api/auth/login/totp.post';
import startHandler from '../../server/api/account/totp/start.post';
import enableHandler from '../../server/api/account/totp/enable.post';
import disableHandler from '../../server/api/account/totp/disable.post';
import usersHandler from '../../server/api/admin/users/index.get';
import meHandler from '../../server/api/auth/me.get';
import forceTotpMiddleware from '../../server/middleware/forceTotpSetup';
import { MAX_TOTP_ATTEMPTS, recordFailedTotpAttempt, resetAllRateLimits, totpLockStatus } from '../../server/utils/rateLimit';
import { createApiToken } from '../../server/utils/apiTokens';
import resetTotpHandler from '../../server/api/admin/users/[id]/reset-totp.post';
import tokensHandler from '../../server/api/account/tokens/index.post';
import { getUserFromSession, requireAdmin, requireSessionUser } from '../../server/utils/auth';
import { createTestDb, insertUser, insertSession, insertSetting, mockEvent, sessionCookie } from '../helpers/testDb';
import { hashPassword } from '../../server/utils/auth';
import { decryptTotpSecret, totpAt, resetTotpKeyCacheForTests } from '../../server/utils/totp';
import { createTotpChallenge, verifyTotpChallenge, resetTotpChallengeCacheForTests } from '../../server/utils/totpChallenge';

let db: Database.Database;
const PASSWORD = 'correct horse battery staple';
const userId = 'u1';
const adminId = 'a1';

/** The account page's handlers, as the logged-in user u1. */
function asUser(handler: any, body?: unknown) {
  return handler(mockEvent(sessionCookie(`sess-${userId}`), { method: 'POST', body }));
}
function asAdmin(handler: any, params?: Record<string, string>) {
  return handler(mockEvent(sessionCookie('sess-a1'), { method: 'POST', params }));
}

const passwordStep = () => loginHandler(mockEvent('', { method: 'POST', body: { username: 'alice', password: PASSWORD } })) as Promise<any>;
const codeStep = (challenge: string, code: string) => totpLoginHandler(mockEvent('', { method: 'POST', body: { challenge, code } })) as Promise<any>;

/** Sets two-factor up for u1 and returns the secret and the recovery codes. */
async function enableTotpForUser(): Promise<{ secret: string; recoveryCodes: string[] }> {
  const started = await asUser(startHandler, { password: PASSWORD }) as any;
  await asUser(enableHandler, { code: totpAt(started.secret, Date.now()) });
  return started;
}

/**
 * The setup proves its first code and stores its step (the replay guard), so a
 * login right after uses the next step's code — exactly what an authenticator
 * app shows thirty seconds later.
 */
async function enableTotpForUserFreshLogin(): Promise<{ secret: string; recoveryCodes: string[]; loginCode: string }> {
  const started = await enableTotpForUser();
  return { ...started, loginCode: totpAt(started.secret, Date.now() + 30_000) };
}

/**
 * The server secret every key is derived from. It must exist before the first
 * encryption or decryption: a fresh database gets one here, like a running
 * server has its csrf_secret.
 */
function ensureServerSecret(): void {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'csrf_secret'").get() as { value?: string } | undefined;
  if (!row) insertSetting(db, { key: 'csrf_secret', value: crypto.randomBytes(32).toString('hex') });
}

beforeEach(async () => {
  db = createTestDb();
  resetAllRateLimits();
  (globalThis as any).getDb = () => db;
  // The real guards, reading the session cookie like in production.
  (globalThis as any).requireAdmin = requireAdmin;
  (globalThis as any).requireSessionUser = requireSessionUser;
  ensureServerSecret();
  resetTotpKeyCacheForTests();
  resetTotpChallengeCacheForTests();

  insertUser(db, { id: userId, role: 'user' });
  // The helper names accounts user_<id>; the login tests use a real name.
  db.prepare("UPDATE users SET username = 'alice', password_hash = ? WHERE id = ?").run(await hashPassword(PASSWORD), userId);
  insertSession(db, { id: `sess-${userId}`, userId });
  insertUser(db, { id: adminId, role: 'admin' });
  insertSession(db, { id: 'sess-a1', userId: adminId });
});

describe('the login flow with two-factor on', () => {
  it('a right password answers a challenge instead of a session; the code opens the session', async () => {
    const { loginCode } = await enableTotpForUserFreshLogin();

    // Password step: no session cookie, a signed challenge.
    const login = await loginHandler(mockEvent('', { method: 'POST', body: { username: 'alice', password: PASSWORD } })) as any;
    expect(login.totpRequired).toBe(true);
    expect(login.challenge).toBeTruthy();
    // The challenge is bound to the account and valid five minutes.
    const parsed = verifyTotpChallenge(login.challenge)!;
    expect(parsed.userId).toBe(userId);

    // Code step: a current code creates the session.
    const res = await totpLoginHandler(mockEvent('', { method: 'POST', body: { challenge: login.challenge, code: loginCode } })) as any;
    expect(res.success).toBe(true);
  });

  it('a wrong code creates no session and is counted by the limiter and the security log', async () => {
    await enableTotpForUser();
    const login = await loginHandler(mockEvent('', { method: 'POST', body: { username: 'alice', password: PASSWORD } })) as any;

    await expect(totpLoginHandler(mockEvent('', { method: 'POST', body: { challenge: login.challenge, code: '000000' } }))).rejects.toMatchObject({ statusCode: 401 });
    // The failure went through the same limiter as passwords.
    const events = db.prepare("SELECT * FROM security_events WHERE type = 'login_failed'").all() as any[];
    expect(events.some((e) => JSON.parse(e.details).reason === 'wrong_totp')).toBe(true);
  });

  it('a challenge from another address is refused, even with a good code', async () => {
    const { loginCode, recoveryCodes } = await enableTotpForUserFreshLogin();
    const challenge = createTotpChallenge(userId, '10.0.0.1');
    for (const code of [loginCode, recoveryCodes[0]!]) {
      await expect(codeStep(challenge, code)).rejects.toMatchObject({ statusCode: 401, data: { restartLogin: true } });
    }
  });

  it('a code already accepted is refused when reused in its window; the next one works', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { secret } = await enableTotpForUser();
      // The code that finished the setup is spent too.
      await expect(codeStep((await passwordStep()).challenge, totpAt(secret, Date.now()))).rejects.toMatchObject({ statusCode: 401 });

      const code = totpAt(secret, Date.now() + 30_000);
      expect((await codeStep((await passwordStep()).challenge, code)).success).toBe(true);
      await expect(codeStep((await passwordStep()).challenge, code)).rejects.toMatchObject({ statusCode: 401 });
      const reasons = db.prepare("SELECT details FROM security_events WHERE type = 'login_failed'").all().map((e: any) => JSON.parse(e.details).reason);
      expect(reasons).toEqual(['replayed_code', 'replayed_code']);

      vi.setSystemTime(Date.now() + 60_000);
      expect((await codeStep((await passwordStep()).challenge, totpAt(secret, Date.now()))).success).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('typing the password again does not give new guesses', async () => {
    await enableTotpForUser();
    for (let i = 0; i < 5; i++) {
      await expect(codeStep((await passwordStep()).challenge, 'WRONG')).rejects.toMatchObject({ statusCode: 401 });
    }
    await expect(passwordStep()).rejects.toMatchObject({ statusCode: 429 });
  });

  it('wrong codes lock the account step whatever the address', () => {
    for (let i = 0; i < MAX_TOTP_ATTEMPTS; i++) recordFailedTotpAttempt(`10.0.0.${i}`, 'alice', userId);
    expect(totpLockStatus('10.9.9.9', 'alice', userId).locked).toBe(true);
    expect(totpLockStatus('10.9.9.9', 'bob', 'u2').locked).toBe(false);
  });

  it('never writes a code or a secret to the console', async () => {
    const spies = (['log', 'warn', 'error'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    try {
      const { loginCode } = await enableTotpForUserFreshLogin();
      await codeStep((await passwordStep()).challenge, '12345X').catch(() => {});
      await codeStep((await passwordStep()).challenge, loginCode);
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it('a recovery code works once, then not again', async () => {
    const started = await enableTotpForUser();
    const codes = started.recoveryCodes;
    expect(codes).toHaveLength(10);
    const login = await loginHandler(mockEvent('', { method: 'POST', body: { username: 'alice', password: PASSWORD } })) as any;

    expect((await totpLoginHandler(mockEvent('', { method: 'POST', body: { challenge: login.challenge, code: codes[0]! } })) as any).success).toBe(true);

    const again = await loginHandler(mockEvent('', { method: 'POST', body: { username: 'alice', password: PASSWORD } })) as any;
    await expect(totpLoginHandler(mockEvent('', { method: 'POST', body: { challenge: again.challenge, code: codes[0]! } }))).rejects.toMatchObject({ statusCode: 401 });

    // Another unused code still works.
    const third = await loginHandler(mockEvent('', { method: 'POST', body: { username: 'alice', password: PASSWORD } })) as any;
    expect((await totpLoginHandler(mockEvent('', { method: 'POST', body: { challenge: third.challenge, code: codes[1]! } })) as any).success).toBe(true);
  });
});

describe('the setup itself', () => {
  it('needs the password, then a valid code; the secret is stored encrypted', async () => {
    await expect(asUser(startHandler, { password: 'wrong' })).rejects.toMatchObject({ statusCode: 403 });

    const started = await asUser(startHandler, { password: PASSWORD }) as any;
    expect(started.otpauthUrl).toContain('otpauth://totp/YouKeep%3Aalice?');
    expect(started.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(started.recoveryCodes).toHaveLength(10);

    // Not enabled yet: a wrong code changes nothing.
    await expect(asUser(enableHandler, { code: '000000' })).rejects.toMatchObject({ statusCode: 400 });
    expect((db.prepare('SELECT totp_enabled FROM users WHERE id = ?').get(userId) as any).totp_enabled).toBe(0);

    await asUser(enableHandler, { code: totpAt(started.secret, Date.now()) });
    const row = db.prepare('SELECT totp_enabled, totp_secret_enc FROM users WHERE id = ?').get(userId) as any;
    expect(row.totp_enabled).toBe(1);
    // The secret never sits in the database in clear.
    expect(row.totp_secret_enc).not.toContain(started.secret);
    expect(row.totp_secret_enc.startsWith('v1:')).toBe(true);
  });

  it('disabling asks for the password and a valid code', async () => {
    await enableTotpForUser();

    // Wrong password: refused.
    await expect(asUser(disableHandler, { password: 'nope' })).rejects.toMatchObject({ statusCode: 403 });

    // Right password, no code: refused.
    await expect(asUser(disableHandler, { password: PASSWORD })).rejects.toMatchObject({ statusCode: 403 });

    // Both right: off, and the recovery codes go with it.
    const stored = (db.prepare('SELECT totp_secret_enc FROM users WHERE id = ?').get(userId) as any).totp_secret_enc;
    await asUser(disableHandler, { password: PASSWORD, code: totpAt(decryptTotpSecret(stored)!, Date.now()) });
    expect((db.prepare('SELECT totp_enabled FROM users WHERE id = ?').get(userId) as any).totp_enabled).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM user_recovery_codes WHERE user_id = ?').get(userId)).toEqual({ n: 0 });
  });
});

describe('two-factor already on', () => {
  it('a new setup is refused and the live secret stays', async () => {
    const { secret } = await enableTotpForUser();
    await expect(asUser(startHandler, { password: PASSWORD })).rejects.toMatchObject({ statusCode: 409 });
    await expect(asUser(enableHandler, { code: totpAt(secret, Date.now()) })).rejects.toMatchObject({ statusCode: 409 });
    const stored = (db.prepare('SELECT totp_secret_enc FROM users WHERE id = ?').get(userId) as any).totp_secret_enc;
    expect(decryptTotpSecret(stored)).toBe(secret);
  });

  it('new recovery codes need the second factor, not just the password', async () => {
    const { secret, recoveryCodes } = await enableTotpForUser();
    await expect(asUser(disableHandler, { password: PASSWORD, regenerateCodes: true })).rejects.toMatchObject({ statusCode: 403 });
    await expect(asUser(disableHandler, { password: PASSWORD, regenerateCodes: true, code: 'WRONG' })).rejects.toMatchObject({ statusCode: 403 });

    const fresh = await asUser(disableHandler, { password: PASSWORD, regenerateCodes: true, code: totpAt(secret, Date.now()) }) as any;
    expect(fresh.recoveryCodes).toHaveLength(10);
    // The old codes are dead; a new one turns two-factor off (lost phone).
    await expect(asUser(disableHandler, { password: PASSWORD, code: recoveryCodes[0] })).rejects.toMatchObject({ statusCode: 403 });
    expect(await asUser(disableHandler, { password: PASSWORD, code: fresh.recoveryCodes[0] })).toEqual({ success: true });
  });

  it('wrong codes while disabling lock too', async () => {
    const { secret } = await enableTotpForUser();
    for (let i = 0; i < 5; i++) await asUser(disableHandler, { password: PASSWORD, code: 'WRONG' }).catch(() => {});
    await expect(asUser(disableHandler, { password: PASSWORD, code: totpAt(secret, Date.now()) })).rejects.toMatchObject({ statusCode: 429 });
  });

  it('the users list says who has it, under the name the page reads', async () => {
    await enableTotpForUser();
    const { users } = await usersHandler(mockEvent(sessionCookie('sess-a1'))) as any;
    expect(users.find((u: any) => u.id === userId).totpEnabled).toBe(true);
    expect(users.find((u: any) => u.id === adminId).totpEnabled).toBe(false);
  });
});

describe('two-factor made mandatory', () => {
  const visit = (path: string, options: any = {}) => forceTotpMiddleware(mockEvent(sessionCookie(`sess-${userId}`), { path, ...options }));
  beforeEach(() => insertSetting(db, { key: 'force_totp', value: '1' }));

  it('the server refuses everything but the setup until it is done', async () => {
    (globalThis as any).getUserFromSession = getUserFromSession;
    expect(((await meHandler(mockEvent(sessionCookie(`sess-${userId}`)))) as any).user.totpSetupRequired).toBe(true);
    expect((await passwordStep()).user.totpSetupRequired).toBe(true);
    for (const path of ['/api/videos', '/API//videos', '/downloads/c/v.mp4', '/downloads-music/a.opus']) {
      await expect(visit(path)).rejects.toMatchObject({ statusCode: 403 });
    }
    for (const path of ['/api/auth/me', '/api/account/totp/start', '/api/account/password', '/api/account/profile', '/api/settings/modules', '/account']) {
      await expect(visit(path)).resolves.toBeUndefined();
    }
    await expect(visit('/api/account/profile', { method: 'PUT' })).rejects.toMatchObject({ statusCode: 403 });
    await enableTotpForUser();
    await expect(visit('/api/videos')).resolves.toBeUndefined();
  });

  it('covers API tokens, leaves guests alone and stops when turned off', async () => {
    const { token } = createApiToken(userId, 'phone');
    await expect(forceTotpMiddleware(mockEvent(undefined, { path: '/api/videos', headers: { authorization: `Bearer ${token}` } }))).rejects.toMatchObject({ statusCode: 403 });
    await expect(forceTotpMiddleware(mockEvent(undefined, { path: '/api/videos' }))).resolves.toBeUndefined();
    db.prepare("UPDATE settings SET value = '0' WHERE key = 'force_totp'").run();
    await expect(visit('/api/videos')).resolves.toBeUndefined();
  });
});

describe('an admin resets a user two-factor', () => {
  it('clears the secret and the codes, and logs the event', async () => {
    await enableTotpForUser();
    await asAdmin(resetTotpHandler, { id: userId });

    const row = db.prepare('SELECT totp_enabled, totp_secret_enc FROM users WHERE id = ?').get(userId) as any;
    expect(row.totp_enabled).toBe(0);
    expect(row.totp_secret_enc).toBeNull();
    expect(db.prepare("SELECT COUNT(*) AS n FROM security_events WHERE type = 'totp_reset'").get()).toEqual({ n: 1 });
  });
});

describe('API tokens need a recent code while two-factor is on', () => {
  it('refuses a session that never proved a code, accepts one that did', async () => {
    await enableTotpForUser();

    // A session row without totp_verified_at.
    db.prepare('INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)').run('s-fresh', userId, Date.now() + 3600_000);
    await expect(tokensHandler(mockEvent(sessionCookie('s-fresh'), { method: 'POST', body: { name: 'tok' } }))).rejects.toMatchObject({ statusCode: 403 });

    // The same session with a code proved two minutes ago.
    db.prepare('UPDATE sessions SET totp_verified_at = ? WHERE id = ?').run(Date.now() - 120_000, 's-fresh');
    const created = await tokensHandler(mockEvent(sessionCookie('s-fresh'), { method: 'POST', body: { name: 'tok' } })) as any;
    expect(created.token).toBeTruthy();

    // ...and not one proved eleven minutes ago.
    db.prepare('UPDATE sessions SET totp_verified_at = ? WHERE id = ?').run(Date.now() - 11 * 60_000, 's-fresh');
    await expect(tokensHandler(mockEvent(sessionCookie('s-fresh'), { method: 'POST', body: { name: 'tok2' } }))).rejects.toMatchObject({ statusCode: 403 });
  });
});

describe('the challenge token', () => {
  it('verifies its signature and refuses tampering', () => {
    const challenge = createTotpChallenge('u9', '1.2.3.4');
    expect(verifyTotpChallenge(challenge)).toEqual({ userId: 'u9', ip: '1.2.3.4' });
    // A forged payload fails the signature even with a plausible structure.
    const [, sig] = challenge.split('.');
    const forged = Buffer.from(JSON.stringify({ userId: 'admin', ip: null, exp: Date.now() + 60_000 })).toString('base64url');
    expect(verifyTotpChallenge(`${forged}.${sig}`)).toBeNull();
    expect(verifyTotpChallenge('nonsense')).toBeNull();
    expect(verifyTotpChallenge(null)).toBeNull();
  });
});
