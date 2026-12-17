import { defineEventHandler, createError } from 'h3';
import { getDb } from '../../../utils/db';
import { createSession } from '../../../utils/auth';
import { readJsonObject } from '../../../utils/validation';
import { totpLockStatus, recordFailedTotpAttempt, clearTotpAttemptsFor } from '../../../utils/rateLimit';
import { getClientIp } from '../../../utils/trustProxy';
import { recordSecurityEvent, recordLockedLogin, isKnownLoginIp } from '../../../utils/securityLog';
import { rememberDevice } from '../../../utils/deviceCookie';
import { verifyTotpChallenge } from '../../../utils/totpChallenge';
import { decryptTotpSecret, verifyTotp, useRecoveryCode } from '../../../utils/totp';

/** The login page goes back to its password step on `restartLogin`. */
function expiredLogin() {
  return createError({ statusCode: 401, statusMessage: 'This login attempt has expired. Start again.', data: { restartLogin: true } });
}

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
  if (!challenge || challenge.ip !== ip) throw expiredLogin();

  // The same lockout as the password step: a burst of wrong codes locks too.
  const db = getDb();
  const user = db.prepare('SELECT id, username, password_hash, totp_secret_enc FROM users WHERE id = ? AND totp_enabled = 1').get(challenge.userId) as
    { id: string; username: string; password_hash: string; totp_secret_enc: string | null } | undefined;
  // Two-factor turned off in between: the password step opens the session itself.
  if (!user) throw expiredLogin();

  const { locked, retryAfterMs } = totpLockStatus(ip, user.username, user.id);
  if (locked) {
    recordLockedLogin(event, { userId: user.id, username: user.username });
    throw createError({
      statusCode: 429,
      statusMessage: `Too many failed login attempts. Try again in ${Math.ceil((retryAfterMs || 0) / 1000 / 60)} minute(s).`,
    });
  }

  const fail = (reason: string): never => {
    recordFailedTotpAttempt(ip, user.username, user.id);
    recordSecurityEvent(event, 'login_failed', { userId: user.id, username: user.username, reason });
    throw createError({ statusCode: 401, statusMessage: 'That code is not correct.' });
  };

  const submitted = typeof body.code === 'string' ? body.code.trim() : '';
  if (!submitted) fail('missing_code');

  // 1. A current six-digit code (±1 step), never one already accepted.
  // 2. Anything else: an unused recovery code.
  if (/^\d{6}$/.test(submitted)) {
    const secret = user.totp_secret_enc ? decryptTotpSecret(user.totp_secret_enc) : null;
    const verification = secret ? verifyTotp(secret, submitted) : { ok: false };
    if (!verification.ok) fail('wrong_totp');
    // Replay guard: the step only moves forward, in one statement, so the same
    // code cannot open two sessions (nor can the code that finished the setup).
    const claimed = db.prepare('UPDATE users SET totp_last_step = ? WHERE id = ? AND (totp_last_step IS NULL OR totp_last_step < ?)')
      .run(verification.step, user.id, verification.step).changes === 1;
    if (!claimed) fail('replayed_code');
  } else if (!(await useRecoveryCode(db, user.id, submitted))) {
    fail('wrong_totp');
  }

  clearTotpAttemptsFor(ip, user.username, user.id);
  // The session records that a code was just proved: creating an API token
  // from it needs one less than ten minutes old while two-factor is on.
  const sessionId = await createSession(user.id, event, { remember: body.remember === true });
  rememberDevice(event, user);
  db.prepare('UPDATE sessions SET totp_verified_at = ? WHERE id = ?').run(Date.now(), sessionId);

  if (!isKnownLoginIp(user.id, ip)) {
    recordSecurityEvent(event, 'login_new_ip', { userId: user.id, username: user.username });
  }

  return { success: true };
});
