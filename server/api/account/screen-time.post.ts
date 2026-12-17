import { defineEventHandler } from 'h3';
import { requireUser } from '../../utils/auth';
import { addScreenTime, getScreenTime } from '../../utils/childAccounts';
import { badRequest, optionalInteger, readJsonObject } from '../../utils/validation';

/** Seconds a child account just played, then what is left. */
export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const seconds = optionalInteger(await readJsonObject(event), 'seconds', { min: 0, max: 3600 });
  if (seconds === undefined) badRequest('seconds is required.');
  if (!user.child) return { screenTime: null };
  const db = getDb();
  addScreenTime(db, user.id, seconds);
  return { screenTime: getScreenTime(db, user.id, user.child) };
});
