import { defineEventHandler, createError } from 'h3';
import crypto from 'crypto';
import { getDb } from '../../../utils/db';
import { requireSessionUser, verifyPassword } from '../../../utils/auth';
import { readJsonObject } from '../../../utils/validation';
import { generateTotpSecret, encryptTotpSecret, otpauthUrl, generateRecoveryCodes, hashRecoveryCode, RECOVERY_CODE_COUNT } from '../../../utils/totp';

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
  const row = db.prepare('SELECT username, password_hash FROM users WHERE id = ?').get(session.id) as { username: string; password_hash: string } | undefined;
  if (!row) throw createError({ statusCode: 404, statusMessage: 'Account not found.' });

  // Step 1 of the spec: the password is confirmed before any secret exists.
  if (typeof body.password !== 'string' || !(await verifyPassword(body.password, row.password_hash))) {
    throw createError({ statusCode: 403, statusMessage: 'The password is not correct.' });
  }

  const secret = generateTotpSecret(); // 160 bits, base32
  db.prepare('UPDATE users SET totp_secret_enc = ? WHERE id = ?').run(encryptTotpSecret(secret), session.id);

  // The recovery codes exist from now on; their plaintext is shown once.
  const codes = generateRecoveryCodes();
  db.prepare('DELETE FROM user_recovery_codes WHERE user_id = ?').run(session.id);
  for (const code of codes) {
    db.prepare('INSERT INTO user_recovery_codes (id, user_id, code_hash) VALUES (?, ?, ?)')
      .run(crypto.randomUUID(), session.id, await hashRecoveryCode(code));
  }

  return {
    secret,
    otpauthUrl: otpauthUrl(row.username, secret),
    recoveryCodes: codes,
    recoveryCodeCount: RECOVERY_CODE_COUNT,
  };
});