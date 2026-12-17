import { defineEventHandler, createError } from 'h3';
import { getDb } from '../../../utils/db';
import { requireSessionUser, verifyPassword } from '../../../utils/auth';
import { isLoginLocked, passwordCheckKey, recordFailedLogin } from '../../../utils/rateLimit';
import { readJsonObject } from '../../../utils/validation';
import { generateTotpSecret, encryptTotpSecret, otpauthUrl, replaceRecoveryCodes, RECOVERY_CODE_COUNT } from '../../../utils/totp';

/**
 * Starts the two-factor setup: with the account password confirmed, the server
 * generates a fresh secret and shows the otpauth:// URI (the browser draws the
 * QR code from it — the secret never goes to any external service) plus ten
 * recovery codes. Nothing is enabled until POST /api/account/totp/enable proves
 * the user can produce a valid code; the codes are shown once, here.
 */
export default defineEventHandler(async (event) => {
  const session = await requireSessionUser(event);
  const body = await readJsonObject(event);

  const db = getDb();
  const row = db.prepare('SELECT username, password_hash, totp_enabled FROM users WHERE id = ?').get(session.id) as { username: string; password_hash: string; totp_enabled: number } | undefined;
  if (!row) throw createError({ statusCode: 404, statusMessage: 'Account not found.' });

  // Step 1 of the spec: the password is confirmed before any secret exists.
  const passwordKey = passwordCheckKey(session.id);
  const guessing = isLoginLocked(passwordKey);
  if (guessing.locked) {
    throw createError({ statusCode: 429, statusMessage: `Too many failed attempts. Try again in ${Math.ceil((guessing.retryAfterMs || 0) / 1000 / 60)} minute(s).` });
  }
  if (typeof body.password !== 'string' || !(await verifyPassword(body.password, row.password_hash))) {
    recordFailedLogin(passwordKey);
    throw createError({ statusCode: 403, statusMessage: 'The password is not correct.' });
  }

  // Already on: replacing the live secret here would skip the second factor.
  if (row.totp_enabled === 1) {
    throw createError({ statusCode: 409, statusMessage: 'Two-factor is already on. Turn it off first.' });
  }

  const secret = generateTotpSecret(); // 160 bits, base32
  db.prepare('UPDATE users SET totp_secret_enc = ?, totp_last_step = NULL WHERE id = ?').run(encryptTotpSecret(secret), session.id);

  // The recovery codes exist from now on; their plaintext is shown once.
  const codes = await replaceRecoveryCodes(db, session.id);

  return {
    secret,
    otpauthUrl: otpauthUrl(row.username, secret),
    recoveryCodes: codes,
    recoveryCodeCount: RECOVERY_CODE_COUNT,
  };
});
