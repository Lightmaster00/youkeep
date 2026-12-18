import { createError, defineEventHandler } from 'h3';
import { getDb } from '../../../utils/db';
import { readDeviceInfo, redeemPairing } from '../../../utils/devices';
import { isLoginLocked, pairingIpKey, recordFailedLogin } from '../../../utils/rateLimit';
import { finishSignIn, type AccountRow } from '../../../utils/signIn';
import { getClientIp } from '../../../utils/trustProxy';
import { badRequest, readJsonObject } from '../../../utils/validation';

/** The phone's side of the QR code: { code, device } for a token. */
export default defineEventHandler(async (event) => {
  const key = pairingIpKey(getClientIp(event));
  if (isLoginLocked(key).locked) throw createError({ statusCode: 429, statusMessage: 'Too many failed attempts. Try again later.' });
  const body = await readJsonObject(event);
  const device = readDeviceInfo(body.device);
  if (!device) badRequest('device is required.');
  const userId = redeemPairing(body.code);
  const user = userId && (getDb().prepare('SELECT * FROM users WHERE id = ?').get(userId) as AccountRow | undefined);
  if (!user) {
    recordFailedLogin(key);
    throw createError({ statusCode: 401, statusMessage: 'This code has expired or was already used. Show a new one on the site.' });
  }
  return finishSignIn(event, user, { remember: false, device });
});
