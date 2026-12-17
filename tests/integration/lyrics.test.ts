import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type Database from 'better-sqlite3';
import route from '../../server/api/music/tracks/[id]/lyrics.get';
import setRoute from '../../server/api/admin/settings/lyrics.post';
import { LYRICS_RETRY_MS, findLyrics, getTrackLyrics, pickSearchResult, resetLyricsState, setLyricsEnabled } from '../../server/utils/lyrics';
import { activeLine, parseLrc } from '../../shared/lrc';
import { createTestDb, insertMusicArtist, insertSession, insertUser, mockEvent, sessionCookie } from '../helpers/testDb';

let db: Database.Database;
let calls: URL[];
let answers: Record<string, () => Response>;
const json = (body: unknown, status = 200, headers = {}) => () => new Response(JSON.stringify(body), { status, headers });
const get = (id: string) => route(mockEvent(undefined, { params: { id } }) as any) as Promise<any>;
const song = { title: 'Blue Door', artist: 'The Band', album: null, duration: 200 };
const record = (over = {}) => ({ trackName: 'Blue Door', artistName: 'The Band', duration: 200, instrumental: false, plainLyrics: 'one\ntwo', syncedLyrics: '[00:01.00] one\n[00:02.50] two', ...over });

beforeEach(() => {
  db = createTestDb();
  (globalThis as any).getDb = () => db;
  insertMusicArtist(db, { id: 'a', name: 'The Band - Topic' });
  insertMusicArtist(db, { id: 'p', name: 'Hidden', visibility: 'private' });
  const add = db.prepare("INSERT INTO music_tracks (id, artist_id, title, duration, download_status, created_at) VALUES (?, ?, ?, 200, 'completed', 1)");
  add.run('t1', 'a', 'The Band - Blue Door (Official Video)');
  add.run('t2', 'p', 'Secret');
  setLyricsEnabled(db, true);
  resetLyricsState();
  calls = [];
  answers = { get: json({}, 404), search: json([]) };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const u = new URL(url);
    calls.push(u);
    return answers[u.pathname.split('/').pop()!]!();
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe('LRC', () => {
  it('reads times, repeated lines, the offset, and ignores tags and word times', () => {
    expect(parseLrc('[ar:X]\r\n[offset:+500]\n[00:10.5][01:00.25] again\n[00:02] <00:02.10>first  <00:02.50>line\n[00:05.00]\nno time')).toEqual([
      { time: 1.5, text: 'first line' }, { time: 4.5, text: '' }, { time: 10, text: 'again' }, { time: 59.75, text: 'again' },
    ]);
  });

  it('finds the line being sung', () => {
    const lines = [{ time: 1, text: 'a' }, { time: 2, text: 'b' }, { time: 5, text: 'c' }];
    expect([0, 1, 1.9, 4.9, 60].map((t) => activeLine(lines, t))).toEqual([-1, 0, 0, 1, 2]);
    expect(activeLine([], 3)).toBe(-1);
  });
});

describe('asking LRCLIB', () => {
  it('sends the cleaned title and artist, once per song', async () => {
    answers.get = json(record());
    expect(await get('t1')).toEqual({ synced: [{ time: 1, text: 'one' }, { time: 2.5, text: 'two' }], plain: 'one\ntwo', instrumental: false });
    expect(Object.fromEntries(calls[0]!.searchParams)).toEqual({ track_name: 'Blue Door', artist_name: 'The Band', duration: '200' });
    await get('t1');
    expect(calls).toHaveLength(1);
  });

  it('searches when the length is not known there, and only keeps times that fit', async () => {
    answers.search = json([record({ duration: 209 }), record({ artistName: 'Someone Else' }), record({ trackName: 'Red Window' })]);
    expect(await findLyrics(song)).toEqual({ synced: null, plain: 'one\ntwo', instrumental: false });
    answers.search = json([record({ duration: 209 }), record({ duration: 202 })]);
    expect((await findLyrics(song))?.synced).toContain('[00:01.00]');
    expect(pickSearchResult([record({ duration: 290 })], song)).toBeNull();
    expect(pickSearchResult({ nope: 1 }, song)).toBeNull();
    // Only timed lyrics, for another length: shown as plain text.
    expect(pickSearchResult([record({ duration: 210, plainLyrics: null })], song)).toEqual({ synced: null, plain: 'one\ntwo', instrumental: false });
  });

  it('remembers that there are none, for two weeks', async () => {
    expect(await get('t1')).toEqual({ synced: null, plain: null, instrumental: false });
    const asked = calls.length;
    await get('t1');
    expect(calls).toHaveLength(asked);
    db.prepare('UPDATE music_lyrics SET fetched_at = ?').run(Date.now() - LYRICS_RETRY_MS - 1);
    await get('t1');
    expect(calls.length).toBeGreaterThan(asked);
  });

  it('two people opening the same lyrics ask once', async () => {
    answers.get = json(record());
    await Promise.all([getTrackLyrics(db, 't1'), getTrackLyrics(db, 't1')]);
    expect(calls).toHaveLength(1);
  });

  it('stores nothing after a failure, and stays away when asked to wait', async () => {
    answers.get = json({}, 429, { 'retry-after': '120' });
    await expect(get('t1')).rejects.toMatchObject({ statusCode: 502 });
    await expect(get('t1')).rejects.toMatchObject({ statusCode: 502 });
    expect(calls).toHaveLength(1);
    expect(db.prepare('SELECT COUNT(*) AS n FROM music_lyrics').get()).toEqual({ n: 0 });
  });
});

describe('who gets them', () => {
  it('hidden songs and a server with lyrics off answer 404 without asking anyone', async () => {
    await expect(get('t2')).rejects.toMatchObject({ statusCode: 404 });
    await expect(get('nope')).rejects.toMatchObject({ statusCode: 404 });
    setLyricsEnabled(db, false);
    await expect(get('t1')).rejects.toMatchObject({ statusCode: 404 });
    expect(calls).toHaveLength(0);
  });

  it('only an admin turns them on', async () => {
    insertUser(db, { id: 'u', role: 'user' });
    insertUser(db, { id: 'ad', role: 'admin' });
    insertSession(db, { id: 'su', userId: 'u' });
    insertSession(db, { id: 'sa', userId: 'ad' });
    const set = (sid: string, body: any) => setRoute(mockEvent(sessionCookie(sid), { method: 'POST', body }) as any);
    await expect(set('su', { enabled: true })).rejects.toMatchObject({ statusCode: 403 });
    await expect(set('sa', {})).rejects.toMatchObject({ statusCode: 400 });
    expect(await set('sa', { enabled: false })).toEqual({ enabled: false });
  });
});
