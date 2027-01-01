import fs from 'fs';
import { createError, defineEventHandler, getRouterParam, setHeader } from 'h3';
import { requireAdmin } from '../../../../utils/auth';
import { importCover } from '../../../../utils/mediaImports';

// The cover found in a file, or chosen, before it is filed.
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const file = importCover(getDb(), getRouterParam(event, 'id'));
  if (!file) throw createError({ statusCode: 404, statusMessage: 'File not found' });
  setHeader(event, 'Content-Type', 'image/jpeg');
  return fs.createReadStream(file);
});
