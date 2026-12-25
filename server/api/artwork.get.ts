import { defineEventHandler, getQuery, createError, sendRedirect } from 'h3';
import { getArtwork, isKnownArtwork, parseArtworkUrl } from '../utils/artworkCache';
import { sendMediaFile, statRegularFile } from '../utils/mediaResponse';

/**
 * GET /api/artwork?u=<address>: an avatar or cover kept by YouKeep (see
 * server/utils/artworkCache.ts). Unknown addresses: 404, nothing fetched.
 */
export default defineEventHandler(async (event) => {
  const url = parseArtworkUrl(getQuery(event).u);
  if (!url || !isKnownArtwork(getDb(), url)) throw createError({ statusCode: 404, statusMessage: 'Not found' });
  const result = await getArtwork(url);
  if (result.kind === 'redirect') return sendRedirect(event, result.url, 302);
  const stat = result.kind === 'file' ? statRegularFile(result.file) : null;
  if (result.kind !== 'file' || !stat) throw createError({ statusCode: 404, statusMessage: 'Not found' });
  event.node.res.setHeader('X-Content-Type-Options', 'nosniff');
  return sendMediaFile(event, result.file, stat, { contentType: result.contentType, immutable: true });
});
