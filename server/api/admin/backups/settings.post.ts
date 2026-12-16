import path from 'path';
import { defineEventHandler } from 'h3';
import { requireSessionAdmin } from '../../../utils/auth';
import { badRequest, optionalBoolean, optionalInteger, optionalString, readJsonObject } from '../../../utils/validation';
import { BACKUP_KEEP_MAX, describeBackups, setBackupSettings } from '../../../utils/dbBackup';
import { isDirWritable, normalizeCustomSavePath } from '../../../utils/downloadFolders';

/** Turns nightly backups on or off, how many are kept and where (a field not sent keeps its value). */
export default defineEventHandler(async (event) => {
  // Writes files to a folder of the server: not with an API token.
  await requireSessionAdmin(event);
  const body = await readJsonObject(event);
  const enabled = optionalBoolean(body, 'enabled');
  const keep = optionalInteger(body, 'keep', { min: 1, max: BACKUP_KEEP_MAX });
  const typed = optionalString(body, 'dir', { max: 1024 });
  let dir = typed;
  if (typed) {
    const normalized = normalizeCustomSavePath(typed);
    if (!normalized) badRequest('The folder must be an absolute path (for example /backups).');
    if (!isDirWritable(normalized)) badRequest('The folder does not exist or is not writable. Create it (or mount the share) first.');
    dir = path.resolve(normalized);
  }
  setBackupSettings(getDb(), { enabled, keep, dir });
  return describeBackups(getDb());
});
