// Links a channel's YouTube playlists to the videos already archived.
import { getDb } from './db';
import { isValidMediaId } from './videoPaths';
import { getYtdlPath, buildSpawnEnv, runProcessAsync, YTDL_METADATA_TIMEOUT_MS } from './ytdlp';
import { addLog } from './downloadLog';

/**
 * Synchronizes playlists for a specific channel.
 */
export async function syncChannelPlaylists(channelId: string): Promise<void> {
  const db = getDb();
  const ytdlPath = await getYtdlPath();
  const channel = db.prepare('SELECT title FROM channels WHERE id = ?').get(channelId) as { title: string } | undefined;
  if (!channel) {
    throw new Error(`Channel not found: ${channelId}`);
  }

  addLog(`Syncing playlists for channel: "${channel.title}" (${channelId})`);

  const env = buildSpawnEnv();

  // Flat playlist scan of the playlists tab
  const playlistsUrl = `https://www.youtube.com/channel/${channelId}/playlists`;
  const args = ['--dump-single-json', '--flat-playlist', '--', playlistsUrl];

  let stdout = '';
  let status: number | null = null;
  try {
    const child = await runProcessAsync(ytdlPath, args, env, undefined, YTDL_METADATA_TIMEOUT_MS);
    stdout = child.stdout;
    status = child.status;
  } catch (err: any) {
    addLog(`Failed to fetch playlists for ${channelId}: ${err.message || err}`);
    return;
  }

  if (status !== 0) {
    addLog(`No public playlist found or playlist access failed for ${channelId}`);
    return;
  }

  let data: any;
  try {
    data = JSON.parse(stdout);
  } catch (err) {
    addLog(`Failed to parse playlists JSON for ${channelId}`);
    return;
  }

  if (data._type === 'playlist' || Array.isArray(data.entries)) {
    const playlists = data.entries || [];
    addLog(`${playlists.length} playlists detected for channel ${channel.title}. Importing...`);

    const insertPlaylist = db.prepare(`
      INSERT INTO playlists (id, title, description, channel_id, thumbnail_url, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        thumbnail_url = COALESCE(excluded.thumbnail_url, thumbnail_url)
    `);

    const clearPlaylistVideos = db.prepare(`DELETE FROM playlist_videos WHERE playlist_id = ?`);
    const insertPlaylistVideo = db.prepare(`
      INSERT INTO playlist_videos (playlist_id, video_id, position)
      VALUES (?, ?, ?)
      ON CONFLICT DO NOTHING
    `);

    for (const pl of playlists) {
      if (!pl.id) continue;
      const plTitle = pl.title || `Playlist ${pl.id}`;
      const plThumb = pl.thumbnails && pl.thumbnails.length > 0 ? pl.thumbnails[pl.thumbnails.length - 1].url : null;

      // Fetch videos inside the playlist first
      const plUrl = `https://www.youtube.com/playlist?list=${pl.id}`;
      const plArgs = ['--dump-single-json', '--flat-playlist', '--', plUrl];
      
      try {
        const plChild = await runProcessAsync(ytdlPath, plArgs, env, undefined, YTDL_METADATA_TIMEOUT_MS);
        if (plChild.status === 0) {
          const plData = JSON.parse(plChild.stdout);
          const entries = plData.entries || [];

          // Collect completed videos to link
          const completedEntries = [];
          for (const entry of entries) {
            if (!isValidMediaId(entry?.id)) continue;
            const exists = db.prepare("SELECT 1 FROM videos WHERE id = ? AND download_status = 'completed'").get(entry.id);
            if (exists) {
              completedEntries.push(entry);
            }
          }

          if (completedEntries.length > 0) {
            // ONLY insert the playlist if there is at least one archived video!
            insertPlaylist.run(pl.id, plTitle, pl.description || '', channelId, plThumb, Date.now());

            // Clear existing playlist videos before inserting new list to refresh order/contents
            clearPlaylistVideos.run(pl.id);

            let pos = 1;
            for (const entry of completedEntries) {
              insertPlaylistVideo.run(pl.id, entry.id, pos++);
            }
            addLog(`Playlist "${plTitle}" synced: ${completedEntries.length} archived video(s) linked.`);
          } else {
            // Delete playlist if it exists from a previous run but is now empty
            db.prepare("DELETE FROM playlists WHERE id = ?").run(pl.id);
          }
        }
      } catch (err: any) {
        addLog(`Error while syncing playlist ${plTitle} (${pl.id}) : ${err.message || err}`);
      }
    }
  }
}
