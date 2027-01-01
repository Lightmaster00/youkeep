import { defineEventHandler, getRouterParam } from 'h3';
import { requireAdmin } from '../../../utils/auth';
import { answerImport } from '../../../utils/mediaImports';
import { readJsonObject } from '../../../utils/validation';

// The details of a file, as typed; `file: true` puts it in the library.
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  return answerImport(getDb(), getRouterParam(event, 'id'), await readJsonObject(event));
});
