import { createError, defineEventHandler } from 'h3';
import { readDeviceInfo } from '../../../utils/devices';
import { addressKey } from '../../../utils/clientAddress';
import { startTvLink } from '../../../utils/tvLink';
import { getClientIp } from '../../../utils/trustProxy';
import { badRequest, readJsonObject } from '../../../utils/validation';

/** A TV asks for a code to show: { device } → { userCode, deviceCode, expiresAt, interval, page }. */
export default defineEventHandler(async (event) => {
  const body = await readJsonObject(event);
  const device = readDeviceInfo(body.device);
  if (!device) badRequest('device is required.');
  const started = startTvLink(device, addressKey(getClientIp(event)));
  if (!started.ok) throw createError({ statusCode: 429, statusMessage: 'Too many TVs are waiting to be connected. Try again in a few minutes.' });
  const { ok: _ok, ...link } = started;
  return { ...link, page: '/tv' };
});
