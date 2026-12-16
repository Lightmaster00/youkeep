import { defineEventHandler } from 'h3';
import { getDb } from '../../../utils/db';
import { requireSessionAdmin } from '../../../utils/auth';

/** Whether "force two-factor authentication" is on (see force-totp.post.ts). */
export default defineEventHandler(async (event) => {
  await requireSessionAdmin(event);
  const row = getDb().prepare("SELECT value FROM settings WHERE key = 'force_totp'").get() as { value?: string } | undefined;
  return { enabled: row?.value === '1' };
});