import { defineEventHandler } from 'h3';
import { requireUser } from '../../../utils/auth';
import { badRequest } from '../../../utils/validation';

/** Removes a video from the caller's "Watch later"; removing one that is not there is fine. */
export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const videoId = event.context.params?.videoId;
  if (!videoId) badRequest('videoId is required.');
  getDb().prepare('DELETE FROM watch_later WHERE user_id = ? AND video_id = ?').run(user.id, videoId);
  return { success: true };
});
