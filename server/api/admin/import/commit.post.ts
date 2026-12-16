import { defineEventHandler } from 'h3';
import { readJsonObject, optionalBoolean, optionalEnum, badRequest, SYNC_STATUSES, VISIBILITIES } from '../../../utils/validation';
import { isValidDownloadQuality } from '../../../utils/downloadQuality';
import { normalizeDateAfter } from '../../../utils/downloader';
import { createImportBatch, type ImportBatchItem, type ImportBatchOptions } from '../../../utils/importBatch';
import { enqueueSubscriptionImport } from '../../../utils/importTasks';

const HTTP_URL = /^https?:\/\/\S+$/i;

/** A sanity cap well above any real export; the 1 MiB body limit is the real one. */
const MAX_IMPORT_ITEMS = 5_000;

/**
 * Follows what the admin selected in the preview: every item goes into the
 * background import queue (two at a time), with the common options. A channel
 * or feed already followed is skipped, never modified; channels are created in
 * sync pause by default so hundreds of listings do not start at once.
 */
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const body = await readJsonObject(event);

  // --- The common options ---------------------------------------------------
  const rawOptions = (body.options ?? {}) as Record<string, unknown>;
  if (typeof rawOptions !== 'object' || rawOptions === null) badRequest('options must be an object.');
  const downloadVideos = optionalBoolean(rawOptions, 'downloadVideos');
  const downloadShorts = optionalBoolean(rawOptions, 'downloadShorts');
  const downloadLives = optionalBoolean(rawOptions, 'downloadLives');

  let dateAfter: string | null | undefined;
  if (rawOptions.dateAfter !== undefined && rawOptions.dateAfter !== null && rawOptions.dateAfter !== '') {
    dateAfter = normalizeDateAfter(String(rawOptions.dateAfter));
    if (!dateAfter) badRequest('The date must be YYYY-MM-DD.');
  }

  const visibility = optionalEnum(rawOptions, 'visibility', VISIBILITIES);
  // Paused by default: the listings start one batch at a time, not all at once.
  const syncStatus = optionalEnum(rawOptions, 'syncStatus', SYNC_STATUSES) ?? 'paused';

  let quality: string | undefined;
  if (rawOptions.quality !== undefined && rawOptions.quality !== null && rawOptions.quality !== '') {
    if (!isValidDownloadQuality(rawOptions.quality)) badRequest('quality must be one of the known download qualities.');
    quality = rawOptions.quality as string;
  }

  const options: ImportBatchOptions = {
    ...(downloadVideos !== undefined ? { downloadVideos } : {}),
    ...(downloadShorts !== undefined ? { downloadShorts } : {}),
    ...(downloadLives !== undefined ? { downloadLives } : {}),
    ...(dateAfter !== undefined ? { dateAfter } : {}),
    ...(visibility !== undefined ? { visibility } : {}),
    syncStatus,
    ...(quality !== undefined ? { quality } : {}),
  };

  // --- The selected items ---------------------------------------------------
  const rawItems = body.items;
  if (!Array.isArray(rawItems) || rawItems.length === 0) badRequest('Select at least one channel or feed to import.');
  if (rawItems.length > MAX_IMPORT_ITEMS) badRequest(`At most ${MAX_IMPORT_ITEMS} items per import.`);

  const db = getDb();
  const queued: Omit<ImportBatchItem, 'status'>[] = [];
  let skipped = 0;
  for (const raw of rawItems) {
    const item = (raw ?? {}) as Record<string, unknown>;
    const kind = item.kind;
    if (kind !== 'channel' && kind !== 'feed') badRequest('Each item must be a channel or a feed.');
    const url = typeof item.url === 'string' ? item.url.trim() : '';
    if (!HTTP_URL.test(url)) badRequest(`The address of "${String(item.name ?? url).slice(0, 80)}" is not an http(s) URL.`);
    const name = typeof item.name === 'string' && item.name.trim() !== '' ? item.name.trim() : url;
    const channelId = kind === 'channel' && typeof item.channelId === 'string' && item.channelId.trim() !== '' ? item.channelId.trim() : undefined;

    // Already followed: ignored, never modified (the preview showed it too).
    const alreadyFollowed = kind === 'channel'
      ? !!channelId && !!db.prepare('SELECT 1 FROM channels WHERE id = ?').get(channelId)
      : !!db.prepare('SELECT 1 FROM podcast_shows WHERE feed_url = ?').get(url);
    if (alreadyFollowed) { skipped++; continue; }

    queued.push({
      key: kind === 'channel' ? `import:channel:${channelId ?? url}` : `import:feed:${url}`,
      kind, name, url, ...(channelId ? { channelId } : {}),
    });
  }
  if (queued.length === 0) {
    return { batchId: null, queued: 0, skipped };
  }

  const batch = createImportBatch(options, queued);
  for (const item of batch.items) enqueueSubscriptionImport(batch.id, item, options);

  return { batchId: batch.id, queued: batch.items.length, skipped };
});

