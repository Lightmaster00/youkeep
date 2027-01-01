import { defineEventHandler, getQuery } from 'h3';
import { requireAdmin } from '../../../utils/auth';
import { suggestOwners } from '../../../utils/mediaImports';
import { badRequest } from '../../../utils/validation';
import { IMPORT_KINDS, type ImportKind } from '../../../../shared/mediaImports';

// The channels, artists or shows of the library (?kind=), to complete what is typed.
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const kind = String(getQuery(event).kind ?? '') as ImportKind;
  if (!IMPORT_KINDS.includes(kind)) badRequest('Unknown kind.');
  return { names: suggestOwners(getDb(), kind) };
});
