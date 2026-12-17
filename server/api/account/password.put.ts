import { defineEventHandler, createError, getCookie } from 'h3';
import { requireSessionUser, hashPassword, verifyPassword, createSession, SESSION_COOKIE_NAME } from '../../utils/auth';
import { getDb } from '../../utils/db';
import { readJsonObject, validatePassword } from '../../utils/validation';
import { isLoginLocked, recordFailedLogin, clearLoginAttempts, passwordCheckKey } from '../../utils/rateLimit';
import { recordSecurityEvent } from '../../utils/securityLog';

// Changing your own password requires the current one. For a user flagged
// must_change_password the "current" password is the temporary one an admin
// handed out, so the forced-change flow goes through the same check.
export default defineEventHandler(async (event) => {
  const userSession = await requireSessionUser(event);
  const body = await readJsonObject(event);

  const currentPassword = body.currentPassword;
  if (typeof currentPassword !== 'string' || currentPassword === '') {
    throw createError({ statusCode: 400, statusMessage: 'Current password is required.' });
  }
  const password = validatePassword(body.password);

  // Wrong current passwords are throttled per user, like login attempts.
  const rateLimitKey = passwordCheckKey(userSession.id);
  const { locked, retryAfterMs } = isLoginLocked(rateLimitKey);
  if (locked) {
    throw createError({
      statusCode: 429,
      statusMessage: `Too many failed attempts. Try again in ${Math.ceil((retryAfterMs || 0) / 1000 / 60)} minute(s).`
    });
  }

  const db = getDb();
  const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(userSession.id) as { password_hash: string } | undefined;
  if (!(await verifyPassword(currentPassword, row?.password_hash))) {
    recordFailedLogin(rateLimitKey);
    throw createError({ statusCode: 400, statusMessage: 'Current password is incorrect.' });
  }
  clearLoginAttempts(rateLimitKey);
  // The same password again (for a forced change: the temporary one, which
  // the admin knows) is not a change.
  if (password === currentPassword) {
    throw createError({ statusCode: 400, statusMessage: 'Choose a different password.' });
  }

  const passwordHash = await hashPassword(password);
  // The fresh session below keeps this one's "remember me" choice.
  const currentSessionId = getCookie(event, SESSION_COOKIE_NAME);
  const current = currentSessionId
    ? db.prepare('SELECT remember FROM sessions WHERE id = ?').get(currentSessionId) as { remember: number } | undefined
    : undefined;
  db.transaction(() => {
    db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(passwordHash, userSession.id);
    db.prepare('DELETE FROM api_tokens WHERE user_id = ?').run(userSession.id);
    // Every session of this user is signed out (a stolen cookie stops working)...
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userSession.id);
  })();
  recordSecurityEvent(event, 'password_changed', { userId: userSession.id, username: userSession.username, targetId: userSession.id });

  // ...and the caller gets a fresh one, so they stay signed in here.
  if (currentSessionId) {
    await createSession(userSession.id, event, { remember: current ? current.remember !== 0 : true });
  }

  return { success: true };
});
