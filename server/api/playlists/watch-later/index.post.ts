import { defineEventHandler, createError } from 'h3';
import { requireUser } from '../../../utils/auth';
import { readJsonObject, optionalString, badRequest } from '../../../utils/validation';

/** Adds a video to the caller's "Watch later" (again: moves it back to the top). */
export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const body = await readJsonObject(event);
  const videoId = optionalString(body, 'videoId', { max: 200 });
  if (!videoId) badRequest('videoId is required.');

  const db = getDb();
  const video = db.prepare('SELECT id FROM videos WHERE id = ?').get(videoId);
  // A video the user may not watch answers exactly like a missing one.
  if (!video || !(await canAccessVideo(videoId, event))) {
    throw createError({ statusCode: 404, statusMessage: 'Video not found.' });
  }

  db.prepare(`
    INSERT INTO watch_later (user_id, video_id, added_at) VALUES (?, ?, ?)
    ON CONFLICT(user_id, video_id) DO UPDATE SET added_at = excluded.added_at
  `).run(user.id, videoId, Date.now());
  return { success: true };
});
