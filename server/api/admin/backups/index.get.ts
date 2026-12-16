import { defineEventHandler } from 'h3';
import { requireAdmin } from '../../../utils/auth';
import { describeBackups } from '../../../utils/dbBackup';

/** The database backups, their settings, and whether a restore is waiting. */
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  return describeBackups(getDb());
});
