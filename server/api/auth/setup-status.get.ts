import { defineEventHandler } from 'h3';
import { clientScope } from '../../utils/clientAddress';
import { getSetupCode } from '../../utils/setupCode';

export default defineEventHandler(async (event) => {
  const db = getDb();
  const userCount = (db.prepare('SELECT COUNT(*) as count FROM users').get() as { count: number }).count;
  const setupRequired = userCount === 0;
  // From the internet, the first account takes a code written in the log now.
  const setupCodeRequired = setupRequired && clientScope(event) === 'public';
  if (setupCodeRequired) getSetupCode();
  return setupCodeRequired ? { setupRequired, setupCodeRequired } : { setupRequired };
});
