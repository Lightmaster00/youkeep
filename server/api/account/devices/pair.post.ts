import { defineEventHandler } from 'h3';
import { requireSessionUser } from '../../../utils/auth';
import { getDb } from '../../../utils/db';
import { assertFreshTwoFactor, startPairing } from '../../../utils/devices';

/** The site's side of the QR code: a code for the signed-in account. */
export default defineEventHandler(async (event) => {
  const user = await requireSessionUser(event);
  assertFreshTwoFactor(getDb(), event, 'Two-factor is on: sign in to the site again with your code, then show the QR code.');
  return startPairing(user.id);
});
