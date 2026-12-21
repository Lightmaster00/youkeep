import { defineEventHandler, getQuery } from 'h3';
import { requireUser } from '../../utils/auth';

const PERIODS = { '7': 7, '30': 30, '365': 365, all: 0 } as const;
type Period = keyof typeof PERIODS;
const DAY_MS = 86_400_000;
const TOP = 5;

/**
 * The caller's own watching and listening statistics over a period
 * (`?period=7|30|365|all`, 30 days by default). Videos count by the last time
 * they were watched; their time is all the time spent on them.
 */
export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const asked = String(getQuery(event).period ?? '30');
  const period: Period = asked in PERIODS ? (asked as Period) : '30';
  const days = PERIODS[period];
  const since = days ? Date.now() - days * DAY_MS : 0;
  const db = getDb();

  const watched = db.prepare(`
    SELECT h.video_id, h.watch_time_seconds AS seconds, v.channel_id, c.title AS channel_title
    FROM user_history h
    JOIN videos v ON v.id = h.video_id
    JOIN channels c ON c.id = v.channel_id
    WHERE h.user_id = ? AND h.watched_at >= ?
  `).all(user.id, since) as { video_id: string; seconds: number | null; channel_id: string; channel_title: string }[];

  // Only what the user may still watch: a hidden channel never shows up here.
  const visible = user.role === 'admin'
    ? watched
    : (await Promise.all(watched.map(async (w) => (await canAccessVideo(w.video_id, event)) ? w : null)))
        .filter((w): w is typeof watched[number] => w !== null);

  const byChannel = new Map<string, { id: string; title: string; videos: number; seconds: number }>();
  let videoSeconds = 0;
  for (const w of visible) {
    const seconds = w.seconds ?? 0;
    videoSeconds += seconds;
    const entry = byChannel.get(w.channel_id) ?? { id: w.channel_id, title: w.channel_title, videos: 0, seconds: 0 };
    entry.videos += 1;
    entry.seconds += seconds;
    byChannel.set(w.channel_id, entry);
  }
  const topChannels = [...byChannel.values()]
    .sort((a, b) => b.seconds - a.seconds || b.videos - a.videos || a.title.localeCompare(b.title))
    .slice(0, TOP);

  const music = db.prepare(`
    SELECT COUNT(*) AS plays, COUNT(DISTINCT p.track_id) AS tracks, COALESCE(SUM(t.duration), 0) AS seconds
    FROM music_play_history p JOIN music_tracks t ON t.id = p.track_id
    WHERE p.user_id = ? AND p.played_at >= ?
  `).get(user.id, since) as { plays: number; tracks: number; seconds: number };
  const topArtists = db.prepare(`
    SELECT a.id, a.name, COUNT(*) AS plays
    FROM music_play_history p
    JOIN music_track_artists ta ON ta.track_id = p.track_id AND ta.role = 'primary'
    JOIN music_artists a ON a.id = ta.artist_id
    WHERE p.user_id = ? AND p.played_at >= ?
    GROUP BY a.id ORDER BY plays DESC, a.name LIMIT ${TOP}
  `).all(user.id, since) as { id: string; name: string; plays: number }[];
  const topTracks = db.prepare(`
    SELECT t.id, t.title, COUNT(*) AS plays
    FROM music_play_history p JOIN music_tracks t ON t.id = p.track_id
    WHERE p.user_id = ? AND p.played_at >= ?
    GROUP BY t.id ORDER BY plays DESC, t.title LIMIT ${TOP}
  `).all(user.id, since) as { id: string; title: string; plays: number }[];

  const podcasts = db.prepare(`
    SELECT COUNT(*) AS episodes, COALESCE(SUM(completed), 0) AS finished, COALESCE(SUM(position_seconds), 0) AS seconds
    FROM podcast_episode_progress WHERE user_id = ? AND updated_at >= ?
  `).get(user.id, since) as { episodes: number; finished: number; seconds: number };
  const topShows = db.prepare(`
    SELECT s.id, s.title, COUNT(*) AS episodes
    FROM podcast_episode_progress p
    JOIN podcast_episodes e ON e.id = p.episode_id
    JOIN podcast_shows s ON s.id = e.show_id
    WHERE p.user_id = ? AND p.updated_at >= ?
    GROUP BY s.id ORDER BY episodes DESC, s.title LIMIT ${TOP}
  `).all(user.id, since) as { id: string; title: string; episodes: number }[];

  return {
    period,
    videos: { watched: visible.length, seconds: videoSeconds, topChannels },
    music: { ...music, topArtists, topTracks },
    podcasts: { ...podcasts, topShows },
  };
});
