import { createError, defineEventHandler } from 'h3';
import { requireSessionAdmin } from '../../../utils/auth';
import { setAdminLocalOnly } from '../../../utils/adminAccess';
import { clientScope } from '../../../utils/clientAddress';
import { getDb } from '../../../utils/db';
import { badRequest, optionalBoolean, readJsonObject } from '../../../utils/validation';

/** "Administration from the local network only", on or off. */
export default defineEventHandler(async (event) => {
  await requireSessionAdmin(event);
  const enabled = optionalBoolean(await readJsonObject(event), 'enabled');
  if (enabled === undefined) badRequest('enabled (boolean) is required.');
  // Turning it on from outside would shut the door on whoever does it.
  if (enabled && clientScope(event) !== 'local') {
    throw createError({ statusCode: 409, statusMessage: 'Turn this on from your local network: from here, it would lock you out of these settings.' });
  }
  setAdminLocalOnly(getDb(), enabled);
  return { enabled };
});
