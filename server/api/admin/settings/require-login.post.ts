import { defineEventHandler } from 'h3';
import { requireSessionAdmin } from '../../../utils/auth';
import { setLoginRequired } from '../../../utils/requireLogin';
import { badRequest, optionalBoolean, readJsonObject } from '../../../utils/validation';

/** "Visitors must sign in", on or off. */
export default defineEventHandler(async (event) => {
  await requireSessionAdmin(event);
  const enabled = optionalBoolean(await readJsonObject(event), 'enabled');
  if (enabled === undefined) badRequest('enabled (boolean) is required.');
  setLoginRequired(getDb(), enabled);
  return { enabled };
});
