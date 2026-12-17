import { defineEventHandler } from 'h3';
import { getUserFromSession } from '../../utils/auth';
import { getModuleStates } from '../../utils/modules';
import { isAdminLocalOnly } from '../../utils/adminAccess';
import { clientScope } from '../../utils/clientAddress';
import { isLoginRequired } from '../../utils/requireLogin';

/** The spaces this viewer has, and whether a visitor must sign in to see anything. */
export default defineEventHandler(async (event) => {
  try {
    const db = getDb();
    const states = getModuleStates(db);
    const user = await getUserFromSession(event);
    const child = user?.child;
    return {
      ...states,
      ...(child ? { music: states.music && child.music, podcasts: states.podcasts && child.podcasts } : {}),
      ...(isLoginRequired(db) ? { loginRequired: true } : {}),
      // An administrator outside the local network: the settings page says so.
      ...(user?.role === 'admin' && clientScope(event) !== 'local' && isAdminLocalOnly(db) ? { adminClosed: true } : {}),
    };
  } catch {
    return { video: true, music: true, podcasts: true };
  }
});
