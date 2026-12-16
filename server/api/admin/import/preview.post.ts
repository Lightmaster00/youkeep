import { defineEventHandler, createError } from 'h3';
import { readJsonObject, optionalEnum, badRequest } from '../../../utils/validation';
import { parseSubscriptionFile, ImportFileError } from '../../../utils/importParsers';

/** The request guard already refuses bodies over 1 MiB; this keeps the message clear at the route level too. */
const MAX_IMPORT_FILE_BYTES = 1_048_576;

/**
 * Analyses a subscription file (Google Takeout `subscriptions.csv` or an OPML
 * export) and lists what it holds: name, address, already followed or not, and
 * the invalid lines with their reason. Nothing is created at this step.
 */
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const body = await readJsonObject(event);

  const content = body.content;
  if (typeof content !== 'string' || content.trim() === '') {
    badRequest('Pick a file to import first.');
  }
  if (content.length > MAX_IMPORT_FILE_BYTES) {
    throw createError({ statusCode: 413, statusMessage: 'This file is larger than the 1 MiB import limit. Split it and try again.' });
  }

  const source = optionalEnum(body, 'source', ['takeout', 'opml'] as const);

  let parsed;
  try {
    parsed = parseSubscriptionFile(source ?? 'auto', content);
  } catch (err) {
    if (err instanceof ImportFileError) badRequest(err.message);
    throw err;
  }

  const db = getDb();
  const items = parsed.items.map((item) => {
    // Already followed: shown, never touched again at commit time.
    let alreadyFollowed = false;
    if (item.kind === 'channel') {
      alreadyFollowed = !!item.channelId && !!db.prepare('SELECT 1 FROM channels WHERE id = ?').get(item.channelId);
    } else {
      alreadyFollowed = !!db.prepare('SELECT 1 FROM podcast_shows WHERE feed_url = ?').get(item.url);
    }
    return { ...item, alreadyFollowed };
  });

  return { items, problems: parsed.problems };
});