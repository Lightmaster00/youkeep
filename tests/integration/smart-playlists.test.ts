import { beforeEach, describe, expect, it } from 'vitest';
import type Database from 'better-sqlite3';
import createVideo from '../../server/api/playlists/personal/index.post';
import listVideo from '../../server/api/playlists/personal/index.get';
import getVideo from '../../server/api/playlists/personal/[id].get';
import putVideo from '../../server/api/playlists/personal/[id].put';
import entriesVideo from '../../server/api/playlists/personal/[id]/videos.post';
import watchQueue from '../../server/api/playlists/[id].get';
import previewVideo from '../../server/api/playlists/smart-preview.post';
import createMusic from '../../server/api/music/user-playlists/index.post';
import listMusic from '../../server/api/music/user-playlists/index.get';
import getMusic from '../../server/api/music/user-playlists/[id].get';
import putMusic from '../../server/api/music/user-playlists/[id].put';
import addMusic from '../../server/api/music/user-playlists/[id]/tracks.post';
import { canAccessVideo, getUserFromSession, requireUser } from '../../server/utils/auth';
import { queryHomePlaylists } from '../../server/utils/homeSections';
import { readMusicRules, readVideoRules, smartTrackIds, smartVideoIds, storedVideoRules } from '../../server/utils/smartPlaylists';
import { createTestDb, insertChannel, insertHiddenVideo, insertMusicArtist, insertSession, insertSubscription, insertUser, insertUserHistory, insertVideo, mockEvent, sessionCookie } from '../helpers/testDb';

const DAY = 86_400_000;
let db: Database.Database;
const u = { id: 'u', role: 'user' as const };
const day = (ago: number) => new Date(Date.now() - ago * DAY).toISOString().slice(0, 10).replace(/-/g, '');
const call = (route: any, opts: any = {}, sid = 'su') => route(mockEvent(sessionCookie(sid), opts) as any) as Promise<any>;
const find = (rules: object) => smartVideoIds(db, u, readVideoRules(rules));
const songs = (rules: object) => smartTrackIds(db, u, readMusicRules(rules));

beforeEach(() => {
  db = createTestDb();
  Object.assign(globalThis, { getDb: () => db, requireUser, getUserFromSession, canAccessVideo });
  db.exec('CREATE TABLE playlists (id TEXT, title TEXT, description TEXT, thumbnail_url TEXT, channel_id TEXT)');
  for (const id of ['u', 'o']) { insertUser(db, { id, role: 'user' }); insertSession(db, { id: `s${id}`, userId: id }); }
  insertChannel(db, { id: 'a', title: 'A' });
  insertChannel(db, { id: 'b', title: 'B' });
  insertChannel(db, { id: 'secret', title: 'S', visibility: 'ultra_private' });
  db.prepare(`UPDATE channels SET categories = '["Gaming"]' WHERE id = 'b'`).run();
  const add = (id: string, channelId: string, over: object) => insertVideo(db, { id, channelId, title: id, downloadStatus: 'completed', duration: 600, uploadDate: day(1), ...over } as any);
  add('one', 'a', { title: 'Blue 100% door', uploadDate: day(1), duration: 300, viewCount: 5 });
  add('two', 'a', { title: 'Red door', uploadDate: day(20), duration: 1200, viewCount: 50, categories: ['Music'] });
  add('three', 'b', { title: 'Blue window', uploadDate: day(400), duration: 4000, viewCount: 1 });
  add('short', 'b', { isShort: true, uploadDate: day(2) });
  add('pending', 'a', { downloadStatus: 'pending' });
  add('hidden', 'a', {});
  add('no', 'secret', {});
  insertHiddenVideo(db, { userId: 'u', videoId: 'hidden' });
  insertUserHistory(db, { userId: 'u', videoId: 'one', watchTimeSeconds: 300, positionSeconds: 299, durationSeconds: 300 });
  insertUserHistory(db, { userId: 'u', videoId: 'two', watchTimeSeconds: 100, positionSeconds: 100, durationSeconds: 1200 });

  insertMusicArtist(db, { id: 'x', name: 'X' });
  insertMusicArtist(db, { id: 'y', name: 'Y' });
  insertMusicArtist(db, { id: 'z', name: 'Z', visibility: 'ultra_private' });
  const track = db.prepare("INSERT INTO music_tracks (id, artist_id, title, genre, duration, download_status, created_at) VALUES (?, ?, ?, ?, 200, 'completed', ?)");
  track.run('t1', 'x', 'Alpha', 'Rock', Date.now() - DAY);
  track.run('t2', 'x', 'beta', 'rock ', Date.now() - 2 * DAY);
  track.run('t3', 'y', 'Gamma', 'Jazz', Date.now() - 90 * DAY);
  track.run('t4', 'z', 'Nope', 'Rock', Date.now());
  const play = db.prepare('INSERT INTO music_play_history (id, track_id, user_id, played_at) VALUES (?, ?, ?, ?)');
  play.run('p1', 't1', 'u', Date.now() - DAY);
  play.run('p2', 't3', 'u', Date.now() - 60 * DAY);
  play.run('p3', 't3', 'u', Date.now() - 61 * DAY);
  play.run('p4', 't2', 'o', Date.now());
  db.prepare('INSERT INTO music_favorites (user_id, track_id, created_at) VALUES (?, ?, 1)').run('u', 't3');
});

