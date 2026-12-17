import { defineEventHandler } from 'h3';
import { isSecureRequest, requireAdmin } from '../../utils/auth';
import { isAdminLocalOnly } from '../../utils/adminAccess';
import { isProxyUntrusted } from '../../utils/clientAddress';
import { getDb } from '../../utils/db';
import { isLoginRequired } from '../../utils/requireLogin';

/** What to have in place before YouKeep is reachable from the internet. */
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const db = getDb();
  const adminsWithoutTwoFactor = (db.prepare("SELECT username FROM users WHERE role = 'admin' AND totp_enabled = 0 ORDER BY username").all() as { username: string }[]).map((u) => u.username);
  return {
    /** Only says how this very request came in. */
    https: isSecureRequest(event),
    proxyTrusted: !isProxyUntrusted(event),
    loginRequired: isLoginRequired(db),
    adminsWithoutTwoFactor,
    adminLocalOnly: isAdminLocalOnly(db),
  };
});
