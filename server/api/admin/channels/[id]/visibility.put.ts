import { defineEventHandler, readBody, createError } from 'h3';
import { isStricter } from '../../../../utils/videoAccess';

export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const channelId = event.context.params?.id;
  const body = await readBody(event);
  const { visibility } = body || {};

  if (!channelId) {
    throw createError({ statusCode: 400, statusMessage: 'A channel ID is required.' });
  }

  if (!visibility || !['public', 'private', 'ultra_private'].includes(visibility)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid visibility level.' });
  }

  const db = getDb();
  const before = db.prepare('SELECT visibility FROM channels WHERE id = ?').get(channelId) as { visibility: string | null } | undefined;
  db.transaction(() => {
    db.prepare('UPDATE channels SET visibility = ? WHERE id = ?').run(visibility, channelId);
    // Restricting a channel also ends the share links to its videos.
    if (isStricter(visibility, before?.visibility)) db.prepare('UPDATE videos SET share_token = NULL WHERE channel_id = ?').run(channelId);
  })();

  return { success: true };
});
