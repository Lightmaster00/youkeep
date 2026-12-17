import { defineEventHandler, readBody, createError, setResponseStatus } from 'h3';
import { requireUser } from '../../../utils/auth';
import { createUserPlaylist, playlistSummary } from '../../../utils/musicUserPlaylists';
import { readMusicRules } from '../../../utils/smartPlaylists';
import { validatePlaylistFields } from '../../../../shared/musicPlaylists';

export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const body = await readBody(event);
  const result = validatePlaylistFields(body, false);
  if (!result.ok) {
    throw createError({ statusCode: 400, statusMessage: result.error });
  }
  // With rules it is a smart playlist.
  const rules = body.rules === undefined || body.rules === null ? null : readMusicRules(body.rules);
  const db = getDb();
  const row = createUserPlaylist(db, user.id, { ...result.fields, title: result.fields.title! }, rules);
  setResponseStatus(event, 201);
  return playlistSummary(db, user, row);
});
