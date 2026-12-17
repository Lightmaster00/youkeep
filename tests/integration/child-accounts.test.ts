import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type Database from 'better-sqlite3';
import createUser from '../../server/api/admin/users/index.post';
import updateUser from '../../server/api/admin/users/[id].put';
import listUsers from '../../server/api/admin/users/index.get';
import addTime from '../../server/api/account/screen-time.post';
import videosHandler from '../../server/api/videos/index.get';
import channelsHandler from '../../server/api/channels/index.get';
import homeHandler from '../../server/api/home/feed.get';
import subscriptionsHandler from '../../server/api/subscriptions/feed.get';
import recommendHandler from '../../server/api/videos/recommend.get';
import playlistsHandler from '../../server/api/playlists/personal/index.get';
import modulesHandler from '../../server/api/settings/modules.get';
import trackSearch from '../../server/api/music/tracks/search.get';
import recentEpisodes from '../../server/api/podcasts/episodes/recent.get';
import childLimits from '../../server/middleware/childLimits';
import moduleGate from '../../server/middleware/moduleGate';
import requireLoginGate from '../../server/middleware/requireLogin';
import { canAccessChannel, canAccessMusicArtist, canAccessMusicTrack, canAccessPodcastEpisode, canAccessPodcastShow, canAccessVideo, getUserFromSession, requireAdmin, requireUser } from '../../server/utils/auth';
import { addScreenTime, getScreenTime, readChildRules } from '../../server/utils/childAccounts';
import { setLoginRequired } from '../../server/utils/requireLogin';
import { ownerAsViewer, readVideoRules, smartVideoIds } from '../../server/utils/smartPlaylists';
import { minutesUntilClosing, parseChildRules } from '../../shared/childRules';
import {
  assertInTmp, grantChannelAccess, insertApiToken, insertChannel, insertMusicArtist, insertPersonalPlaylist, insertPodcastEpisode, insertPodcastShow,
  insertSession, insertSubscription, insertUser, insertVideo, mockEvent, sessionCookie,
} from '../helpers/testDb';

