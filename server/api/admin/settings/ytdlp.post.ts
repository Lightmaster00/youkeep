import { defineEventHandler } from 'h3';
import { requireSessionAdmin } from '../../../utils/auth';
import { badRequest, optionalInteger, optionalString, readJsonObject } from '../../../utils/validation';
import {
  MAX_SLEEP_INTERVAL_S, MAX_SLEEP_REQUESTS_S, deleteCookies, describeYtdlpSettings, getYtdlpOptions, isMaskedProxy, maskProxy,
  normalizeLimitRate, proxyProblem, saveCookies, setYtdlpOptions, type YtdlpOptions,
} from '../../../utils/ytdlpOptions';

/**
 * Changes how yt-dlp reaches YouTube (a field not sent keeps its value).
 * `cookies` is the text of a cookies.txt file, '' to delete the stored ones.
 * The proxy is shown with its password masked: sent back as shown, it is kept.
 */
export default defineEventHandler(async (event) => {
  // Cookies and proxy passwords are credentials: not with an API token.
  await requireSessionAdmin(event);
  const body = await readJsonObject(event);
  const db = getDb();
  const changes: Partial<YtdlpOptions> = {};

  const proxy = optionalString(body, 'proxy', { max: 500 });
  if (proxy !== undefined && proxy !== maskProxy(getYtdlpOptions(db).proxy)) {
    if (isMaskedProxy(proxy)) badRequest('Type the proxy password again to change the address.');
    const problem = proxy ? proxyProblem(proxy) : null;
    if (problem) badRequest(problem);
    changes.proxy = proxy;
  }

  const limitRate = optionalString(body, 'limitRate', { max: 20 });
  if (limitRate !== undefined) {
    const normalized = normalizeLimitRate(limitRate);
    if (normalized === null) badRequest('The speed limit must look like 5M or 500K (per second).');
    changes.limitRate = normalized;
  }

  changes.sleepInterval = optionalInteger(body, 'sleepInterval', { min: 0, max: MAX_SLEEP_INTERVAL_S });
  changes.sleepRequests = optionalInteger(body, 'sleepRequests', { min: 0, max: MAX_SLEEP_REQUESTS_S });

  // Validated last, stored first: a refused file changes nothing else.
  const cookies = optionalString(body, 'cookies', { max: 900_000, trim: false });
  if (cookies === '') deleteCookies();
  else if (cookies !== undefined) {
    const problem = saveCookies(cookies);
    if (problem) badRequest(problem);
  }
  setYtdlpOptions(db, changes);
  return describeYtdlpSettings(db);
});
