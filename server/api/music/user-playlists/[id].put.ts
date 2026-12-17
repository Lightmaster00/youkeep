import { defineEventHandler, getRouterParam, readBody, createError } from 'h3';
import { requireUser } from '../../../utils/auth';
import { getOwnedPlaylist, playlistSummary, updateUserPlaylist } from '../../../utils/musicUserPlaylists';
import { readMusicRules } from '../../../utils/smartPlaylists';
import { validatePlaylistFields } from '../../../../shared/musicPlaylists';

// Changes the name, the description, or the rules of a smart playlist.
export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const db = getDb();
  const row = getOwnedPlaylist(db, getRouterParam(event, 'id'), user.id);
  const body = await readBody(event);
  const result = validatePlaylistFields(body, true);
  if (!result.ok) {
    throw createError({ statusCode: 400, statusMessage: result.error });
  }
  const rules = body?.rules === undefined || body.rules === null ? undefined : readMusicRules(body.rules);
  if (rules && row.rules === null) throw createError({ statusCode: 400, statusMessage: 'This playlist has no rules.' });
  return playlistSummary(db, user, updateUserPlaylist(db, row, result.fields, rules));
});
