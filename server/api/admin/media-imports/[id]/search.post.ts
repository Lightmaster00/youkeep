import { defineEventHandler, getRouterParam, isError } from 'h3';
import { requireAdmin } from '../../../../utils/auth';
import { searchAgain } from '../../../../utils/mediaImports';
import { readJsonObject, requiredString, upstreamFailure } from '../../../../utils/validation';

// Searches online again with the administrator's words: { text }.
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const body = await readJsonObject(event);
  const text = requiredString(body, 'text', { max: 200 });
  try {
    return await searchAgain(getDb(), getRouterParam(event, 'id'), text);
  } catch (err) {
    if (isError(err)) throw err;
    return upstreamFailure('media-imports/search', err);
  }
});
