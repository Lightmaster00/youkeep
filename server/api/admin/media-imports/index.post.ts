import { defineEventHandler } from 'h3';
import { requireAdmin } from '../../../utils/auth';
import { createImport } from '../../../utils/mediaImports';
import { readJsonObject } from '../../../utils/validation';

// Announces a file: { fileName, size, kind? }. Its content follows in parts ([id]/chunk).
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  return createImport(getDb(), await readJsonObject(event));
});
