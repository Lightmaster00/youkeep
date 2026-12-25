import { defineEventHandler } from 'h3';
import { readTvApps } from '../../utils/tvApps';

/** GET /api/tv-apps: the TV app packages this server offers (for the /tv page). */
export default defineEventHandler(() => readTvApps());
