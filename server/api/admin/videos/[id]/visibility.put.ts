import { defineEventHandler, readBody, createError } from 'h3';
import { isStricter } from '../../../../utils/videoAccess';

export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const videoId = event.context.params?.id;
  const body = await readBody(event);
  const { visibility } = body || {};

  if (!videoId) {
    throw createError({ statusCode: 400, statusMessage: 'A video ID is required.' });
  }

  if (!visibility || !['public', 'private', 'ultra_private'].includes(visibility)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid visibility level.' });
  }

  const db = getDb();
  // Restricting a video also ends the share links made while it was open.
  const before = db.prepare('SELECT visibility FROM videos WHERE id = ?').get(videoId) as { visibility: string | null } | undefined;
  db.prepare(`UPDATE videos SET visibility = ?${isStricter(visibility, before?.visibility) ? ', share_token = NULL' : ''} WHERE id = ?`).run(visibility, videoId);

  return { success: true };
});
