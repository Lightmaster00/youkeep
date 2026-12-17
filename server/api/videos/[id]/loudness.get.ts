import { createError, defineEventHandler, getRouterParam, getQuery } from 'h3';
import { canAccessVideo } from '../../../utils/auth';
import { getLoudness } from '../../../utils/loudness';

/** How loud this file is, and how much a player should lower it to even out the volume. */
export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id') ?? '';
  const token = getQuery(event).token;
  if (!(await canAccessVideo(id, event, typeof token === 'string' ? token : undefined))) throw createError({ statusCode: 404, statusMessage: 'Video not found.' });
  return getLoudness(getDb(), 'video', id);
});
