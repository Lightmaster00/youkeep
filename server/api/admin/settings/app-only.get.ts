import { defineEventHandler } from 'h3';
import { requireAdmin } from '../../../utils/auth';
import { getDb } from '../../../utils/db';
import { isAppOnly } from '../../../utils/devices';

export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  return { enabled: isAppOnly(getDb()) };
});
