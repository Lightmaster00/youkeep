import { defineEventHandler } from 'h3';
import { requireAdmin } from '../../../utils/auth';
import { setLyricsEnabled } from '../../../utils/lyrics';
import { badRequest, optionalBoolean, readJsonObject } from '../../../utils/validation';

/** Turns song lyrics (LRCLIB) on or off. */
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const enabled = optionalBoolean(await readJsonObject(event), 'enabled');
  if (enabled === undefined) badRequest('enabled (boolean) is required.');
  setLyricsEnabled(getDb(), enabled);
  return { enabled };
});
