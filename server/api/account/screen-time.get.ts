import { defineEventHandler } from 'h3';
import { requireUser } from '../../utils/auth';
import { getScreenTime } from '../../utils/childAccounts';

/** A child account's playback time left now; null for any other account. */
export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  return { screenTime: user.child ? getScreenTime(getDb(), user.id, user.child) : null };
});
