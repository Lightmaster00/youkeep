import { createError, defineEventHandler } from 'h3';
import { requireAdmin } from '../../../utils/auth';
import { describeArchive, redownloadVideos } from '../../../utils/archiveCheck';
import { runInBackground } from '../../../utils/background';
import { isWipeInProgress } from '../../../utils/libraryWipe';
import { startQueueWorker } from '../../../utils/queueWorker';
import { badRequest, readJsonObject } from '../../../utils/validation';
import { isTidyRunning } from '../../../utils/videoTidy';

/** YouTube is asked about the damaged ones first, which takes a few seconds each. */
const MAX_IDS = 10;

/** Downloads missing or damaged videos again (`ids`, at most 10). */
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const { ids } = await readJsonObject(event);
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_IDS || !ids.every((id) => typeof id === 'string')) {
    badRequest(`ids must list 1 to ${MAX_IDS} videos.`);
  }
  if (isWipeInProgress() || isTidyRunning()) throw createError({ statusCode: 409, statusMessage: 'The library is being changed. Try again once it is done.' });
  const db = getDb();
  const result = await redownloadVideos(db, ids as string[]);
  if (result.queued.length > 0) runInBackground('startQueueWorker', () => startQueueWorker());
  return { ...describeArchive(db), ...result };
});