describe('video rules', () => {
  it('hold downloaded videos the owner may see and did not hide', () => {
    expect(find({})).toEqual(['one', 'two', 'three']);
    expect(find({ kind: 'all' })).toEqual(['one', 'short', 'two', 'three']);
    expect(find({ kind: 'short' })).toEqual(['short']);
  });

  it('filter on every rule', () => {
    expect(find({ watched: 'unwatched' })).toEqual(['two', 'three']);
    expect(find({ watched: 'started' })).toEqual(['two']);
    expect(find({ watched: 'watched' })).toEqual(['one']);
    expect(find({ channels: ['b'] })).toEqual(['three']);
    expect(find({ categories: ['gaming'] })).toEqual(['three']);
    expect(find({ categories: ['Music', 'Gaming'] })).toEqual(['two', 'three']);
    expect(find({ words: 'DOOR blue' })).toEqual(['one']);
    expect(find({ words: '100%' })).toEqual(['one']);
    expect(find({ words: '%' })).toEqual(['one']);
    expect(find({ maxMinutes: 20 })).toEqual(['one', 'two']);
    expect(find({ minMinutes: 20 })).toEqual(['two', 'three']);
    expect(find({ withinDays: 30 })).toEqual(['one', 'two']);
    expect(find({ followedOnly: true })).toEqual([]);
    insertSubscription(db, { userId: 'u', channelId: 'b' });
    expect(find({ followedOnly: true })).toEqual(['three']);
  });

  it('sort and cut', () => {
    expect(find({ sort: 'oldest' })).toEqual(['three', 'two', 'one']);
    expect(find({ sort: 'popular', limit: 1 })).toEqual(['two']);
    expect(find({ sort: 'longest' })[0]).toBe('three');
    expect(find({ sort: 'random' })).toEqual(find({ sort: 'random' }));
    expect([...find({ sort: 'random' })].sort()).toEqual(['one', 'three', 'two']);
  });

  it('refuse what they do not know', () => {
    for (const bad of [null, [], { sort: 'x' }, { limit: 0 }, { limit: 501 }, { channels: 'a' }, { channels: [1] }, { minMinutes: 1.5 }, { minMinutes: 9, maxMinutes: 3 }, { watched: 1 }, { words: 'x'.repeat(101) }]) {
      expect(() => readVideoRules(bad), JSON.stringify(bad)).toThrow();
    }
    expect(storedVideoRules('{broken')).toMatchObject({ kind: 'video', limit: 100 });
    expect(storedVideoRules(null)).toBeNull();
  });
});

