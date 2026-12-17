import { defineEventHandler, createError } from 'h3';
import { getDb } from '../../../utils/db';
import { requireSessionUser, verifyPassword } from '../../../utils/auth';
import { readJsonObject } from '../../../utils/validation';
import { getClientIp } from '../../../utils/trustProxy';
import { totpLockStatus, recordFailedTotpAttempt, clearTotpAttemptsFor, isLoginLocked, passwordCheckKey, recordFailedLogin } from '../../../utils/rateLimit';
import { recordSecurityEvent } from '../../../utils/securityLog';
import { decryptTotpSecret, verifyTotp, replaceRecoveryCodes, useRecoveryCode, RECOVERY_CODE_COUNT } from '../../../utils/totp';

/**
 * Turns two-factor off — or regenerates the recovery codes. Both ask for the
 * password and the second factor: a current code or an unused recovery code.
 */
export default defineEventHandler(async (event) => {
  const session = await requireSessionUser(event);
  const body = await readJsonObject(event);
  const regenerateCodes = body.regenerateCodes === true;

  const db = getDb();
  const row = db.prepare('SELECT password_hash, totp_secret_enc, totp_enabled FROM users WHERE id = ?').get(session.id) as
    { password_hash: string; totp_secret_enc: string | null; totp_enabled: number } | undefined;
  if (!row) throw createError({ statusCode: 404, statusMessage: 'Account not found.' });

  // The same lockout as a login: a stolen session must not allow endless guesses.
  const ip = getClientIp(event);
  const { locked, retryAfterMs } = totpLockStatus(ip, session.username, session.id);
  if (locked) {
    throw createError({ statusCode: 429, statusMessage: `Too many failed attempts. Try again in ${Math.ceil((retryAfterMs || 0) / 1000 / 60)} minute(s).` });
  }

  const passwordKey = passwordCheckKey(session.id);
  const guessing = isLoginLocked(passwordKey);
  if (guessing.locked) {
    throw createError({ statusCode: 429, statusMessage: `Too many failed attempts. Try again in ${Math.ceil((guessing.retryAfterMs || 0) / 1000 / 60)} minute(s).` });
  }
  if (typeof body.password !== 'string' || !(await verifyPassword(body.password, row.password_hash))) {
    recordFailedLogin(passwordKey);
    throw createError({ statusCode: 403, statusMessage: 'The password is not correct.' });
  }

  if (row.totp_enabled !== 1) {
    throw createError({ statusCode: 400, statusMessage: 'Two-factor is not on.' });
  }

  // The second factor, always: without it a stolen session plus the password
  // could mint recovery codes. An unused recovery code counts, for a lost phone.
  const submitted = typeof body.code === 'string' ? body.code.trim() : '';
  if (!submitted) {
    throw createError({ statusCode: 403, statusMessage: 'A valid authentication code is required.' });
  }
  const secret = row.totp_secret_enc ? decryptTotpSecret(row.totp_secret_enc) : null;
  const proved = (!!secret && verifyTotp(secret, submitted).ok) || await useRecoveryCode(db, session.id, submitted);
  if (!proved) {
    recordFailedTotpAttempt(ip, session.username, session.id);
    throw createError({ statusCode: 403, statusMessage: 'That code is not correct.' });
  }
  clearTotpAttemptsFor(ip, session.username, session.id);

  if (regenerateCodes) {
    const codes = await replaceRecoveryCodes(db, session.id);
    recordSecurityEvent(event, 'totp_codes_regenerated', { userId: session.id, username: session.username });
    return { success: true, recoveryCodes: codes, recoveryCodeCount: RECOVERY_CODE_COUNT };
  }

  db.prepare('UPDATE users SET totp_enabled = 0, totp_secret_enc = NULL, totp_last_step = NULL WHERE id = ?').run(session.id);
  db.prepare('DELETE FROM user_recovery_codes WHERE user_id = ?').run(session.id);
  recordSecurityEvent(event, 'totp_disabled', { userId: session.id, username: session.username });
  return { success: true };
});
