import { defineEventHandler, createError } from 'h3';
import { getDb } from '../../../../utils/db';
import { requireSessionAdmin } from '../../../../utils/auth';
import { recordSecurityEvent } from '../../../../utils/securityLog';

/**
 * An admin resets a user's two-factor: the secret, the replay guard and the
 * recovery codes all go. The account is then back to password-only (and, with
 * "force two-factor" on, asked to set it up again at the next login).
 */
export default defineEventHandler(async (event) => {
  const currentAdmin = await requireSessionAdmin(event);
  const userId = event.context.params?.id;
  if (!userId) throw createError({ statusCode: 400, statusMessage: 'User ID is required.' });

  const db = getDb();
  const user = db.prepare('SELECT username, totp_enabled FROM users WHERE id = ?').get(userId) as { username: string; totp_enabled: number } | undefined;
  if (!user) throw createError({ statusCode: 404, statusMessage: 'User not found.' });

  db.transaction(() => {
    db.prepare('UPDATE users SET totp_secret_enc = NULL, totp_enabled = 0, totp_last_step = NULL WHERE id = ?').run(userId);
    db.prepare('DELETE FROM user_recovery_codes WHERE user_id = ?').run(userId);
    // Every session of that account loses its "code proved" mark too.
    db.prepare('UPDATE sessions SET totp_verified_at = NULL WHERE user_id = ?').run(userId);
  })();

  recordSecurityEvent(event, 'totp_reset', { userId: currentAdmin.id, username: currentAdmin.username, targetId: userId, targetName: user.username });
  return { success: true };
});