import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type Database from 'better-sqlite3';
import { getQuery } from 'h3';
import listHandler from '../../server/api/videos/index.get';
import detailHandler from '../../server/api/videos/[id].get';
import settingsPost from '../../server/api/admin/settings/dearrow.post';
import thumbRoute from '../../server/routes/downloads-dearrow/[id].get';
import { canAccessVideo, getUserFromSession } from '../../server/utils/auth';
import {
  DEARROW_TTL_MS, getDearrowSettings, hashPrefix, pickBranding, resetDearrowForTests, setDearrowSettings, whenDearrowQueueIdle,
} from '../../server/utils/dearrow';
import { dearrowThumbDeps, resetDearrowThumbnailsForTests } from '../../server/utils/dearrowThumbnails';
import { getThumbCacheDir, thumbnailDeps } from '../../server/utils/thumbnails';
import { buildVideoPaths } from '../../server/utils/videoPaths';
import { moduleForPath } from '../../server/utils/modules';
import { assertInTmp, insertChannel, insertSession, insertUser, insertVideo, mockEvent, sessionCookie } from '../helpers/testDb';

let db: Database.Database;
let dir: string;
let fetchMock: ReturnType<typeof vi.fn>;
let answers: Record<string, any>;
const { openDatabase } = await vi.importActual<typeof import('../../server/utils/db')>('../../server/utils/db');

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const title = (t: string, over: object = {}) => ({ titles: [{ title: t, original: false, votes: 1, locked: false, ...over }], thumbnails: [], videoDuration: null });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yk-dearrow-'));
  assertInTmp(dir);
  db = openDatabase(path.join(dir, 'youkeep.db'));
  Object.assign(globalThis as any, { getDb: () => db, getUserFromSession, canAccessVideo, getQuery, requireAdmin: async () => ({ id: 'a', role: 'admin' }) });
  resetDearrowForTests();
  resetDearrowThumbnailsForTests();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  answers = {};
  fetchMock = vi.fn(async () => json(answers));
  vi.stubGlobal('fetch', fetchMock);
  insertChannel(db, { id: 'ch', title: 'Chan', customSavePath: dir });
  insertVideo(db, { id: 'v1', channelId: 'ch', title: 'YOU WON\'T BELIEVE THIS', downloadStatus: 'completed' });
});
afterEach(async () => {
  await whenDearrowQueueIdle();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(getThumbCacheDir(), { recursive: true, force: true });
});

const list = async (cookie?: string) => ((await listHandler(mockEvent(cookie, { path: '/api/videos' }))) as any).videos as any[];
const cache = (id: string, t: string | null, time: number | null = null, duration: number | null = null, at = Date.now()) =>
  db.prepare('INSERT OR REPLACE INTO video_dearrow (video_id, title, thumb_time, video_duration, fetched_at) VALUES (?, ?, ?, ?, ?)').run(id, t, time, duration, at);

describe('which submission counts', () => {
  it.each([
    ['best first', [{ title: 'Good', votes: 0, locked: false, original: false }, { title: 'Other', votes: 9 }], 'Good'],
    ['voted down', [{ title: 'Bad', votes: -1, locked: false, original: false }], null],
    ['locked wins over votes', [{ title: 'Locked', votes: -1, locked: true, original: false }], 'Locked'],
    ['the original preferred', [{ title: 'As uploaded', votes: 5, locked: false, original: true }], null],
    ['formatter marks', [{ title: '>iPhone vs >NASA, 5 > 3', votes: 1, original: false }], 'iPhone vs NASA, 5 > 3'],
    ['garbage', 'nope', null],
  ])('%s', (_label, titles, expected) => {
    expect(pickBranding({ titles }).title).toBe(expected);
  });

  it('keeps the thumbnail time unless the original is preferred', () => {
    expect(pickBranding({ thumbnails: [{ timestamp: 12.5, original: false, votes: 0 }], videoDuration: 60 })).toEqual({ title: null, thumbTime: 12.5, videoDuration: 60 });
    expect(pickBranding({ thumbnails: [{ timestamp: null, original: true, votes: 9 }] }).thumbTime).toBeNull();
    expect(pickBranding(null)).toEqual({ title: null, thumbTime: null, videoDuration: null });
  });
});

