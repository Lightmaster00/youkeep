import { defineEventHandler, createError } from 'h3';
import { getImportBatch } from '../../../../utils/importBatch';

/** The tracking screen polls this: "34 / 120 imported, 2 failed" and the reasons. */
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const batchId = event.context.params?.id;
  if (!batchId) {
    throw createError({ statusCode: 400, statusMessage: 'Batch ID is required.' });
  }
  const batch = getImportBatch(batchId);
  if (!batch) {
    throw createError({ statusCode: 404, statusMessage: 'This import batch is no longer tracked (the server may have restarted).' });
  }
  return batch;
});