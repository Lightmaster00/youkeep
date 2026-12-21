import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type Database from 'better-sqlite3';
import * as auth from '../../server/utils/auth';
import { assertInTmp, mockEvent, sessionCookie } from '../helpers/testDb';
import listWatchLater from '../../server/api/playlists/watch-later/index.get';
import addWatchLater from '../../server/api/playlists/watch-later/index.post';
import removeWatchLater from '../../server/api/playlists/watch-later/[videoId].delete';
import watchLaterIds from '../../server/api/playlists/watch-later/ids.get';
import statsGet from '../../server/api/account/stats.get';

// "Watch later" and the per-user statistics, on the real schema.
const { openDatabase } = await vi.importActual<typeof import('../../server/utils/db')>('../../server/utils/db');

let dir: string;
let db: Database.Database;
const ALICE = sessionCookie('sess-alice');
const BOB = sessionCookie('sess-bob');
const NOW = Date.now();
const DAY = 86_400_000;

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yk-watch-later-'));
  assertInTmp(dir);
  db = openDatabase(path.join(dir, 'youkeep.db'));
  (globalThis as any).getDb = () => db;
  Object.assign(globalThis as any, auth);
  for (const id of ['alice', 'bob']) {
    db.prepare('INSERT INTO users (id, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)').run(id, id, 'x', 'user', NOW);
    db.prepare('INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)').run(`sess-${id}`, id, NOW + 3_600_000);
  }
  const channel = db.prepare('INSERT INTO channels (id, title, visibility, created_at) VALUES (?, ?, ?, 0)');
  channel.run('pub', 'Public Channel', 'public');
  channel.run('pub2', 'Second Channel', 'public');
  channel.run('ultra', 'Ultra Secret', 'ultra_private');
  const video = db.prepare(`INSERT INTO videos (id, title, channel_id, visibility, download_status, duration, created_at)
    VALUES (?, ?, ?, 'public', 'completed', 600, ?)`);
  video.run('v1', 'First', 'pub', NOW);
  video.run('v2', 'Second', 'pub', NOW);
  video.run('v3', 'Third', 'pub2', NOW);
  video.run('secret', 'Secret', 'ultra', NOW);
});
afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const status = async (p: Promise<any>) => { try { await p; return 200; } catch (e: any) { return e?.statusCode ?? 500; } };
const add = (cookie: string, videoId: unknown) =>
  addWatchLater(mockEvent(cookie, { method: 'POST', path: '/api/playlists/watch-later', body: { videoId }, headers: { 'content-type': 'application/json' } }));
const list = async (cookie: string) => ((await listWatchLater(mockEvent(cookie, { path: '/api/playlists/watch-later' }))) as any).videos.map((v: any) => v.id);
const stats = (cookie: string, period?: string) =>
  statsGet(mockEvent(cookie, { path: `/api/account/stats${period ? `?period=${period}` : ''}` })) as Promise<any>;

describe('watch later', () => {
  it('adds, lists newest first, moves a re-added video back to the top, and removes', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW + 1);
    await add(ALICE, 'v1');
    vi.spyOn(Date, 'now').mockReturnValue(NOW + 2);
    await add(ALICE, 'v2');
    expect(await list(ALICE)).toEqual(['v2', 'v1']);

    vi.spyOn(Date, 'now').mockReturnValue(NOW + 3);
    await add(ALICE, 'v1');
    expect(await list(ALICE)).toEqual(['v1', 'v2']);
    expect(((await watchLaterIds(mockEvent(ALICE))) as any).ids.sort()).toEqual(['v1', 'v2']);

    await removeWatchLater(mockEvent(ALICE, { method: 'DELETE', params: { videoId: 'v1' } }));
    expect(await list(ALICE)).toEqual(['v2']);
    // Removing what is not there is fine.
    expect(await status(removeWatchLater(mockEvent(ALICE, { method: 'DELETE', params: { videoId: 'v1' } })))).toBe(200);
  });

  it('is private to each user', async () => {
    await add(ALICE, 'v1');
    expect(await list(BOB)).toEqual([]);
    await removeWatchLater(mockEvent(BOB, { method: 'DELETE', params: { videoId: 'v1' } }));
    expect(await list(ALICE)).toEqual(['v1']);
  });

  it('refuses a missing or hidden video exactly alike, and a request without videoId', async () => {
    expect(await status(add(ALICE, 'nope'))).toBe(404);
    expect(await status(add(ALICE, 'secret'))).toBe(404);
    expect(await status(add(ALICE, ''))).toBe(400);
    expect(await status(add(ALICE, 42))).toBe(400);
  });

  it('drops a video the user may no longer watch, and a deleted one', async () => {
    await add(ALICE, 'v1');
    await add(ALICE, 'v2');
    db.prepare("UPDATE channels SET visibility = 'ultra_private' WHERE id = 'pub'").run();
    expect(await list(ALICE)).toEqual([]);
    db.prepare("UPDATE channels SET visibility = 'public' WHERE id = 'pub'").run();
    db.prepare("DELETE FROM videos WHERE id = 'v2'").run();
    expect(await list(ALICE)).toEqual(['v1']);
  });

  it('needs a signed-in user', async () => {
    expect(await status(listWatchLater(mockEvent(undefined)))).toBe(401);
    expect(await status(add(undefined as any, 'v1'))).toBe(401);
  });
});

