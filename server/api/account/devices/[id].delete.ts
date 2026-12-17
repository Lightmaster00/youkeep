import { createError, defineEventHandler, getRouterParam } from 'h3';
import { requireSessionUser } from '../../../utils/auth';
import { getDb } from '../../../utils/db';
import { removeDevice } from '../../../utils/devices';
import { recordSecurityEvent } from '../../../utils/securityLog';

export default defineEventHandler(async (event) => {
  const user = await requireSessionUser(event);
  const name = removeDevice(getDb(), user.id, getRouterParam(event, 'id') ?? '');
  if (name === null) throw createError({ statusCode: 404, statusMessage: 'Phone not found.' });
  recordSecurityEvent(event, 'device_removed', { userId: user.id, username: user.username, deviceName: name });
  return { success: true };
});
