import { defineEventHandler, createError } from 'h3';
import { requireSessionAdmin } from '../../../utils/auth';
import { readJsonObject, requiredString } from '../../../utils/validation';
import { backupPath, describeBackups, prepareRestore } from '../../../utils/dbBackup';
import { recordSecurityEvent } from '../../../utils/securityLog';

/** Prepares a backup to replace the database at the next start. Nothing changes until then. */
export default defineEventHandler(async (event) => {
  const admin = await requireSessionAdmin(event);
  const name = requiredString(await readJsonObject(event), 'name', { max: 100 });
  const file = backupPath(getDb(), name);
  if (!file) throw createError({ statusCode: 404, statusMessage: 'This backup no longer exists.' });
  try {
    await prepareRestore(file);
  } catch (err) {
    console.error(`[backup] ${name} cannot be restored:`, err);
    throw createError({ statusCode: 422, statusMessage: 'This backup is damaged or unreadable: it cannot be restored.' });
  }
  recordSecurityEvent(event, 'backup_restore_prepared', { userId: admin.id, username: admin.username, backup: name });
  return describeBackups(getDb());
});
