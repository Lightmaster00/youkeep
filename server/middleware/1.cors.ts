import { defineEventHandler, getHeader, getRequestHost, setHeader, setResponseStatus } from 'h3';
import { normalizeRequestPath } from '../utils/requestPath';

/*
 * TV web apps (Samsung, LG) run from the TV, not from this site: their calls
 * to the API and the files are cross-origin. They sign in with a device token
 * (Authorization header) and play signed media links, never with the site's
 * cookies, so every origin may call, without credentials:
 * `Access-Control-Allow-Origin: *` and no `Allow-Credentials` means a browser
 * never sends this site's cookies along, nor shows a cookie answer to another
 * site. The site itself, on its own origin, is untouched.
 */
export default defineEventHandler((event) => {
  const origin = getHeader(event, 'origin');
  if (!origin) return;
  const path = normalizeRequestPath(event.path);
  if (!path.startsWith('/api/') && !/^\/downloads(-music|-podcasts|-dearrow)?\//.test(path)) return;
  try {
    if (new URL(origin).host === getRequestHost(event, { xForwardedHost: false })) return;
  } catch {
    // "null" (a file:// page, a packaged TV app) and other opaque origins are cross-origin.
  }
  setHeader(event, 'Access-Control-Allow-Origin', '*');
  setHeader(event, 'Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
  if (event.method === 'OPTIONS') {
    setHeader(event, 'Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, DELETE');
    setHeader(event, 'Access-Control-Allow-Headers', 'Authorization, Content-Type, Range');
    setHeader(event, 'Access-Control-Max-Age', '600');
    setResponseStatus(event, 204);
    return '';
  }
});