const { openDatabase } = await vi.importActual<typeof import('../../server/utils/db')>('../../server/utils/db');
let db: Database.Database;
let dir: string;
const free = { music: false, podcasts: false, dailyMinutes: null, from: null, to: null };
const event = (sid: string | null, p = '/', opts: any = {}) => mockEvent(sid ? sessionCookie(sid) : undefined, { path: p, ...opts }) as any;
const setRules = (rules: object | null) => db.prepare("UPDATE users SET child_rules = ? WHERE id = 'kid'").run(rules && JSON.stringify(rules));

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yk-child-'));
  assertInTmp(dir);
  db = openDatabase(path.join(dir, 'youkeep.db'));
  Object.assign(globalThis, { getDb: () => db, getUserFromSession, requireUser, requireAdmin, canAccessVideo, canAccessChannel });
  insertUser(db, { id: 'ad', role: 'admin' });
  for (const id of ['kid', 'member']) insertUser(db, { id, role: 'user' });
  for (const id of ['ad', 'kid', 'member']) insertSession(db, { id: `s-${id}`, userId: id });
  setRules(free);
  insertChannel(db, { id: 'cartoons', title: 'Cartoons' });
  insertChannel(db, { id: 'private', title: 'Private', visibility: 'private' });
  insertChannel(db, { id: 'news', title: 'News' });
  for (const [id, channelId, visibility] of [['ok', 'cartoons', 'public'], ['adult', 'cartoons', 'ultra_private'], ['fam', 'private', 'public'], ['war', 'news', 'public']] as const) {
    insertVideo(db, { id, channelId, visibility, title: `zebra ${id}`, downloadStatus: 'completed', shareToken: `token-${id}` });
  }
  grantChannelAccess(db, 'kid', 'cartoons');
  insertMusicArtist(db, { id: 'artist', name: 'Band' });
  db.prepare("INSERT INTO music_tracks (id, artist_id, title, download_status, created_at) VALUES ('song', 'artist', 'zebra', 'completed', 1)").run();
  insertPodcastShow(db, { id: 'show' } as any);
  insertPodcastEpisode(db, { id: 'ep', showId: 'show' } as any);
  db.prepare("UPDATE podcast_episodes SET download_status = 'completed'").run();
});
afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('what a child sees', () => {
  it('only the chosen channels, public ones included, and no ultra private video', async () => {
    const e = event('s-kid');
    const open = async (ids: string[]) => (await Promise.all(ids.map(async (id) => [id, await canAccessVideo(id, e)] as const))).filter(([, yes]) => yes).map(([id]) => id);
    expect(await open(['ok', 'adult', 'fam', 'war'])).toEqual(['ok']);
    // A share link someone sent opens nothing more.
    expect(await canAccessVideo('war', e, 'token-war')).toBe(false);
    expect([await canAccessChannel('cartoons', e), await canAccessChannel('news', e)]).toEqual([true, false]);
    expect(await canAccessVideo('war', event('s-member'))).toBe(true);
  });

  it('the same in every list', async () => {
    insertSubscription(db, { userId: 'kid', channelId: 'news' });
    insertSubscription(db, { userId: 'kid', channelId: 'cartoons' });
    insertPersonalPlaylist(db, { id: 'pl', userId: 'member', title: 'War things', visibility: 'public', videoIds: ['war'] });
    for (const [name, handler, p] of [
      ['videos', videosHandler, '/api/videos'], ['search', videosHandler, '/api/videos?search=zebra'], ['channels', channelsHandler, '/api/channels'],
      ['home', homeHandler, '/api/home/feed'], ['subscriptions', subscriptionsHandler, '/api/subscriptions/feed'], ['recommend', recommendHandler, '/api/videos/recommend'],
      ['playlists', playlistsHandler, '/api/playlists/personal'],
    ] as const) {
      const text = JSON.stringify(await (handler as any)(event('s-kid', p)));
      expect(text, name).not.toMatch(/war|News|"fam"|"adult"|zebra song/i);
    }
    expect(JSON.stringify(await (videosHandler as any)(event('s-kid', '/api/videos')))).toContain('"ok"');
    expect(smartVideoIds(db, ownerAsViewer(db, 'kid'), readVideoRules({}))).toEqual(['ok']);
  });

  it('Music and Podcasts only when allowed', async () => {
    const all = async () => {
      const e = event('s-kid');
      return [await canAccessMusicTrack('song', e), await canAccessMusicArtist('artist', e), await canAccessPodcastShow('show', e), await canAccessPodcastEpisode('ep', e)];
    };
    expect(await all()).toEqual([false, false, false, false]);
    expect(JSON.stringify(await (trackSearch as any)(event('s-kid', '/api/music/tracks/search?q=zebra')))).not.toContain('"song"');
    expect(JSON.stringify(await (recentEpisodes as any)(event('s-kid')))).not.toContain('"ep"');
    expect(await (modulesHandler as any)(event('s-kid'))).toEqual({ video: true, music: false, podcasts: false });
    await expect((moduleGate as any)(event('s-kid', '/api/music/genres'))).rejects.toMatchObject({ statusCode: 404 });
    await expect((moduleGate as any)(event('s-kid', '/downloads-podcasts/x/y.mp3'))).rejects.toMatchObject({ statusCode: 404 });
    setRules({ ...free, music: true });
    expect(await all()).toEqual([true, true, false, false]);
    expect(await (modulesHandler as any)(event('s-kid'))).toEqual({ video: true, music: true, podcasts: false });
    await (moduleGate as any)(event('s-kid', '/api/music/genres'));
    expect(await (modulesHandler as any)(event('s-member'))).toEqual({ video: true, music: true, podcasts: true });
  });

  it('nothing but the channels when the stored rules cannot be read', () => {
    expect(readChildRules('{oops')).toEqual({ music: false, podcasts: false, dailyMinutes: 0, from: null, to: null });
    expect(readChildRules(null)).toBeNull();
  });
});

