import { defineEventHandler } from 'h3';
import { requireAdmin } from '../../../utils/auth';
import { listImports } from '../../../utils/mediaImports';

// The files being added by hand, newest first.
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  return { items: listImports(getDb()) };
});
