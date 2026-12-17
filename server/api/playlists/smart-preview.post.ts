import { defineEventHandler } from 'h3';
import { requireUser } from '../../utils/auth';
import { readVideoRules, smartVideoIds } from '../../utils/smartPlaylists';
import { readJsonObject } from '../../utils/validation';

/** How many items these rules find now, for the form. */
export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const { rules } = await readJsonObject(event);
  return { count: smartVideoIds(getDb(), user, readVideoRules(rules)).length };
});
