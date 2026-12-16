import { defineEventHandler, createError } from 'h3';
import { getUserFromSession } from '../utils/auth';
import { getDb } from '../utils/db';
import { isTotpSetupRequired } from '../utils/totp';
import { normalizeRequestPath } from '../utils/requestPath';

// "Force two-factor": an account without it may only reach what the setup on
// the account page needs. Enforced here, like forcePasswordChange.ts, so a
// session cookie or an API token cannot skip the page's redirect.
const ALLOWED_PREFIXES = ['/api/auth/', '/api/account/totp/', '/api/account/password', '/api/settings/'];
const ALLOWED_READ_ONLY = ['/api/account/profile'];

export default defineEventHandler(async (event) => {
  const path = normalizeRequestPath(event.path);
  const guarded = path.startsWith('/api/') || path.startsWith('/downloads');
  if (!guarded) return;
  if (ALLOWED_PREFIXES.some((prefix) => path.startsWith(prefix))) return;
  if (event.method === 'GET' && ALLOWED_READ_ONLY.some((prefix) => path.startsWith(prefix))) return;

  const user = await getUserFromSession(event);
  if (user && isTotpSetupRequired(getDb(), user.id)) {
    throw createError({ statusCode: 403, statusMessage: 'You must set up two-factor authentication first.' });
  }
});
