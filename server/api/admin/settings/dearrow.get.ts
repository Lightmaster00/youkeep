import { defineEventHandler } from 'h3';
import { requireAdmin } from '../../../utils/auth';
import { getDearrowSettings } from '../../../utils/dearrow';

/** Whether DeArrow titles and thumbnails are shown. */
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  return getDearrowSettings(getDb());
});
