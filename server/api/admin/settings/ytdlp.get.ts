import { defineEventHandler } from 'h3';
import { requireAdmin } from '../../../utils/auth';
import { describeYtdlpSettings } from '../../../utils/ytdlpOptions';

/** Cookies (whether and since when), proxy (password masked), speed limit and pauses. */
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  return describeYtdlpSettings(getDb());
});
