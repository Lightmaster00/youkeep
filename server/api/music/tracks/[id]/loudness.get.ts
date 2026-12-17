import { createError, defineEventHandler, getRouterParam } from 'h3';
import { canAccessMusicTrack } from '../../../../utils/auth';
import { getLoudness } from '../../../../utils/loudness';

/** How loud this file is, and how much a player should lower it to even out the volume. */
export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id') ?? '';
  if (!(await canAccessMusicTrack(id, event))) throw createError({ statusCode: 404, statusMessage: 'Track not found.' });
  return getLoudness(getDb(), 'music', id);
});