describe('a smart video playlist', () => {
  const create = async (rules: object = { watched: 'unwatched' }) => (await call(createVideo, { method: 'POST', body: { title: 'S', rules } })).playlist.id as string;

  it('is filled each time it is read: page, watch queue, list and home', async () => {
    const id = await create();
    const page = await call(getVideo, { params: { id } });
    expect(page.videos.map((v: any) => v.id)).toEqual(['two', 'three']);
    expect(page.playlist.rules).toMatchObject({ watched: 'unwatched' });
    expect((await call(watchQueue, { params: { id } })).videos.map((v: any) => v.id)).toEqual(['two', 'three']);
    const listed = (await call(listVideo)).playlists[0];
    expect(listed).toMatchObject({ smart: true, video_count: 2 });
    expect(listed).not.toHaveProperty('rules');
    expect(queryHomePlaylists(db, u, 5)[0]).toMatchObject({ id, video_count: 2, cover_video_id: 'two' });

    insertUserHistory(db, { userId: 'u', videoId: 'three', watchTimeSeconds: 4000, positionSeconds: 4000, durationSeconds: 4000 });
    expect((await call(getVideo, { params: { id } })).videos.map((v: any) => v.id)).toEqual(['two']);
  });

  it('stays private, and an admin sees what its owner sees', async () => {
    const id = await create();
    await expect(call(getVideo, { params: { id } }, 'so')).rejects.toMatchObject({ statusCode: 404 });
    expect((await call(listVideo, {}, 'so')).playlists).toEqual([]);
    await expect(call(putVideo, { method: 'PUT', params: { id }, body: { visibility: 'public' } })).rejects.toMatchObject({ statusCode: 400 });
    await expect(call(createVideo, { method: 'POST', body: { title: 'S', visibility: 'public', rules: {} } })).rejects.toMatchObject({ statusCode: 400 });
    insertUser(db, { id: 'ad', role: 'admin' });
    insertSession(db, { id: 'sad', userId: 'ad' });
    expect((await call(getVideo, { params: { id } }, 'sad')).videos.map((v: any) => v.id)).toEqual(['two', 'three']);
  });

  it('changes its rules and title, takes no video by hand, and is not offered for it', async () => {
    const id = await create();
    await call(putVideo, { method: 'PUT', params: { id }, body: { title: 'New', rules: { channels: ['b'] } } });
    const page = await call(getVideo, { params: { id } });
    expect(page.playlist.title).toBe('New');
    expect(page.videos.map((v: any) => v.id)).toEqual(['three']);
    await expect(call(entriesVideo, { method: 'POST', params: { id }, body: { action: 'add', videoId: 'one' } })).rejects.toMatchObject({ statusCode: 400 });
    expect((await call(listVideo, { path: '/x?videoId=one' })).playlists).toEqual([]);
  });

  it('an ordinary playlist keeps its list and cannot be given rules', async () => {
    const { playlist } = await call(createVideo, { method: 'POST', body: { title: 'Plain' } });
    await call(entriesVideo, { method: 'POST', params: { id: playlist.id }, body: { action: 'add', videoId: 'one' } });
    const page = await call(getVideo, { params: { id: playlist.id } });
    expect(page.videos.map((v: any) => v.id)).toEqual(['one']);
    expect(page.playlist.rules).toBeNull();
    await expect(call(putVideo, { method: 'PUT', params: { id: playlist.id }, body: { rules: {} } })).rejects.toMatchObject({ statusCode: 400 });
    expect(await call(putVideo, { method: 'PUT', params: { id: playlist.id }, body: { visibility: 'public' } })).toEqual({ success: true, visibility: 'public' });
  });

  it('counts before it is saved', async () => {
    expect(await call(previewVideo, { method: 'POST', body: { rules: { kind: 'all' } } })).toEqual({ count: 4 });
    await expect(call(previewVideo, { method: 'POST', body: {} })).rejects.toMatchObject({ statusCode: 400 });
  });
});

describe('smart music playlists', () => {
  it('filter and sort on the owner\'s own plays and likes', () => {
    expect(songs({})).toEqual(['t1', 't2', 't3']);
    expect(songs({ genres: ['ROCK'] })).toEqual(['t1', 't2']);
    expect(songs({ artists: ['y', 'z'] })).toEqual(['t3']);
    expect(songs({ likedOnly: true })).toEqual(['t3']);
    expect(songs({ played: 'never' })).toEqual(['t2']);
    expect(songs({ played: 'notLately' })).toEqual(['t2', 't3']);
    expect(songs({ played: 'played', sort: 'mostPlayed' })).toEqual(['t3', 't1']);
    expect(songs({ sort: 'longUnheard' })).toEqual(['t2', 't3', 't1']);
    expect(songs({ sort: 'title' })).toEqual(['t1', 't2', 't3']);
    expect(songs({ withinDays: 30 })).toEqual(['t1', 't2']);
  });

  it('are filled when read, refuse a song by hand, and are left out of "Add to playlist"', async () => {
    const made = await call(createMusic, { method: 'POST', body: { title: 'S', rules: { genres: ['Rock'] } } });
    expect(made).toMatchObject({ trackCount: 2, rules: { genres: ['Rock'] } });
    expect((await call(getMusic, { params: { id: made.id } })).tracks.map((t: any) => t.id)).toEqual(['t1', 't2']);
    expect(await call(putMusic, { method: 'PUT', params: { id: made.id }, body: { title: 'S2', rules: { likedOnly: true } } })).toMatchObject({ title: 'S2', trackCount: 1 });
    await expect(call(addMusic, { method: 'POST', params: { id: made.id }, body: { trackId: 't1' } })).rejects.toMatchObject({ statusCode: 400 });
    expect(await call(listMusic)).toHaveLength(1);
    expect(await call(listMusic, { path: '/x?containsTrack=t1' })).toEqual([]);
    const plain = await call(createMusic, { method: 'POST', body: { title: 'P' } });
    expect(plain.rules).toBeNull();
    await expect(call(putMusic, { method: 'PUT', params: { id: plain.id }, body: { rules: {} } })).rejects.toMatchObject({ statusCode: 400 });
  });
});
