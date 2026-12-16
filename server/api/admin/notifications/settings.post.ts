import { defineEventHandler, createError } from 'h3';
import { readJsonObject } from '../../../utils/validation';
import { setPublicUrl, getDiskLowThresholdBytes } from '../../../utils/notifications';

/** The two global notification settings: public_url and the disk threshold. */
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const body = await readJsonObject(event);
  const db = getDb();

  if (body.publicUrl !== undefined) {
    const url = typeof body.publicUrl === 'string' ? body.publicUrl.trim().replace(/\/+$/, '') : '';
    if (url !== '' && !/^https?:\/\/\S+$/i.test(url)) {
      throw createError({ statusCode: 400, statusMessage: 'The public address must be an http(s) URL, or empty.' });
    }
    setPublicUrl(db, url);
  }

  if (body.diskLowThresholdGb !== undefined && body.diskLowThresholdGb !== null && body.diskLowThresholdGb !== '') {
    const gb = Number(body.diskLowThresholdGb);
    if (!Number.isFinite(gb) || gb <= 0 || gb > 10_000) {
      throw createError({ statusCode: 400, statusMessage: 'The disk threshold must be a number of GB between 1 and 10000.' });
    }
    db.prepare("INSERT INTO settings (key, value) VALUES ('notify_disk_low_gb', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(gb));
  }

  return { publicUrl: (db.prepare("SELECT value FROM settings WHERE key = 'public_url'").get() as any)?.value ?? '', diskLowThresholdGb: Math.round(getDiskLowThresholdBytes(db) / (1024 ** 3)) };
});