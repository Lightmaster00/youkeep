import { defineEventHandler, createError } from 'h3';
import { requireAdmin } from '../../../utils/auth';
import { describeBackups, runBackup } from '../../../utils/dbBackup';

/** Saves the database now. */
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  try {
    await runBackup();
  } catch (err) {
    throw createError({ statusCode: 500, statusMessage: 'The backup failed.', data: { reason: (err as Error)?.message } });
  }
  return describeBackups(getDb());
});
