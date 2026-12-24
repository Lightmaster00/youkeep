import { createError, defineEventHandler, getQuery } from 'h3';
import { requireUser } from '../../../utils/auth';
import { getDb } from '../../../utils/db';
import { assertPhone } from '../../../utils/devices';
import { describeTvLink } from '../../../utils/tvLink';

/** Which TV a code belongs to, for the mobile app to show before the yes. */
export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  assertPhone(getDb(), user);
  const link = describeTvLink(getQuery(event).code);
  if (!link) throw createError({ statusCode: 404, statusMessage: 'No TV is waiting with this code. Check the code on the TV, or show a new one there.' });
  return link;
});