describe('GET /api/account/stats', () => {
  beforeEach(() => {
    const h = db.prepare('INSERT INTO user_history (user_id, video_id, watched_at, watch_time_seconds) VALUES (?, ?, ?, ?)');
    h.run('alice', 'v1', NOW - DAY, 300);
    h.run('alice', 'v2', NOW - 2 * DAY, 120);
    h.run('alice', 'v3', NOW - 100 * DAY, 60);
    h.run('alice', 'secret', NOW - DAY, 999);
    h.run('bob', 'v1', NOW - DAY, 5000);

    db.prepare("INSERT INTO music_artists (id, name, created_at) VALUES ('art', 'The Artist', 0), ('art2', 'Other', 0)").run();
    db.prepare("INSERT INTO music_tracks (id, artist_id, title, duration, created_at) VALUES ('t1', 'art', 'Song One', 200, 0), ('t2', 'art2', 'Song Two', 100, 0)").run();
    db.prepare("INSERT INTO music_track_artists (track_id, artist_id, role) VALUES ('t1', 'art', 'primary'), ('t2', 'art2', 'primary')").run();
    const play = db.prepare('INSERT INTO music_play_history (id, track_id, user_id, played_at) VALUES (?, ?, ?, ?)');
    play.run('p1', 't1', 'alice', NOW - DAY);
    play.run('p2', 't1', 'alice', NOW - DAY);
    play.run('p3', 't2', 'alice', NOW - DAY);
    play.run('p4', 't2', 'alice', NOW - 400 * DAY);

    db.prepare("INSERT INTO podcast_shows (id, feed_url, title, created_at) VALUES ('show', 'https://example.test/feed', 'The Show', 0)").run();
    db.prepare("INSERT INTO podcast_episodes (id, show_id, title, audio_url, created_at) VALUES ('e1', 'show', 'Ep 1', 'https://example.test/1.mp3', 0), ('e2', 'show', 'Ep 2', 'https://example.test/2.mp3', 0)").run();
    const prog = db.prepare('INSERT INTO podcast_episode_progress (user_id, episode_id, position_seconds, duration_seconds, completed, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
    prog.run('alice', 'e1', 1800, 1800, 1, NOW - DAY);
    prog.run('alice', 'e2', 600, 1800, 0, NOW - 3 * DAY);
  });

  it('sums the last 30 days by default, without hidden channels or other users', async () => {
    const s = await stats(ALICE);
    expect(s.period).toBe('30');
    expect(s.videos.watched).toBe(2);
    expect(s.videos.seconds).toBe(420);
    expect(s.videos.topChannels).toEqual([{ id: 'pub', title: 'Public Channel', videos: 2, seconds: 420 }]);
    expect(s.music).toMatchObject({ plays: 3, tracks: 2, seconds: 500 });
    expect(s.music.topArtists[0]).toEqual({ id: 'art', name: 'The Artist', plays: 2 });
    expect(s.music.topTracks.map((t: any) => t.id)).toEqual(['t1', 't2']);
    expect(s.podcasts).toMatchObject({ episodes: 2, finished: 1, seconds: 2400 });
    expect(s.podcasts.topShows).toEqual([{ id: 'show', title: 'The Show', episodes: 2 }]);
  });

  it('follows the period, and falls back to 30 days for an unknown one', async () => {
    expect((await stats(ALICE, '7')).videos.watched).toBe(2);
    expect((await stats(ALICE, '365')).videos.watched).toBe(3);
    expect((await stats(ALICE, 'all')).music.plays).toBe(4);
    expect((await stats(ALICE, 'bogus')).period).toBe('30');
  });

  it('is empty, not an error, for a new user', async () => {
    db.prepare('INSERT INTO users (id, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)').run('new', 'new', 'x', 'user', NOW);
    db.prepare('INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)').run('sess-new', 'new', NOW + 3_600_000);
    const s = await stats(sessionCookie('sess-new'));
    expect(s.videos).toEqual({ watched: 0, seconds: 0, topChannels: [] });
    expect(s.music).toMatchObject({ plays: 0, tracks: 0, seconds: 0, topArtists: [], topTracks: [] });
    expect(s.podcasts).toMatchObject({ episodes: 0, finished: 0, seconds: 0, topShows: [] });
  });
});
