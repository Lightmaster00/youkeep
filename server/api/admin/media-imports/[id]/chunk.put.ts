import { defineEventHandler, getHeader, getQuery, getRouterParam } from 'h3';
import { requireAdmin } from '../../../../utils/auth';
import { receivePart } from '../../../../utils/mediaImports';
import { badRequest } from '../../../../utils/validation';

// One part of a file (raw bytes), at ?offset=. requestGuards.ts limits its size.
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const offset = Number(getQuery(event).offset);
  if (!Number.isSafeInteger(offset) || offset < 0) badRequest('offset must be a non-negative integer.');
  return receivePart(getDb(), getRouterParam(event, 'id'), offset, event.node.req, Number(getHeader(event, 'content-length')));
});