describe('titles', () => {
  it('off by default: nothing is asked, nothing changes', async () => {
    cache('v1', 'A calm title');
    expect((await list())[0].title).toBe('YOU WON\'T BELIEVE THIS');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('asks with a hash prefix only, then shows the answer, to guests too', async () => {
    setDearrowSettings(db, { titles: true });
    answers = { v1: title('A calm title'), other: title('Not ours') };
    expect((await list())[0].title).toBe('YOU WON\'T BELIEVE THIS'); // never waits
    await whenDearrowQueueIdle();
    const url = String(fetchMock.mock.calls[0]![0]);
    expect(url).toBe(`https://sponsor.ajay.app/api/branding/${hashPrefix('v1')}`);
    expect(url).not.toContain('v1');

    expect((await list())[0]).toMatchObject({ title: 'A calm title', original_title: 'YOU WON\'T BELIEVE THIS', title_source: 'dearrow' });
    const detail = await detailHandler(mockEvent(undefined, { path: '/api/videos/v1', params: { id: 'v1' } })) as any;
    expect(detail.video.title).toBe('A calm title');
    expect(fetchMock).toHaveBeenCalledTimes(1); // answered from the cache
    expect((db.prepare("SELECT title FROM videos WHERE id = 'v1'").get() as any).title).toBe('YOU WON\'T BELIEVE THIS');
    expect((db.prepare('SELECT COUNT(*) AS n FROM video_dearrow').get() as any).n).toBe(1);

    setDearrowSettings(db, { titles: false });
    expect((await list())[0].title).toBe('YOU WON\'T BELIEVE THIS');
  });

  it('remembers that nothing was submitted (404), and asks again once old', async () => {
    setDearrowSettings(db, { titles: true });
    fetchMock.mockImplementation(async () => json('Not Found', 404));
    await list(); await whenDearrowQueueIdle();
    await list(); await whenDearrowQueueIdle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    db.prepare('UPDATE video_dearrow SET fetched_at = ?').run(Date.now() - DEARROW_TTL_MS - 1);
    await list(); await whenDearrowQueueIdle();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('a failure stores nothing and is not repeated at every view', async () => {
    setDearrowSettings(db, { titles: true });
    fetchMock.mockImplementation(async () => json({}, 429));
    await list(); await whenDearrowQueueIdle();
    await list(); await whenDearrowQueueIdle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(db.prepare('SELECT * FROM video_dearrow').all()).toEqual([]);
  });

  it('a title translated for the viewer stays', async () => {
    setDearrowSettings(db, { titles: true });
    cache('v1', 'A calm title');
    insertUser(db, { id: 'u1', role: 'user' });
    insertSession(db, { id: 's1', userId: 'u1' });
    db.prepare("UPDATE users SET content_language = 'fr' WHERE id = 'u1'").run();
    db.prepare("INSERT INTO video_translations (video_id, lang, title, fetched_at) VALUES ('v1', 'fr', 'Titre traduit', ?)").run(Date.now());
    const row = (await list(sessionCookie('s1')))[0];
    expect(row.title).toBe('Titre traduit');
    expect(row.title_source).toBeUndefined();
  });
});

describe('thumbnails', () => {
  let runFfmpeg: ReturnType<typeof vi.fn>;
  const get = (query = '?t=12') => thumbRoute(mockEvent(undefined, { path: `/downloads-dearrow/v1${query}`, params: { id: 'v1' } }));
  const getEvent = async (query = '?t=12') => {
    const event = mockEvent(undefined, { path: `/downloads-dearrow/v1${query}`, params: { id: 'v1' } });
    const result: any = await thumbRoute(event);
    result?.on?.('error', () => {}); result?.destroy?.();
    return event;
  };

  beforeEach(() => {
    const p = buildVideoPaths({ baseDir: dir, channelFolder: 'Chan', title: 'T', id: 'v1' });
    fs.mkdirSync(p.dir, { recursive: true });
    fs.writeFileSync(path.join(p.dir, `${p.baseName}.mp4`), 'video');
    db.prepare('UPDATE videos SET local_video_path = ?, local_thumbnail_path = ?, duration = 60').run(p.videoUrlFor('mp4'), p.thumbUrlFor('jpg'));
    setDearrowSettings(db, { thumbnails: true });
    cache('v1', null, 12, 60);
    vi.spyOn(dearrowThumbDeps, 'probeDuration').mockResolvedValue(60.4);
    runFfmpeg = vi.spyOn(thumbnailDeps, 'runFfmpeg').mockImplementation(async (args) => { fs.writeFileSync(args.at(-1)!, 'frame'); }) as any;
  });

  it('lists point at the picked frame, made once from the local file', async () => {
    expect((await list())[0].local_thumbnail_path).toBe('/downloads-dearrow/v1?t=12');
    const event = await getEvent();
    expect(event.node.res.statusCode).toBe(200);
    expect(event.node.res.headers['content-type']).toBe('image/jpeg');
    const args = runFfmpeg.mock.calls[0]![0] as string[];
    expect(args.slice(args.indexOf('-ss'), args.indexOf('-ss') + 2)).toEqual(['-ss', '12']);
    await getEvent();
    expect(runFfmpeg).toHaveBeenCalledTimes(1);
  });

  it('a file cut by SponsorBlock keeps its own thumbnail', async () => {
    vi.spyOn(dearrowThumbDeps, 'probeDuration').mockResolvedValue(45);
    const event = await getEvent('?t=12&w=320');
    expect(event.node.res.statusCode).toBe(302);
    expect(runFfmpeg).not.toHaveBeenCalled();
  });

  it('an ffmpeg failure falls back, and is not retried at every view', async () => {
    runFfmpeg.mockRejectedValue(new Error('no'));
    expect((await getEvent()).node.res.statusCode).toBe(302);
    expect((await getEvent()).node.res.statusCode).toBe(302);
    expect(runFfmpeg).toHaveBeenCalledTimes(1);
  });

  it('a private video is the same 404 as a missing one', async () => {
    db.prepare("UPDATE videos SET visibility = 'private'").run();
    await expect(get()).rejects.toMatchObject({ statusCode: 404 });
    await expect(thumbRoute(mockEvent(undefined, { path: '/downloads-dearrow/zz', params: { id: 'zz' } }))).rejects.toMatchObject({ statusCode: 404 });
    expect(runFfmpeg).not.toHaveBeenCalled();
  });

  it('shorts and videos without a local thumbnail are left alone', async () => {
    db.prepare('UPDATE videos SET is_short = 1').run();
    const rows = [{ id: 'v1', title: 'x', local_thumbnail_path: null }];
    const { overlayDearrow } = await import('../../server/utils/dearrow');
    overlayDearrow(db, rows, { titles: false, thumbnails: true });
    expect(rows[0]!.local_thumbnail_path).toBeNull();
    const short = [{ id: 'v1', title: 'x', is_short: 1, local_thumbnail_path: '/downloads/a/b.jpg' }];
    overlayDearrow(db, short, { titles: false, thumbnails: true });
    expect(short[0]!.local_thumbnail_path).toBe('/downloads/a/b.jpg');
  });

  it('belongs to the Video module', () => {
    expect(moduleForPath('/downloads-dearrow/v1')).toBe('video');
  });
});

it('the admin route changes only what is sent and refuses anything else', async () => {
  insertUser(db, { id: 'admin', role: 'admin' });
  insertSession(db, { id: 'sa', userId: 'admin' });
  const post = (body: unknown) => settingsPost(mockEvent(sessionCookie('sa'), { method: 'POST', body }));
  expect(await post({ titles: true })).toEqual({ titles: true, thumbnails: false });
  expect(await post({ thumbnails: true })).toEqual({ titles: true, thumbnails: true });
  expect(getDearrowSettings(db)).toEqual({ titles: true, thumbnails: true });
  await expect(settingsPost(mockEvent(undefined, { method: 'POST', body: { titles: true } }))).rejects.toMatchObject({ statusCode: 401 });
  await expect(post({})).rejects.toMatchObject({ statusCode: 400 });
  await expect(post({ titles: 'yes' })).rejects.toMatchObject({ statusCode: 400 });
});
