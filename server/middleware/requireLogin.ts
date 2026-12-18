import { createError, defineEventHandler, getQuery } from 'h3';
import { getUserFromSession } from '../utils/auth';
import { isLoginRequired, opensSharedItem } from '../utils/requireLogin';
import { normalizeRequestPath } from '../utils/requestPath';

// What the login page and the app's start need.
const OPEN = ['/api/auth/', '/api/settings/'];
const OPEN_EXACT = '/api/server';

export default defineEventHandler(async (event) => {
  const path = normalizeRequestPath(event.path);
  if (!path.startsWith('/api/') && !path.startsWith('/downloads')) return;
  if (path === OPEN_EXACT || OPEN.some((prefix) => path.startsWith(prefix))) return;
  const db = getDb();
  if (!isLoginRequired(db) || (await getUserFromSession(event))) return;
  if ((event.method === 'GET' || event.method === 'HEAD') && opensSharedItem(db, event.path, getQuery(event).token)) return;
  throw createError({ statusCode: 401, statusMessage: 'Unauthorized. Please log in.' });
});
