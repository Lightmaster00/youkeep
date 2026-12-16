import { defineEventHandler, createError } from 'h3';
import { requireAdmin } from '../../../utils/auth';
import { readJsonObject } from '../../../utils/validation';
import { DOWNLOAD_QUALITIES, isValidDownloadQuality } from '../../../utils/downloadQuality';

/** Sets the global default download quality for channels without their own choice. */
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const body = await readJsonObject(event);
  const quality = body.quality;
  if (!isValidDownloadQuality(quality)) {
    throw createError({ statusCode: 400, statusMessage: `quality must be one of: ${DOWNLOAD_QUALITIES.join(', ')}.` });
  }
  const db = getDb();
  db.prepare("INSERT INTO settings (key, value) VALUES ('default_download_quality', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(quality);
  return { quality };
});