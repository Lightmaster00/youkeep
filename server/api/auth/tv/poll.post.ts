import { createError, defineEventHandler, setResponseStatus } from 'h3';
import { getDb } from '../../../utils/db';
import { pollTvLink } from '../../../utils/tvLink';
import { finishSignIn, type AccountRow } from '../../../utils/signIn';
import { readJsonObject } from '../../../utils/validation';

/**
 * The TV asks with its secret, every `interval` seconds: 202 while nobody has
 * answered, 410 once refused or expired, and the sign-in answer of a phone
 * (a device token) once approved.
 */
export default defineEventHandler(async (event) => {
  const body = await readJsonObject(event);
  const result = pollTvLink(body.deviceCode);
  if (result.state === 'pending') {
    setResponseStatus(event, 202);
    return { pending: true };
  }
  if (result.state === 'gone') throw createError({ statusCode: 410, statusMessage: 'This code was refused or has expired. Show a new one.' });
  const user = getDb().prepare('SELECT * FROM users WHERE id = ?').get(result.userId) as AccountRow | undefined;
  if (!user) throw createError({ statusCode: 410, statusMessage: 'This account no longer exists.' });
  return finishSignIn(event, user, { remember: false, device: result.device });
});
