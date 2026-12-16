import { defineEventHandler, createError } from 'h3';
import { readJsonObject, badRequest } from '../../../utils/validation';
import { getImportBatch, failedImportItems, markImportItem } from '../../../utils/importBatch';
import { enqueueSubscriptionImport } from '../../../utils/importTasks';

/** Queues the failed items of a batch again, with the same options. */
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const body = await readJsonObject(event);
  const batchId = typeof body.batchId === 'string' ? body.batchId : '';
  if (!batchId) badRequest('batchId is required.');

  const batch = getImportBatch(batchId);
  if (!batch) {
    throw createError({ statusCode: 404, statusMessage: 'This import batch is no longer tracked (the server may have restarted).' });
  }

  let retried = 0;
  for (const item of failedImportItems(batchId)) {
    markImportItem(batchId, item.key, 'queued');
    if (enqueueSubscriptionImport(batchId, item, batch.options)) retried++;
  }
  return { retried };
});