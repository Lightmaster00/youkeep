import { defineEventHandler, createError } from 'h3';
import { SMART_IS_PRIVATE, readVideoRules } from '../../../utils/smartPlaylists';
import { readJsonObject, optionalEnum, optionalString, badRequest } from '../../../utils/validation';

/** Changes the visibility, the title, or the rules of a smart playlist. */
export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const db = getDb();
  const id = event.context.params?.id;

  if (!id) {
    throw createError({ statusCode: 400, statusMessage: 'Playlist ID required' });
  }

  const body = await readJsonObject(event);
  const visibility = optionalEnum(body, 'visibility', ['public', 'unlisted', 'private'] as const);
  const title = optionalString(body, 'title', { max: 200 });
  const rules = body.rules === undefined || body.rules === null ? undefined : JSON.stringify(readVideoRules(body.rules));
  if (title === '') badRequest('Title is required.');
  if (!visibility && title === undefined && rules === undefined) badRequest('Valid visibility is required');

  // Verify ownership
  const playlist = db.prepare('SELECT visibility, rules FROM personal_playlists WHERE id = ? AND user_id = ?').get(id, user.id) as { visibility: string; rules: string | null } | undefined;
  if (!playlist) {
    throw createError({ statusCode: 403, statusMessage: 'Unauthorized or playlist not found' });
  }
  if (rules !== undefined && playlist.rules === null) badRequest('This playlist has no rules.');
  if (visibility && visibility !== 'private' && playlist.rules !== null) badRequest(SMART_IS_PRIVATE);

  db.prepare('UPDATE personal_playlists SET visibility = COALESCE(?, visibility), title = COALESCE(?, title), rules = COALESCE(?, rules) WHERE id = ?')
    .run(visibility ?? null, title ?? null, rules ?? null, id);

  return { success: true, visibility: visibility ?? playlist.visibility };
});
