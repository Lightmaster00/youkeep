import { defineEventHandler } from 'h3';
import { requireAdmin } from '../../../utils/auth';
import { isLoginRequired } from '../../../utils/requireLogin';

/** Whether visitors without an account see nothing. */
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  return { enabled: isLoginRequired(getDb()) };
});
