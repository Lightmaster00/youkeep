import { describe, it, expect, beforeEach } from 'vitest';
import type Database from 'better-sqlite3';
import tracks from '../../server/api/music/tracks/index.get';
import albums from '../../server/api/music/albums/index.get';
import artists from '../../server/api/music/artists/index.get';
import favorites from '../../server/api/music/favorites/index.get';
import shows from '../../server/api/podcasts/shows/index.get';
import showEpisodes from '../../server/api/podcasts/shows/[id]/episodes.get';
import episodes from '../../server/api/podcasts/episodes/recent.get';
import { getUserFromSession } from '../../server/utils/auth';
import { SORTS } from '../../shared/mediaSorts';
import {
  createTestDb, insertMusicAlbum, insertMusicArtist, insertMusicPlay, insertMusicTrack, insertPodcastEpisode,
  insertPodcastShow, insertSession, insertUser, mockEvent, sessionCookie,
} from '../helpers/testDb';

let db: Database.Database;
const ACCENTED_E = String.fromCharCode(0xc9);

beforeEach(() => {
  db = createTestDb();
  (globalThis as any).getDb = () => db;
  (globalThis as any).getUserFromSession = getUserFromSession;
  insertUser(db, { id: 'u', role: 'user' });
  insertSession(db, { id: 's', userId: 'u' });

  insertMusicArtist(db, { id: 'z', name: 'zebra', visibility: 'public' });
  insertMusicArtist(db, { id: 'e', name: `${ACCENTED_E}toile`, visibility: 'public' });
  insertMusicArtist(db, { id: 'f', name: 'Fanfare', visibility: 'public' });
  insertMusicArtist(db, { id: 'hidden', name: 'Hidden', visibility: 'private' });
  insertMusicAlbum(db, { id: 'old', artistId: 'z', title: 'Old', releaseYear: 1990 });
  insertMusicAlbum(db, { id: 'new', artistId: 'f', title: 'New', releaseYear: 2024 });
  insertMusicAlbum(db, { id: 'undated', artistId: 'f', title: 'Undated' });
  const song = (id: string, artistId: string, albumId: string | null, title: string, date: string | null, views: number | null, createdAt: number) => {
    insertMusicTrack(db, { id, artistId, albumId, title, localFilePath: `/m/${id}`, createdAt });
    db.prepare('UPDATE music_tracks SET upload_date = ?, view_count = ? WHERE id = ?').run(date, views, id);
  };
  song('t1', 'z', 'old', 'beta', '19900101', 500, 3);
  song('t2', 'f', 'new', 'Alpha', '20240101', 20, 1);
  song('t3', 'f', 'undated', `${ACCENTED_E}cho`, null, null, 2);
  song('t4', 'e', null, 'Foxtrot', '20000101', null, 4);
  song('t5', 'hidden', null, 'Secret', '20250101', 9999, 5);
  insertMusicPlay(db, { id: 'p1', trackId: 't4', userId: 'u' });
});

const get = (handler: any, path: string, cookie?: string, params?: Record<string, string>) => handler(mockEvent(cookie, { path, params }));
const ids = (rows: any[]) => rows.map((row) => row.id);

