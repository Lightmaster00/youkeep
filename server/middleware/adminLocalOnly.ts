import { createError, defineEventHandler } from 'h3';
import { ADMIN_LOCAL_ONLY_MESSAGE, isAdminLocalOnly } from '../utils/adminAccess';
import { clientScope } from '../utils/clientAddress';
import { getDb } from '../utils/db';
import { normalizeRequestPath } from '../utils/requestPath';

export default defineEventHandler((event) => {
  if (!normalizeRequestPath(event.path).startsWith('/api/admin/')) return;
  if (clientScope(event) === 'local' || !isAdminLocalOnly(getDb())) return;
  throw createError({ statusCode: 403, statusMessage: ADMIN_LOCAL_ONLY_MESSAGE });
});
