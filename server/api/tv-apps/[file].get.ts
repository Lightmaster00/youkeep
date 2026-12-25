import { defineEventHandler, getRouterParam, createError } from 'h3';
import { tvAppPath } from '../../utils/tvApps';
import { sendMediaFile, statRegularFile } from '../../utils/mediaResponse';

/** GET /api/tv-apps/<youkeep-samsung.wgt | youkeep-lg.ipk>: the package, as a download. */
export default defineEventHandler((event) => {
  const name = getRouterParam(event, 'file') ?? '';
  const file = tvAppPath(name);
  const stat = file ? statRegularFile(file) : null;
  if (!file || !stat) throw createError({ statusCode: 404, statusMessage: 'Not found' });
  event.node.res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  event.node.res.setHeader('X-Content-Type-Options', 'nosniff');
  return sendMediaFile(event, file, stat, { contentType: 'application/octet-stream', immutable: false });
});
