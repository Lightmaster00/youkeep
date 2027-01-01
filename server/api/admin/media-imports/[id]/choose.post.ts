import { defineEventHandler, getRouterParam } from 'h3';
import { requireAdmin } from '../../../../utils/auth';
import { chooseCandidate } from '../../../../utils/mediaImports';
import { readJsonObject, requiredString } from '../../../../utils/validation';

// Fills the form from one of the results offered: { candidate }.
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const body = await readJsonObject(event);
  return chooseCandidate(getDb(), getRouterParam(event, 'id'), requiredString(body, 'candidate', { max: 64 }));
});
