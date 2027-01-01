import { defineEventHandler, getQuery } from 'h3';
import { getUserFromSession } from '../../../utils/auth';
import { requestedSort } from '../../../utils/mediaSorts';
import { discoverInt, listLibraryTracks } from '../../../utils/musicDiscover';

// Every song of the library the caller may see: filtered (genre, language, year),
// sorted and paged for "Load more".
export default defineEventHandler(async (event) => {
  const session = await getUserFromSession(event);
  const query = getQuery(event);
  const { items, total } = listLibraryTracks(getDb(), session, {
    genre: query.genre ? String(query.genre) : null,
    language: query.language ? String(query.language) : null,
    year: query.year ? discoverInt(query.year, 0, 0, 9999) : null,
  }, requestedSort('tracks', query.sort), discoverInt(query.limit, 30, 1, 100), discoverInt(query.offset, 0, 0, Number.MAX_SAFE_INTEGER));
  return { tracks: items, total };
});
