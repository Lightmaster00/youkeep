import { createError, defineEventHandler } from 'h3';
import { requireAdmin } from '../../../utils/auth';
import { archiveCheckBlocked, describeArchive, runArchiveCheck } from '../../../utils/archiveCheck';
import { runInBackground } from '../../../utils/background';
import { badRequest, readJsonObject, requiredString } from '../../../utils/validation';

/** Starts a check (`kind`: files or youtube) in the background. */
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const kind = requiredString(await readJsonObject(event), 'kind', { max: 20 });
  if (kind !== 'files' && kind !== 'youtube') badRequest('kind must be files or youtube.');
  const blocked = archiveCheckBlocked(getDb(), kind);
  if (blocked) throw createError({ statusCode: 409, statusMessage: blocked });
  runInBackground('archiveCheck', () => runArchiveCheck(kind));
  return describeArchive(getDb());
});
