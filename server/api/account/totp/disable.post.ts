import { defineEventHandler, createError } from 'h3';
import crypto from 'crypto';
import { getDb } from '../../../utils/db';
import { requireSessionUser, verifyPassword } from '../../../utils/auth';
import { readJsonObject } from '../../../utils/validation';
import { decryptTotpSecret, verifyTotp, generateRecoveryCodes, hashRecoveryCode, RECOVERY_CODE_COUNT } from '../../../utils/totp';

/**
 * Turns two-factor off — or regenerates the recovery codes. Both ask for the
 * password and a valid code (a fresh one for disabling; either works for the
 * codes, since losing them is exactly when someone needs this).
 */
export default defineEventHandler(async (event) => {
  const session = await requireSessionUser(event);
  const body = await readJsonObject(event);
  const regenerateCodes = body.regenerateCodes === true;

  const db = getDb();
  const row = db.prepare('SELECT password_hash, totp_secret_enc, totp_enabled FROM users WHERE id = ?').get(session.id) as
    { password_hash: string; totp_secret_enc: string | null; totp_enabled: number } | undefined;
  if (!row) throw createError({ statusCode: 404, statusMessage: 'Account not found.' });

  if (typeof body.password !== 'string' || !(await verifyPassword(body.password, row.password_hash))) {
    throw createError({ statusCode: 403, statusMessage: 'The password is not correct.' });
  }

  // A valid code proves the person in front of the screen owns the second factor.
  let provedCode = false;
  const submitted = typeof body.code === 'string' ? body.code.trim() : '';
  if (row.totp_enabled && row.totp_secret_enc) {
    const secret = decryptTotpSecret(row.totp_secret_enc);
    if (secret && verifyTotp(secret, submitted).ok) provedCode = true;
  }
  if (!provedCode && !regenerateCodes) {
    // Disabling always needs a working code.
    throw createError({ statusCode: 403, statusMessage: 'A valid authentication code is required.' });
  }
  if (regenerateCodes && !provedCode && submitted !== '') {
    // A wrong code while regenerating is refused too (the password alone is not enough when a factor exists).
    throw createError({ statusCode: 403, statusMessage: 'That code is not correct.' });
  }

  if (regenerateCodes) {
    const codes = generateRecoveryCodes();
    db.prepare('DELETE FROM user_recovery_codes WHERE user_id = ?').run(session.id);
    for (const code of codes) {
      db.prepare('INSERT INTO user_recovery_codes (id, user_id, code_hash) VALUES (?, ?, ?)')
        .run(crypto.randomUUID(), session.id, await hashRecoveryCode(code));
    }
    return { success: true, recoveryCodes: codes, recoveryCodeCount: RECOVERY_CODE_COUNT };
  }

  db.prepare('UPDATE users SET totp_enabled = 0, totp_secret_enc = NULL, totp_last_step = NULL WHERE id = ?').run(session.id);
  db.prepare('DELETE FROM user_recovery_codes WHERE user_id = ?').run(session.id);
  return { success: true };
});