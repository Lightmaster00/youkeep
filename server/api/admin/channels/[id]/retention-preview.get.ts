import { defineEventHandler, createError, getQuery } from 'h3';
import { getDb } from '../../../../utils/db';
import { planChannelPrune, RETENTION_KEEP_LAST_MAX, RETENTION_MAX_AGE_DAYS_MAX } from '../../../../utils/retention';
import { readRetentionSettings } from '../../../../utils/retentionLimits';
import { badRequest } from '../../../../utils/validation';

/**
 * What a retention pass would remove from this channel — the "Preview" button.
 * Lists the videos only; nothing is deleted here. Query: keepLast, maxAgeDays
 * (empty = off) and shortsSeparate (0/1), as typed in the form; without them,
 * the saved limits.
 */
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const channelId = event.context.params?.id;
  if (!channelId) {
    throw createError({ statusCode: 400, statusMessage: 'Channel ID is required.' });
  }

  const db = getDb();
  const channel = db.prepare('SELECT id FROM channels WHERE id = ?').get(channelId);
  if (!channel) {
    throw createError({ statusCode: 404, statusMessage: 'Channel not found.' });
  }

  const query = getQuery(event);
  const limit = (name: string, max: number): number | null => {
    const raw = query[name];
    if (raw === undefined || raw === '') return null;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 1 || value > max) badRequest(`${name} must be an integer between 1 and ${max}, or empty.`);
    return value;
  };
  const typed = query.keepLast !== undefined || query.maxAgeDays !== undefined;
  const settings = typed
    ? { keepLast: limit('keepLast', RETENTION_KEEP_LAST_MAX), maxAgeDays: limit('maxAgeDays', RETENTION_MAX_AGE_DAYS_MAX), shortsSeparate: query.shortsSeparate !== '0' }
    : readRetentionSettings(db, channelId);

  const items = planChannelPrune(db, channelId, Date.now(), settings).map(({ id, title, reason }) => ({ id, title, reason }));
  return { items };
});
