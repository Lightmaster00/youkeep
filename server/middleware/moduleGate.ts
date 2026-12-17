import { defineEventHandler, createError } from 'h3';
import { getUserFromSession } from '../utils/auth';
import { moduleForPath, isModuleEnabled } from '../utils/modules';
import { normalizeRequestPath } from '../utils/requestPath';

export default defineEventHandler(async (event) => {
  const path = (event.path || '').split('?')[0] ?? '';
  const moduleId = moduleForPath(normalizeRequestPath(path));
  if (!moduleId) return;

  // A child account without Music or Podcasts: as if the module were off.
  const child = moduleId === 'video' ? null : (await getUserFromSession(event).catch(() => null))?.child;
  if (child && moduleId !== 'video' && !child[moduleId]) {
    throw createError({ statusCode: 404, statusMessage: `Cannot find any route matching ${path}.` });
  }

  let enabled = true;
  try {
    enabled = isModuleEnabled(getDb(), moduleId);
  } catch {
    enabled = true;
  }
  if (enabled) return;

  try {
    const session = await getUserFromSession(event);
    if (session?.role === 'admin') return;
  } catch {
    return;
  }

  throw createError({ statusCode: 404, statusMessage: `Cannot find any route matching ${path}.` });
});
