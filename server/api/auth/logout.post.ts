import { defineEventHandler } from 'h3';
import { destroySession, getUserFromSession } from '../../utils/auth';
import { getDb } from '../../utils/db';
import { removeDevice } from '../../utils/devices';
import { recordSecurityEvent } from '../../utils/securityLog';

/** Ends the browser's session, or disconnects the phone that asks. */
export default defineEventHandler(async (event) => {
  const user = await getUserFromSession(event);
  if (user?.deviceId) {
    const name = removeDevice(getDb(), user.id, user.deviceId);
    recordSecurityEvent(event, 'device_removed', { userId: user.id, username: user.username, deviceName: name });
  } else {
    await destroySession(event);
  }
  return { success: true };
});
