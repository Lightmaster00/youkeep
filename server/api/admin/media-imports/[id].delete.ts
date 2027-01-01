import { defineEventHandler, getQuery, getRouterParam } from 'h3';
import { requireAdmin } from '../../../utils/auth';
import { removeImport } from '../../../utils/mediaImports';

// Takes a file off the list; ?media=1 also takes what was filed out of the library.
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  await removeImport(getDb(), getRouterParam(event, 'id'), getQuery(event).media === '1');
  return { success: true };
});
