import { defineEventHandler } from 'h3';
import { requireSessionAdmin } from '../../../utils/auth';
import { getDb } from '../../../utils/db';
import { setAppOnly } from '../../../utils/devices';
import { isLoginRequired, setLoginRequired } from '../../../utils/requireLogin';
import { badRequest, optionalBoolean, readJsonObject } from '../../../utils/validation';

/** "Site and app only", on or off. On, visitors must sign in too. */
export default defineEventHandler(async (event) => {
  await requireSessionAdmin(event);
  const enabled = optionalBoolean(await readJsonObject(event), 'enabled');
  if (enabled === undefined) badRequest('enabled (boolean) is required.');
  const db = getDb();
  setAppOnly(db, enabled);
  if (enabled) setLoginRequired(db, true);
  return { enabled, loginRequired: isLoginRequired(db) };
});
