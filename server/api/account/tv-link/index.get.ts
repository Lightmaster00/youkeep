import { createError, defineEventHandler, getQuery } from 'h3';
import { requireSessionUser } from '../../../utils/auth';
import { describeTvLink } from '../../../utils/tvLink';

/** Which TV a code belongs to, for the /tv page to show before the yes. */
export default defineEventHandler(async (event) => {
  await requireSessionUser(event);
  const link = describeTvLink(getQuery(event).code);
  if (!link) throw createError({ statusCode: 404, statusMessage: 'No TV is waiting with this code. Check the code on the TV, or show a new one there.' });
  return link;
});
