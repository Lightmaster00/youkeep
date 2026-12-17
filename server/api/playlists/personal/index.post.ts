import { defineEventHandler } from 'h3';
import { readJsonObject, requiredString, optionalString, optionalEnum, badRequest } from '../../../utils/validation';
import { SMART_IS_PRIVATE, readVideoRules } from '../../../utils/smartPlaylists';
import crypto from 'crypto';

export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const body = await readJsonObject(event);
  const title = requiredString(body, 'title', { max: 200 });
  const description = optionalString(body, 'description', { max: 5000 }) || null;
  const visibility = optionalEnum(body, 'visibility', ['public', 'unlisted', 'private'] as const) ?? 'private';
  // With rules it is a smart playlist.
  const rules = body.rules === undefined || body.rules === null ? null : JSON.stringify(readVideoRules(body.rules));
  if (rules && visibility !== 'private') badRequest(SMART_IS_PRIVATE);

  const db = getDb();
  const playlistId = crypto.randomUUID();
  const shareToken = crypto.randomBytes(16).toString('hex');

  db.prepare(`
    INSERT INTO personal_playlists (id, title, description, user_id, visibility, share_token, created_at, rules)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    playlistId,
    title,
    description,
    user.id,
    visibility,
    shareToken,
    Date.now(),
    rules
  );

  const playlist = db.prepare('SELECT * FROM personal_playlists WHERE id = ?').get(playlistId);

  return { playlist };
});
