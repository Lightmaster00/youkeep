import { defineEventHandler } from 'h3';
import { requireAdmin } from '../../../utils/auth';
import { describeArchive } from '../../../utils/archiveCheck';

/** What the archive checks found, their settings and the one running. */
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  return describeArchive(getDb());
});
