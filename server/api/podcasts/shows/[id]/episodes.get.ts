import { defineEventHandler, createError, getQuery } from 'h3';
import { canAccessPodcastShow } from '../../../../utils/auth';
import { orderBySql, requestedSort } from '../../../../utils/mediaSorts';

export default defineEventHandler(async (event) => {
  const showId = event.context.params?.id;

  if (!showId) {
    throw createError({ statusCode: 400, statusMessage: 'Show ID is required.' });
  }

  const db = getDb();

  const showExists = db.prepare('SELECT id FROM podcast_shows WHERE id = ?').get(showId);
  if (!showExists) {
    throw createError({ statusCode: 404, statusMessage: 'Show not found.' });
  }

  const hasAccess = await canAccessPodcastShow(showId, event);
  if (!hasAccess) {
    // Hidden from this viewer: same answer as a missing show.
    throw createError({ statusCode: 404, statusMessage: 'Show not found.' });
  }

  const query = getQuery(event);
  const limit = Math.min(200, Math.max(1, parseInt(String(query.limit ?? '50'), 10) || 50));
  const offset = Math.max(0, parseInt(String(query.offset ?? '0'), 10) || 0);

  const totalRow = db.prepare(`
    SELECT COUNT(*) as cnt FROM podcast_episodes WHERE show_id = ?
  `).get(showId) as { cnt: number };

  // Unlike music's tracks endpoint, this does NOT filter to
  // download_status = 'completed': the episode list deliberately surfaces
  // pending/downloading/failed episodes with a status badge.
  //
  // pub_date is TEXT (the raw RSS date string), so ordering on it directly
  // is unreliable across feeds — order by created_at DESC (ingestion order,
  // which follows feed order, newest first) with episode/season number as a
  // stable tiebreaker. "(x IS NULL) ASC" forces NULLs last regardless of the
  // primary column's sort direction.
  const episodes = db.prepare(`
    SELECT e.id, e.show_id, e.title, e.description, e.episode_number, e.season_number,
           e.duration, e.pub_date, e.download_status, e.local_file_path
    FROM podcast_episodes e
    WHERE e.show_id = ?
    ${orderBySql(db, 'episodes', requestedSort('episodes', query.sort), `e.created_at DESC,
             (e.season_number IS NULL) ASC, e.season_number DESC,
             (e.episode_number IS NULL) ASC, e.episode_number DESC`)}
    LIMIT ? OFFSET ?
  `).all(showId, limit, offset);

  return { episodes, total: totalRow.cnt };
});
