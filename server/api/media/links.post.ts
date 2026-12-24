import { createError, defineEventHandler } from 'h3';
import { requireUser } from '../../utils/auth';
import { isMediaPath, signMediaPath } from '../../utils/mediaLinks';
import { badRequest, readJsonObject } from '../../utils/validation';

const MAX_PATHS = 100;

/**
 * { paths: ["/downloads/…/x.mp4", …] } → { links: [...], expiresAt }: signed
 * links for a device whose player cannot send its token (feature `mediaLinks`).
 */
export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  if (!user.deviceId) throw createError({ statusCode: 403, statusMessage: 'Media links are for devices connected with the YouKeep app.' });
  const body = await readJsonObject(event);
  const paths = body.paths;
  if (!Array.isArray(paths) || paths.length === 0 || paths.length > MAX_PATHS) badRequest(`paths needs 1 to ${MAX_PATHS} file addresses.`);
  if (!paths.every((p) => typeof p === 'string' && isMediaPath(p))) badRequest('Each path must be a file of the server (/downloads…).');
  const signed = (paths as string[]).map((p) => signMediaPath(user.deviceId!, p));
  return { links: signed.map((s) => s.url), expiresAt: signed[0]!.expiresAt };
});
