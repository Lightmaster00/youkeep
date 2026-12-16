import { defineEventHandler } from 'h3';
import { requireAdmin } from '../../../utils/auth';
import { cancelArchiveCheck, describeArchive } from '../../../utils/archiveCheck';

/** Stops the running check. What it already found stays. */
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  cancelArchiveCheck();
  return describeArchive(getDb());
});
