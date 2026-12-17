import { createError, defineEventHandler, getRouterParam } from 'h3';
import { canAccessMusicTrack } from '../../../../utils/auth';
import { LyricsUnavailableError, areLyricsEnabled, getTrackLyrics } from '../../../../utils/lyrics';

/** A song's lyrics: lines with their time when there are any, else plain text. */
export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id') ?? '';
  const db = getDb();
  if (!(await canAccessMusicTrack(id, event)) || !areLyricsEnabled(db)) throw createError({ statusCode: 404, statusMessage: 'Track not found.' });
  try {
    return await getTrackLyrics(db, id);
  } catch (err) {
    if (!(err instanceof LyricsUnavailableError)) throw err;
    console.warn(`[lyrics] ${err.message}`);
    throw createError({ statusCode: 502, statusMessage: 'The lyrics service could not be reached. Try again later.' });
  }
});
