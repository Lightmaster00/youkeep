import { defineEventHandler } from 'h3';
import { requireUser } from '../../../utils/auth';
import { applyVideoTextLanguage } from '../../../utils/videoTranslations';

/** The caller's "Watch later" videos, newest first, without those they may no longer watch. */
export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const db = getDb();
  const videos = db.prepare(`
    SELECT
      v.id, v.title, v.description, v.duration, v.view_count, v.upload_date,
      v.download_status, v.download_progress, v.local_thumbnail_path, v.is_short,
      v.local_video_path, v.was_live, c.title AS channel_title, w.added_at
    FROM watch_later w
    JOIN videos v ON v.id = w.video_id
    JOIN channels c ON c.id = v.channel_id
    WHERE w.user_id = ?
    ORDER BY w.added_at DESC, v.id
  `).all(user.id) as { id: string }[];

  // A video hidden since, or whose channel the user lost access to, drops out.
  const visible = user.role === 'admin'
    ? videos
    : (await Promise.all(videos.map(async (v) => (await canAccessVideo(v.id, event)) ? v : null)))
        .filter((v): v is typeof videos[number] => v !== null);

  applyVideoTextLanguage(db, user, visible);
  return { videos: visible };
});
