import { defineEventHandler, createError } from 'h3';
import { deleteVideoCompletely } from '../../../utils/videoDeletion';
import { isTidyRunning } from '../../../utils/videoTidy';

export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const videoId = event.context.params?.id;

  if (!videoId) {
    throw createError({ statusCode: 400, statusMessage: 'Video ID is required.' });
  }
  if (isTidyRunning()) {
    throw createError({ statusCode: 409, statusMessage: 'Library files are being tidied. Try again when it has finished.' });
  }

  // The same deletion retention pruning uses: row + every file on disk. The
  // downloader functions are passed in so both callers share one logic.
  const result = deleteVideoCompletely(videoId, { cancelDownload, getDownloadsDir, sanitizeFolderName });
  if (!result) {
    throw createError({ statusCode: 404, statusMessage: 'Video not found.' });
  }
  return result;
});