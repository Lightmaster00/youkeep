import { defineEventHandler } from 'h3';
import { requireSessionAdmin } from '../../../utils/auth';
import { cancelRestore, describeBackups } from '../../../utils/dbBackup';

/** Cancels a prepared restore. */
export default defineEventHandler(async (event) => {
  await requireSessionAdmin(event);
  cancelRestore();
  return describeBackups(getDb());
});
