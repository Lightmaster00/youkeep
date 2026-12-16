import { defineEventHandler } from 'h3';
import { requireAdmin } from '../../../utils/auth';
import { badRequest, optionalBoolean, readJsonObject } from '../../../utils/validation';
import { setDearrowSettings } from '../../../utils/dearrow';

/** Turns DeArrow titles and/or thumbnails on or off (a field not sent keeps its value). */
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const body = await readJsonObject(event);
  const titles = optionalBoolean(body, 'titles');
  const thumbnails = optionalBoolean(body, 'thumbnails');
  if (titles === undefined && thumbnails === undefined) badRequest('titles or thumbnails (boolean) is required.');
  return setDearrowSettings(getDb(), { titles, thumbnails });
});