describe('the music library', () => {
  const songs = async (sort: string) => ids((await get(tracks, `/api/music/tracks?sort=${sort}`)).tracks);

  it('files accented titles with their letter, whatever the case', async () => {
    expect(await songs('name_asc')).toEqual(['t2', 't1', 't3', 't4']);
    expect(await songs('name_desc')).toEqual(['t4', 't3', 't1', 't2']);
    expect(ids((await get(artists, '/api/music/artists?sort=name_asc')).artists)).toEqual(['e', 'f', 'z']);
  });

  it('keeps unknown release dates last in both directions', async () => {
    expect(await songs('date_desc')).toEqual(['t2', 't4', 't1', 't3']);
    expect(await songs('date_asc')).toEqual(['t1', 't4', 't2', 't3']);
    expect(ids((await get(albums, '/api/music/albums?sort=date_desc')).albums)).toEqual(['new', 'old', 'undated']);
    expect(ids((await get(albums, '/api/music/albums?sort=date_asc')).albums)).toEqual(['old', 'new', 'undated']);
  });

  it('ranks by views, then by how often a song is played here', async () => {
    expect(await songs('popular')).toEqual(['t1', 't2', 't4', 't3']);
    expect(ids((await get(albums, '/api/music/albums?sort=popular')).albums)).toEqual(['old', 'new', 'undated']);
    expect(ids((await get(artists, '/api/music/artists?sort=popular')).artists)).toEqual(['z', 'f', 'e']);
  });

  it('never shows what the viewer may not see, and pages with a total', async () => {
    const guest = await get(tracks, '/api/music/tracks?limit=2&offset=2');
    expect(ids(guest.tracks)).toEqual(['t3', 't2']);
    expect(guest.total).toBe(4);
    expect((await get(tracks, '/api/music/tracks', sessionCookie('s'))).total).toBe(5);
  });

  it('applies the filters of the library to songs and albums', async () => {
    db.prepare("UPDATE music_tracks SET genre = 'Jazz' WHERE id IN ('t1', 't4')").run();
    expect(ids((await get(tracks, '/api/music/tracks?genre=Jazz')).tracks)).toEqual(['t4', 't1']);
    expect((await get(albums, '/api/music/albums?genre=Jazz')).total).toBe(1);
    expect(ids((await get(albums, '/api/music/albums?year=2024')).albums)).toEqual(['new']);
  });

  it('sorts the liked songs', async () => {
    for (const [id, at] of [['t2', 30], ['t1', 20], ['t4', 10]] as const) {
      db.prepare('INSERT INTO music_favorites (user_id, track_id, created_at) VALUES (?, ?, ?)').run('u', id, at);
    }
    const liked = async (query: string) => ids((await get(favorites, `/api/music/favorites${query}`, sessionCookie('s'))).items);
    expect(await liked('')).toEqual(['t2', 't1', 't4']);
    expect(await liked('?sort=popular')).toEqual(['t1', 't2', 't4']);
  });
});

describe('podcasts', () => {
  beforeEach(() => {
    insertPodcastShow(db, { id: 'a', title: 'Zoo', visibility: 'public' });
    insertPodcastShow(db, { id: 'b', title: 'Ants', visibility: 'public' });
    const episode = (id: string, showId: string, title: string, ts: number, duration: number) => {
      insertPodcastEpisode(db, { id, showId, title, localFilePath: `/p/${id}` });
      db.prepare('UPDATE podcast_episodes SET pub_ts = ?, duration = ? WHERE id = ?').run(ts, duration, id);
    };
    episode('e1', 'a', 'Two', 200, 60);
    episode('e2', 'a', 'One', 100, 600);
    episode('e3', 'b', 'Three', 300, 300);
  });

  it('sorts shows by their latest episode, name and number of episodes', async () => {
    const list = async (sort: string) => ids((await get(shows, `/api/podcasts/shows?sort=${sort}`)).shows);
    expect(await list('name_asc')).toEqual(['b', 'a']);
    expect(await list('date_desc')).toEqual(['b', 'a']);
    expect(await list('episodes_desc')).toEqual(['a', 'b']);
    db.prepare('INSERT INTO podcast_show_follows (user_id, show_id, created_at) VALUES (?, ?, ?)').run('u', 'a', 1);
    expect(await list('popular')).toEqual(['a', 'b']);
  });

  it('sorts episodes, all together and within a show', async () => {
    expect(ids((await get(episodes, '/api/podcasts/episodes/recent?sort=name_asc')).episodes)).toEqual(['e2', 'e3', 'e1']);
    expect(ids((await get(episodes, '/api/podcasts/episodes/recent?sort=duration_desc')).episodes)).toEqual(['e2', 'e3', 'e1']);
    expect(ids((await get(showEpisodes, '/api/podcasts/shows/a/episodes?sort=date_desc', undefined, { id: 'a' })).episodes)).toEqual(['e1', 'e2']);
    expect(ids((await get(showEpisodes, '/api/podcasts/shows/a/episodes?sort=date_asc', undefined, { id: 'a' })).episodes)).toEqual(['e2', 'e1']);
  });
});

describe('every sort offered', () => {
  const ROUTES: Array<[keyof typeof SORTS, any, string, Record<string, string>?]> = [
    ['tracks', tracks, '/api/music/tracks'],
    ['albums', albums, '/api/music/albums'],
    ['artists', artists, '/api/music/artists'],
    ['shows', shows, '/api/podcasts/shows'],
    ['episodes', episodes, '/api/podcasts/episodes/recent'],
    ['episodes', showEpisodes, '/api/podcasts/shows/a/episodes', { id: 'a' }],
  ];

  it.each(ROUTES)('works on %s and refuses an unknown one', async (list, handler, path, params) => {
    insertPodcastShow(db, { id: 'a', title: 'A', visibility: 'public' });
    for (const sort of SORTS[list]) await get(handler, `${path}?sort=${sort}`, undefined, params);
    await expect(get(handler, `${path}?sort=nope`, undefined, params)).rejects.toMatchObject({ statusCode: 400 });
  });
});
