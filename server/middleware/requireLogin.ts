import { createError, defineEventHandler, getQuery } from 'h3';
import { getUserFromSession } from '../utils/auth';
import { isLoginRequired, isShareToken } from '../utils/requireLogin';
import { normalizeRequestPath } from '../utils/requestPath';

// What the login page and the app's start need.
const OPEN = ['/api/auth/', '/api/settings/'];
// What a share link opens.
const SHARED = ['/api/videos/', '/api/playlists/', '/downloads/'];

export default defineEventHandler(async (event) => {
  const path = normalizeRequestPath(event.path);
  if (!path.startsWith('/api/') && !path.startsWith('/downloads')) return;
  if (OPEN.some((prefix) => path.startsWith(prefix))) return;
  const db = getDb();
  if (!isLoginRequired(db) || (await getUserFromSession(event))) return;
  if (event.method === 'GET' && SHARED.some((prefix) => path.startsWith(prefix)) && isShareToken(db, getQuery(event).token)) return;
  throw createError({ statusCode: 401, statusMessage: 'Unauthorized. Please log in.' });
});
