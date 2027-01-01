import { defineEventHandler, getRouterParam, readRawBody } from 'h3';
import { requireAdmin } from '../../../../utils/auth';
import { setCover } from '../../../../utils/mediaImports';
import { badRequest } from '../../../../utils/validation';

// The cover of a file that waits for its details (raw bytes of a picture).
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const picture = await readRawBody(event, false);
  if (!picture?.length) badRequest('A picture is required.');
  return setCover(getDb(), getRouterParam(event, 'id'), picture as Buffer);
});
