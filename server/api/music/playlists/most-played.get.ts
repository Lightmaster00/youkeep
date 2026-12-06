import { defineEventHandler } from 'h3';
import { getUserFromSession } from '../../../utils/auth';
import { musicVisibilityClause } from '../../../utils/musicVisibility';

export default defineEventHandler(async (event) => {
  const session = await getUserFromSession(event);
  if (!session) {
    return { tracks: [] };
  }

  const db = getDb();
  const clause = musicVisibilityClause(session);

  // Aggregate the user's play counts per track FIRST, then join. The inner
  // GROUP BY walks idx_music_play_history_user_track (user_id, track_id) in
  // index order — no temp b-tree for grouping, and only one join per DISTINCT
  // track instead of one per play event (a heavy listener has tens of
  // thousands of them). t.id breaks count ties deterministically.
  const rows = db.prepare(`
    SELECT t.id, t.title, t.track_number, t.genre, t.language, t.duration,
           t.local_file_path, t.local_thumbnail_path, t.has_clip, t.artist_id, a.name as artist_name,
           hc.play_count
    FROM (
      SELECT track_id, COUNT(*) AS play_count
      FROM music_play_history
      WHERE user_id = ?
      GROUP BY track_id
    ) hc
    JOIN music_tracks t ON t.id = hc.track_id AND t.download_status = 'completed'
    JOIN music_artists a ON t.artist_id = a.id
    ${clause ? `WHERE ${clause}` : ''}
    ORDER BY hc.play_count DESC, t.id ASC
    LIMIT 30
  `).all(session.id);

  return { tracks: rows };
});