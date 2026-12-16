import { defineEventHandler, createError } from 'h3';
import { getDb } from '../../../utils/db';
import { requireSessionAdmin } from '../../../utils/auth';
import { readJsonObject } from '../../../utils/validation';

/**
 * "Force two-factor authentication": when on, an account without TOTP is sent
 * to its setup page after logging in (the same pattern as the temporary
 * password).
 */
export default defineEventHandler(async (event) => {
  await requireSessionAdmin(event);
  const body = await readJsonObject(event);
  if (typeof body.enabled !== 'boolean') {
    throw createError({ statusCode: 400, statusMessage: 'enabled (boolean) is required.' });
  }
  getDb().prepare("INSERT INTO settings (key, value) VALUES ('force_totp', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(body.enabled ? '1' : '0');
  return { enabled: body.enabled };
});