describe('screen time', () => {
  const at = (h: number, m = 0, s = 0, d = 10) => new Date(2026, 2, d, h, m, s);

  it('hours, also past midnight', () => {
    const until = (from: number | null, to: number | null, h: number) => minutesUntilClosing({ from, to }, h * 60);
    expect([until(8 * 60, 20 * 60, 7), until(8 * 60, 20 * 60, 8), until(8 * 60, 20 * 60, 19), until(8 * 60, 20 * 60, 20)]).toEqual([0, 720, 60, 0]);
    expect([until(20 * 60, 60, 23), until(20 * 60, 60, 0), until(20 * 60, 60, 1), until(20 * 60, 60, 12)]).toEqual([120, 60, 0, 0]);
    expect(until(null, null, 3)).toBeNull();
  });

  it('counts played time up to the limit, and starts again the next day', () => {
    const rules = { ...free, dailyMinutes: 2 };
    addScreenTime(db, 'kid', 30, at(10));
    addScreenTime(db, 'kid', 30, at(10, 0, 30));
    expect(getScreenTime(db, 'kid', rules, at(10, 1))).toMatchObject({ allowed: true, remainingSeconds: 60, usedSeconds: 60, reason: null });
    addScreenTime(db, 'kid', 60, at(10, 2));
    expect(getScreenTime(db, 'kid', rules, at(10, 2))).toMatchObject({ allowed: false, remainingSeconds: 0, reason: 'daily' });
    expect(getScreenTime(db, 'kid', rules, at(0, 1, 0, 11))).toMatchObject({ allowed: true, remainingSeconds: 120 });
  });

  it('two devices at once do not count twice, nor does a wild report', () => {
    addScreenTime(db, 'kid', 15, at(10));
    addScreenTime(db, 'kid', 15, at(10, 0, 5));
    expect(getScreenTime(db, 'kid', free, at(10, 1)).usedSeconds).toBe(20);
    addScreenTime(db, 'kid', 3600, at(12));
    expect(getScreenTime(db, 'kid', free, at(12)).usedSeconds).toBe(80);
  });

  it('the sooner of the two limits is what is left', () => {
    const rules = { ...free, dailyMinutes: 60, from: 8 * 60, to: 20 * 60 };
    expect(getScreenTime(db, 'kid', rules, at(19, 50)).remainingSeconds).toBe(600);
    expect(getScreenTime(db, 'kid', rules, at(21))).toMatchObject({ allowed: false, reason: 'hours', from: 480 });
  });

  it('the server refuses the files once it is over, not the images; others are not limited', async () => {
    const ask = (sid: string, p: string) => (childLimits as any)(event(sid, p));
    await ask('s-kid', '/downloads/Chan/V/v.mp4');
    setRules({ ...free, dailyMinutes: 0 });
    for (const p of ['/downloads/Chan/V/v.mp4?x=1', '/downloads-music/a/b.m4a', '/DOWNLOADS//Chan/V/v.webm']) await expect(ask('s-kid', p)).rejects.toMatchObject({ statusCode: 403 });
    await ask('s-kid', '/downloads/Chan/V/v.jpg?w=320');
    await ask('s-kid', '/api/videos');
    await ask('s-member', '/downloads/Chan/V/v.mp4');
    await expect((childLimits as any)(event('s-kid', '/api/account/tokens', { method: 'POST' }))).rejects.toMatchObject({ statusCode: 403 });
    expect(await (addTime as any)(event('s-kid', '/', { method: 'POST', body: { seconds: 5 } }))).toMatchObject({ screenTime: { allowed: false, reason: 'daily' } });
    expect(await (addTime as any)(event('s-member', '/', { method: 'POST', body: { seconds: 5 } }))).toEqual({ screenTime: null });
  });
});

