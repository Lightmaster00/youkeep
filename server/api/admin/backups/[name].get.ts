import fs from 'fs';
import { defineEventHandler, createError, getRouterParam, sendStream, setHeader } from 'h3';
import { requireSessionAdmin } from '../../../utils/auth';
import { backupPath } from '../../../utils/dbBackup';
import { recordSecurityEvent } from '../../../utils/securityLog';

/** Downloads a backup. It holds every account's password hash: admin browser session only. */
export default defineEventHandler(async (event) => {
  const admin = await requireSessionAdmin(event);
  const name = getRouterParam(event, 'name') ?? '';
  const file = backupPath(getDb(), name);
  if (!file) throw createError({ statusCode: 404, statusMessage: 'This backup no longer exists.' });
  recordSecurityEvent(event, 'backup_downloaded', { userId: admin.id, username: admin.username, backup: name });
  setHeader(event, 'Content-Type', 'application/vnd.sqlite3');
  setHeader(event, 'Content-Disposition', `attachment; filename="${name}"`);
  setHeader(event, 'Content-Length', fs.statSync(file).size);
  return sendStream(event, fs.createReadStream(file));
});
