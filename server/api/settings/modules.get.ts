import { defineEventHandler } from 'h3';
import { getUserFromSession } from '../../utils/auth';
import { getModuleStates } from '../../utils/modules';
import { isLoginRequired } from '../../utils/requireLogin';

/** The spaces this viewer has, and whether a visitor must sign in to see anything. */
export default defineEventHandler(async (event) => {
  try {
    const db = getDb();
    const states = getModuleStates(db);
    const child = (await getUserFromSession(event))?.child;
    return {
      ...states,
      ...(child ? { music: states.music && child.music, podcasts: states.podcasts && child.podcasts } : {}),
      ...(isLoginRequired(db) ? { loginRequired: true } : {}),
    };
  } catch {
    return { video: true, music: true, podcasts: true };
  }
});
