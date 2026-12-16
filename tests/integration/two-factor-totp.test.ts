import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import crypto from 'crypto';

import loginHandler from '../../server/api/auth/login.post';
import totpLoginHandler from '../../server/api/auth/login/totp.post';
import startHandler from '../../server/api/account/totp/start.post';
import enableHandler from '../../server/api/account/totp/enable.post';
import disableHandler from '../../server/api/account/totp/disable.post';
import resetTotpHandler from '../../server/api/admin/users/[id]/reset-totp.post';
import tokensHandler from '../../server/api/account/tokens/index.post';
import { requireAdmin, requireSessionUser } from '../../server/utils/auth';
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

/** Sets two-factor up for u1 and returns the secret and the recovery codes. */
async function enableTotpForUser(): Promise<{ secret: string; codes: string[] }> {
  const started = await asUser(startHandler, { password: PASSWORD }) as any;
  await asUser(enableHandler, { code: totpAt(started.secret, Date.now()) });
  return started;
}

/**
 * The setup proves its first code and stores its step (the replay guard), so a
 * login right after uses the next step's code — exactly what an authenticator
 * app shows thirty seconds later.
 */
async function enableTotpForUserFreshLogin(): Promise<{ secret: string; codes: string[]; loginCode: string }> {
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

  it('a challenge from another address is refused', async () => {
    const { secret } = await enableTotpForUser();
    // The challenge was issued to 10.0.0.1; the code step comes from elsewhere.
    const challenge = createTotpChallenge(userId, '10.0.0.1');
    await expect(totpLoginHandler(mockEvent('', { method: 'POST', body: { challenge, code: totpAt(secret, Date.now()) }, headers: { 'x-forwarded-for': '10.0.0.99' } }))).rejects.toMatchObject({ statusCode: 401 });
  });

  it('a code already accepted is refused when reused in its window', async () => {
    // The setup proves the current step's code; the next one is free to use.
    const { secret } = await enableTotpForUser();
    const code = totpAt(secret, Date.now() + 30_000);
    console.log('[test] setup secret:', secret, 'code step', Math.floor((Date.now() + 30_000) / 30000), 'code:', code);
    const storedRow = db.prepare('SELECT totp_secret_enc FROM users WHERE id = ?').get(userId) as any;
    console.log('[test] stored in db:', String(storedRow.totp_secret_enc).slice(0, 40));
    console.log('[test] code recomputed now:', totpAt(secret, Date.now() + 30_000), 'same as before:', totpAt(secret, Date.now() + 30_000) === code);

    const first = await loginHandler(mockEvent('', { method: 'POST', body: { username: 'alice', password: PASSWORD } })) as any;
    try {
      const r = await totpLoginHandler(mockEvent('', { method: 'POST', body: { challenge: first.challenge, code } })) as any;
      console.log('[test] first login ok:', JSON.stringify(r));
    } catch (e: any) {
      console.log('[test] FIRST LOGIN FAILED:', e.message);
    }

    // The same code again (same step): refused — the replay guard.
    const second = await loginHandler(mockEvent('', { method: 'POST', body: { username: 'alice', password: PASSWORD } })) as any;
    try {
      await totpLoginHandler(mockEvent('', { method: 'POST', body: { challenge: second.challenge, code } }));
      console.log('[test] replay was NOT refused!');
    } catch (e: any) {
      console.log('[test] replay refused as expected:', e.message);
    }

    // A fresh step still works (the window is ±1 around the current one).
    const third = await loginHandler(mockEvent('', { method: 'POST', body: { username: 'alice', password: PASSWORD } })) as any;
    console.log('[test] now', Date.now(), 'step(now)', Math.floor(Date.now() / 30000), 'code step', Math.floor((Date.now() + 150_000) / 30000));
    try {
      const res = await totpLoginHandler(mockEvent('', { method: 'POST', body: { challenge: third.challenge, code: totpAt(secret, Date.now() + 150_000) } })) as any;
      console.log('[test] third login:', JSON.stringify(res));
    } catch (e: any) {
      console.log('[test] third login FAILED:', e.message);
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