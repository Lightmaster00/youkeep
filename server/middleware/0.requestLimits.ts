import { createError, defineEventHandler, getQuery, setHeader } from 'h3';
import { addressKey, clientScope } from '../utils/clientAddress';
import { getClientIp } from '../utils/trustProxy';
import { normalizeRequestPath } from '../utils/requestPath';
import { requestKind, takeRequest } from '../utils/requestLimits';

// First of all middlewares (files run in name order).
export default defineEventHandler((event) => {
  const remote = event.node.req.socket?.remoteAddress;
  // The page being rendered asking the API: no socket, and already counted as
  // a page. It carries the visitor's address, set below, in its context.
  if (!remote) return;
  event.context.clientAddress = remote;

  if (clientScope(event) !== 'public') return;
  const path = normalizeRequestPath(event.path);
  const kind = requestKind(path, path === '/api/videos' && Boolean(getQuery(event).q));
  if (!kind) return;
  const wait = takeRequest(kind, addressKey(getClientIp(event)));
  if (wait === 0) return;
  setHeader(event, 'Retry-After', wait);
  throw createError({ statusCode: 429, statusMessage: 'Too many requests. Wait a moment and try again.' });
});
