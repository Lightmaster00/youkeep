import { defineEventHandler, getRouterParam } from 'h3';
import { requireAdmin } from '../../../../utils/auth';
import { retryImport } from '../../../../utils/mediaImports';

// Lets the robot look at the file again.
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  return retryImport(getDb(), getRouterParam(event, 'id'));
});
