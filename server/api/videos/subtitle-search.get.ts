import { defineEventHandler, getQuery } from 'h3';
import { badRequest } from '../../utils/validation';
import { searchSubtitles } from '../../utils/subtitleSearch';
import { videoColumnsSql } from '../../utils/videoAccess';
import { applyVideoTextLanguage } from '../../utils/videoTranslations';

const DEFAULT_LIMIT = 8;
const MAX_LIMIT = 30;

/** Videos in which the searched words are said, with the moments (`start` in seconds, for /watch/:id?t=). */
export default defineEventHandler(async (event) => {
  const session = await getUserFromSession(event);
  const query = getQuery(event);
  const limit = query.limit === undefined ? DEFAULT_LIMIT : Number(query.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) badRequest(`limit must be between 1 and ${MAX_LIMIT}.`);

  const db = getDb();
  const { hits, hasMore } = await searchSubtitles(db, session, query.q, limit);
  const select = db.prepare(`
    SELECT ${videoColumnsSql(session)}, c.title as channel_title, c.avatar_url as channel_avatar
    FROM videos v JOIN channels c ON v.channel_id = c.id WHERE v.id = ?
  `);
  const results = hits.flatMap((hit) => {
    const video = select.get(hit.videoId) as any;
    return video ? [{ video, lang: hit.lang, moments: hit.moments }] : [];
  });
  applyVideoTextLanguage(db, session, results.map((r) => r.video));
  return { results, hasMore };
});