describe('managing child accounts', () => {
  const put = (id: string, body: any) => (updateUser as any)(event('s-ad', '/', { method: 'PUT', params: { id }, body }));

  it('creates one that keeps the chosen password, and lists it', async () => {
    const child = { music: true, podcasts: false, dailyMinutes: 45, from: 480, to: 1200 };
    const made = await (createUser as any)(event('s-ad', '/', { method: 'POST', body: { username: 'Lea', password: 'long-enough-1', role: 'user', child, channelAccess: ['cartoons'] } }));
    expect(db.prepare('SELECT must_change_password AS m FROM users WHERE id = ?').get(made.userId)).toEqual({ m: 0 });
    const lea = ((await (listUsers as any)(event('s-ad'))) as any).users.find((u: any) => u.username === 'Lea');
    expect(lea).toMatchObject({ child, usedSecondsToday: 0, channelAccess: ['cartoons'] });
    expect(lea).not.toHaveProperty('child_rules');
  });

  it('changes and ends the limits; an update that does not mention them keeps them', async () => {
    insertApiToken(db, { id: 'tok', userId: 'kid', tokenHash: 'h' });
    const rules = () => readChildRules((db.prepare("SELECT child_rules AS r FROM users WHERE id = 'kid'").get() as any).r);
    await put('kid', { role: 'user' });
    expect(rules()).toEqual(free);
    await put('kid', { role: 'user', child: { ...free, dailyMinutes: 10 } });
    expect(rules()?.dailyMinutes).toBe(10);
    expect(db.prepare("SELECT COUNT(*) AS n FROM api_tokens WHERE user_id = 'kid'").get()).toEqual({ n: 0 });
    await put('kid', { role: 'user', child: null });
    expect(rules()).toBeNull();
    await expect(put('kid', { role: 'admin', child: free })).rejects.toMatchObject({ statusCode: 400 });
    setRules(free);
    await put('kid', { role: 'admin' });
    expect(rules()).toBeNull();
  });

  it('refuses wrong limits', () => {
    for (const bad of [1, [], { dailyMinutes: -1 }, { dailyMinutes: 1441 }, { dailyMinutes: '5' }, { from: 60 }, { from: 60, to: 60 }, { from: 1440, to: 5 }, { music: 'yes' }]) {
      expect(parseChildRules(bad).ok, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe('visitors must sign in', () => {
  const gate = (sid: string | null, p: string, method = 'GET') => (requireLoginGate as any)(event(sid, p, { method }));

  it('is off at first; on, only signed-in users and share links get in', async () => {
    await gate(null, '/api/videos');
    setLoginRequired(db, true);
    for (const p of ['/api/videos', '/api/home/feed', '/downloads/a/b/c.mp4', '/downloads-music/a/b.m4a', '/API//videos', '/api/videos/ok?token=nope-nope']) {
      await expect(gate(null, p), p).rejects.toMatchObject({ statusCode: 401 });
    }
    await gate('s-member', '/api/videos');
    for (const p of ['/api/auth/me', '/api/auth/login', '/api/settings/modules', '/', '/login', '/api/videos/ok?token=token-ok', '/api/videos/ok/loudness?token=token-ok', '/downloads/Cartoons/T%20%5Bok%5D/T%20%5Bok%5D.mp4?token=token-ok', '/downloads/Cartoons/ok.mp4?token=token-ok', '/downloads-dearrow/ok?token=token-ok']) await gate(null, p);
    // A link opens what was shared, nothing else of the library.
    const others = ['/api/videos?token=token-ok', '/api/videos/subtitle-search?q=a&token=token-ok', '/api/home/feed?token=token-ok', '/api/videos/other?token=token-ok', '/api/playlists/p?token=token-ok', '/downloads/a/b/c.mp4?token=token-ok', '/downloads/Cartoons/T%20%5Bother%5D/x.mp4?token=token-ok', '/downloads-music/a/ok.m4a?token=token-ok'];
    for (const p of others) await expect(gate(null, p), p).rejects.toMatchObject({ statusCode: 401 });
    await expect(gate(null, '/api/videos/ok/report?token=token-ok', 'POST')).rejects.toMatchObject({ statusCode: 401 });
    expect(await (modulesHandler as any)(event(null))).toMatchObject({ loginRequired: true });
  });

  it('a private playlist\'s token is not a share link', async () => {
    setLoginRequired(db, true);
    db.prepare("INSERT INTO personal_playlists (id, title, user_id, visibility, share_token, created_at) VALUES ('p', 'P', 'member', 'private', 'playlist-token', 1)").run();
    await expect(gate(null, '/api/playlists/p?token=playlist-token')).rejects.toMatchObject({ statusCode: 401 });
    db.prepare("UPDATE personal_playlists SET visibility = 'unlisted'").run();
    await gate(null, '/api/playlists/p?token=playlist-token');
    await gate(null, '/api/playlists/personal/p?token=playlist-token');
    // The videos in it open with the playlist's link, the others do not.
    await expect(gate(null, '/api/videos/ok?token=playlist-token')).rejects.toMatchObject({ statusCode: 401 });
    db.prepare("INSERT INTO personal_playlist_videos (playlist_id, video_id, position) VALUES ('p', 'ok', 0)").run();
    await gate(null, '/api/videos/ok?token=playlist-token');
    await expect(gate(null, '/api/playlists/personal?token=playlist-token')).rejects.toMatchObject({ statusCode: 401 });
  });
});
