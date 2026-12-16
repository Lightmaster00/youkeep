import { defineEventHandler, createError, getQuery, setHeader } from 'h3';
import { getDb } from '../../utils/db';
import { canAccessVideo } from '../../utils/auth';
import { getDearrowThumbnail } from '../../utils/dearrowThumbnails';
import { serveResizedThumbnail } from '../../utils/thumbnails';
import { sendMediaFile, statRegularFile } from '../../utils/mediaResponse';
import { isValidMediaId } from '../../utils/videoPaths';

/**
 * A video's DeArrow thumbnail (`?t=` only makes the address change with the
 * picked frame; the stored one is served). When there is none to show, the
 * visitor is sent to the video's own thumbnail.
 */
export default defineEventHandler(async (event) => {
  const notFound = () => createError({ statusCode: 404, statusMessage: 'File not found' });
  const id = event.context.params?.id;
  if (!isValidMediaId(id)) throw notFound();
  const query = getQuery(event);
  const token = query.token ? String(query.token) : undefined;

  // Denied and nonexistent look the same, as on /downloads.
  const db = getDb();
  const video = db.prepare('SELECT local_thumbnail_path FROM videos WHERE id = ?').get(id) as { local_thumbnail_path: string | null } | undefined;
  if (!video || !(await canAccessVideo(id, event, token))) throw notFound();

  const file = await getDearrowThumbnail(db, id);
  const stat = file ? statRegularFile(file) : null;
  if (!file || !stat) {
    if (!video.local_thumbnail_path) throw notFound();
    const params = new URLSearchParams();
    for (const name of ['w', 'token']) if (query[name]) params.set(name, String(query[name]));
    setHeader(event, 'Cache-Control', 'no-store');
    const search = params.toString();
    event.node.res.statusCode = 302;
    setHeader(event, 'Location', `${video.local_thumbnail_path}${search ? `?${search}` : ''}`);
    return '';
  }
  const resized = await serveResizedThumbnail(event, file, stat);
  if (resized) return resized;
  return sendMediaFile(event, file, stat, { contentType: 'image/jpeg', immutable: false });
});
