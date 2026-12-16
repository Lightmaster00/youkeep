import { defineEventHandler } from 'h3';
import { getDb } from '../../../utils/db';
import { requireSessionUser } from '../../../utils/auth';

/** Whether two-factor is on for this account (the login page and the UI ask with it). */
export default defineEventHandler(async (event) => {
  const session = await requireSessionUser(event);
  const row = getDb().prepare('SELECT totp_enabled FROM users WHERE id = ?').get(session.id) as { totp_enabled: number } | undefined;
  return { enabled: row?.totp_enabled === 1 };
});