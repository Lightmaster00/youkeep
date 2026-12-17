import { createError, defineEventHandler } from 'h3';
import { getUserFromSession } from '../utils/auth';
import { getScreenTime } from '../utils/childAccounts';
import { normalizeRequestPath } from '../utils/requestPath';

/** Not playback: covers, thumbnails and subtitles. */
const NOT_MEDIA = /\.(jpe?g|png|webp|gif|avif|vtt|srt)$/;

// A child account out of time (its minutes of the day, or the hours) gets no
// video or audio file any more, whatever the app shows. It cannot make API
// tokens either: they would play outside the app, where nothing is counted.
export default defineEventHandler(async (event) => {
  const path = normalizeRequestPath(event.path);
  const media = path.startsWith('/downloads') && !NOT_MEDIA.test(path) && !path.startsWith('/downloads-dearrow');
  const tokens = path === '/api/account/tokens' && event.method === 'POST';
  if (!media && !tokens) return;
  const user = await getUserFromSession(event);
  if (!user?.child) return;
  if (tokens) throw createError({ statusCode: 403, statusMessage: 'A child account cannot create API tokens.' });
  if (!getScreenTime(getDb(), user.id, user.child).allowed) {
    throw createError({ statusCode: 403, statusMessage: 'Screen time is over for now.' });
  }
});
