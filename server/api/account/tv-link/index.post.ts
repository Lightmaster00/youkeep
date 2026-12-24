import { createError, defineEventHandler } from 'h3';
import { requireUser } from '../../../utils/auth';
import { getDb } from '../../../utils/db';
import { assertPhone, assertReadyForDevice } from '../../../utils/devices';
import { recordSecurityEvent } from '../../../utils/securityLog';
import { answerTvLink, describeTvLink } from '../../../utils/tvLink';
import { describeAccount, type AccountRow } from '../../../utils/signIn';
import { readJsonObject } from '../../../utils/validation';

/**
 * { code, approve }: connects the waiting TV to this account, or refuses it.
 * Only from the mobile app on a phone: the TV apps are free, the mobile app
 * is what connects them. (Two-factor was asked when the phone signed in.)
 */
export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  assertPhone(getDb(), user);
  const body = await readJsonObject(event);
  const approve = body.approve === true;
  const link = describeTvLink(body.code);
  if (approve) {
    // Checked now, not when the TV next asks: a refusal there would use the code up for nothing.
    const row = getDb().prepare('SELECT * FROM users WHERE id = ?').get(user.id) as AccountRow;
    assertReadyForDevice(describeAccount(row));
  }
  if (!link || !answerTvLink(body.code, user.id, approve)) {
    throw createError({ statusCode: 404, statusMessage: 'No TV is waiting with this code. Check the code on the TV, or show a new one there.' });
  }
  recordSecurityEvent(event, approve ? 'tv_link_approved' : 'tv_link_refused', { userId: user.id, username: user.username, deviceName: link.device.name, platform: link.device.platform });
  return { success: true, device: link.device };
});
