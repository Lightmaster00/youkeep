import { defineEventHandler, createError } from 'h3';
import { getDb } from '../../../../utils/db';
import { planChannelPrune } from '../../../../utils/retention';

/**
 * What a retention pass would remove from this channel — the "Preview" button.
 * Lists the videos only; nothing is deleted here.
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

  const items = planChannelPrune(db, channelId).map(({ id, title, reason }) => ({ id, title, reason }));
  return { items };
});