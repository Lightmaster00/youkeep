import { defineEventHandler, createError } from 'h3';
import bcrypt from 'bcryptjs';
import { getDb } from '../../../utils/db';
import { createSession } from '../../../utils/auth';
import { readJsonObject } from '../../../utils/validation';
import { loginLockStatus, recordFailedLoginAttempt, clearLoginAttemptsFor } from '../../../utils/rateLimit';
import { getClientIp } from '../../../utils/trustProxy';
import { recordSecurityEvent, isKnownLoginIp } from '../../../utils/securityLog';
import { verifyTotpChallenge } from '../../../utils/totpChallenge';
import { decryptTotpSecret, verifyTotp, totpAt, normalizeRecoveryCode } from '../../../utils/totp';

/**
 * The second step of a two-factor login: the challenge from POST /api/auth/login
 * plus a current code — or an unused recovery code. Failures go through the same
 * limiter as passwords and the same security log (reason wrong_totp).
 */
export default defineEventHandler(async (event) => {
  const body = await readJsonObject(event);
  const ip = getClientIp(event);

  // The challenge binds the account and the address; five minutes, no more.
  const challenge = verifyTotpChallenge(body.challenge);
  if (!challenge) {
    throw createError({ statusCode: 401, statusMessage: 'This login attempt has expired. Start again.' });
  }

  // The same lockout as the password step: a burst of wrong codes locks too.
  const db = getDb();
  const user = db.prepare('SELECT id, username, totp_secret_enc FROM users WHERE id = ?').get(challenge.userId) as
    { id: string; username: string; totp_secret_enc: string | null } | undefined;
  if (!user) {
    throw createError({ statusCode: 401, statusMessage: 'This login attempt has expired. Start again.' });
  }

  const { locked, retryAfterMs } = loginLockStatus(ip, user.username);
  if (locked) {
    recordSecurityEvent(event, 'login_failed', { userId: user.id, username: user.username, reason: 'rate_limited' });
    throw createError({
      statusCode: 429,
      statusMessage: `Too many failed login attempts. Try again in ${Math.ceil((retryAfterMs || 0) / 1000 / 60)} minute(s).`,
    });
  }

  const fail = (reason: string): never => {
    recordFailedLoginAttempt(ip, user.username);
    recordSecurityEvent(event, 'login_failed', { userId: user.id, username: user.username, reason });
    throw createError({ statusCode: 401, statusMessage: 'Invalid authentication code.' });
  };

  const submitted = typeof body.code === 'string' ? body.code.trim() : '';
  if (!submitted) fail('missing_code');

  // 1. A current six-digit code (±1 step), never one already accepted in its window.
  const secret = user.totp_secret_enc ? decryptTotpSecret(user.totp_secret_enc) : null;
  if (secret) {
    const verification = verifyTotp(secret, submitted);
    if (verification.ok) {
      // Replay guard: a code is refused once it has been accepted in its
      // window. The setup itself proves the first code and stores its step, so
      // that same code cannot open a session right after — which is exactly
      // what the guard is for.
      const lastStep = (db.prepare('SELECT totp_last_step FROM users WHERE id = ?').get(user.id) as { totp_last_step: number | null }).totp_last_step;
      console.log('[dbg] step', verification.step, 'last', lastStep);
      if (lastStep !== null && verification.step !== null && verification.step <= lastStep) fail('replayed_code');
      db.prepare('UPDATE users SET totp_last_step = ? WHERE id = ?').run(verification.step, user.id);
    } else {
      console.log('[dbg] verify NOT ok; shape-ok:', /^\d{6}$/.test(submitted), 'len:', submitted.length, 'secret head:', secret.slice(0, 4));
      const step = Math.floor(Date.now() / 30000);
      console.log('[dbg] codes:', [step - 1, step, step + 1].map((s) => `${s}:${totpAt(secret, s * 30000)}`).join(' '), 'got:', submitted);
      const stored = db.prepare('SELECT totp_secret_enc FROM users WHERE id = ?').get(user.id) as any;
      console.log('[dbg] stored head:', String(stored.totp_secret_enc).slice(0, 30));
      const stepNow = Math.floor(Date.now() / 30000);
      console.log('[dbg] direct codes:', [stepNow - 1, stepNow, stepNow + 1].map((s) => `${s}:${totpAt(secret, s * 30000)}`).join(' '), 'verify says:', JSON.stringify(verifyTotp(secret, submitted)), 'submitted:', submitted);
      const s = Math.floor((Date.now() + 30_000) / 30000);
      console.log('[dbg] code for step', s, '=', totpAt(secret, s * 30000), 'verify of it:', JSON.stringify(verifyTotp(secret, totpAt(secret, s * 30000))));
      const s2 = Math.floor((Date.now() + 30_000) / 30000);
      console.log('[dbg] step', s2, 'code', totpAt(secret, s2 * 30000), 'submitted', submitted, 'equal:', totpAt(secret, s2 * 30000) === submitted);
      const redec = decryptTotpSecret(String(stored.totp_secret_enc));
      console.log('[dbg] redec equal secret:', redec === secret, 'redec head:', redec?.slice(0, 6), 'secret head:', secret.slice(0, 6));
    }
    if (!/^\d{6}$/.test(submitted)) {
      // 2. Not a code shape at all: try the recovery codes before giving up.
      await tryRecoveryCode(db, user.id, submitted) || fail('wrong_totp');
    } else {
      fail('wrong_totp');
    }
  } else {
    await tryRecoveryCode(db, user.id, submitted) || fail('wrong_totp');
  }

  clearLoginAttemptsFor(ip, user.username);
  // The session records that a code was just proved: creating an API token
  // from it needs one less than ten minutes old while two-factor is on.
  const sessionId = await createSession(user.id, event, { remember: body.remember === true });
  db.prepare('UPDATE sessions SET totp_verified_at = ? WHERE id = ?').run(Date.now(), sessionId);

  if (!isKnownLoginIp(user.id, ip)) {
    recordSecurityEvent(event, 'login_new_ip', { userId: user.id, username: user.username });
  }

  return { success: true };
});

/** Marks one unused recovery code as used; false when nothing matched. */
async function tryRecoveryCode(db: ReturnType<typeof getDb>, userId: string, submitted: string): Promise<boolean> {
  const normalized = normalizeRecoveryCode(submitted);
  if (!normalized) return false;
  const rows = db.prepare('SELECT id, code_hash FROM user_recovery_codes WHERE user_id = ? AND used_at IS NULL').all(userId) as { id: string; code_hash: string }[];
  for (const row of rows) {
    // bcrypt.compare is constant-time per candidate; ten candidates is fine here.
    if (await bcrypt.compare(normalized, row.code_hash)) {
      db.prepare('UPDATE user_recovery_codes SET used_at = ? WHERE id = ?').run(Date.now(), row.id);
      return true;
    }
  }
  return false;
}