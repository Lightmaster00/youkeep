import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type Database from 'better-sqlite3';
import { assertInTmp, mockEvent, sessionCookie } from '../helpers/testDb';

// ffmpeg and the network are replaced: what is tested is the way of a file
// from its first byte to the library, and who may send one.
const probes = vi.hoisted(() => ({ next: {} as any }));
vi.mock('../../server/utils/mediaProbe', async (original) => ({
  ...(await original<typeof import('../../server/utils/mediaProbe')>()),
  probeFile: vi.fn(async () => {
    if (probes.next instanceof Error) throw probes.next;
    return { duration: 100, video: null, audio: { codec: 'mp3' }, coverIndex: null, subtitles: [], tags: {}, ...probes.next };
  }),
  extractFrame: vi.fn(async () => false),
  normalizeCover: vi.fn(async (_from: string, to: string) => { fs.writeFileSync(to, 'jpeg'); return true; }),
  convertFile: vi.fn(async (_from: string, to: string) => { fs.writeFileSync(to, 'converted'); }),
}));
vi.mock('../../server/utils/channelIngest', async (original) => ({
  ...(await original<typeof import('../../server/utils/channelIngest')>()),
  ensureChannelExists: (d: Database.Database, id: string, title: string) => d.prepare("INSERT OR IGNORE INTO channels (id, title, sync_status, created_at) VALUES (?, ?, 'paused', 1)").run(id, title),
}));
vi.mock('../../server/utils/loudness', () => ({ measureNewMedia: vi.fn() }));
vi.mock('../../server/utils/subtitleIndex', () => ({ indexNewVideoSubtitles: vi.fn() }));
const realDb = await vi.importActual<typeof import('../../server/utils/db')>('../../server/utils/db');
let db: Database.Database;
vi.mock('../../server/utils/db', async (original) => ({ ...(await original<object>()), getDb: () => db }));

const auth = await import('../../server/utils/auth');
const { identifyDeps } = await import('../../server/utils/mediaIdentify');
const imports = await import('../../server/utils/mediaImports');
const { builtinDownloadsDirs } = await import('../../server/utils/downloadFolders');
const guards = (await import('../../server/middleware/requestGuards')).default;
const handlers = import.meta.glob<{ default: any }>('../../server/api/admin/media-imports/**/*.ts');
const route = async (name: string) => (await handlers[`../../server/api/admin/media-imports/${name}.ts`]!()).default;

let dir: string;
const before = { ...builtinDownloadsDirs };

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yk-imports-'));
  assertInTmp(dir);
  for (const kind of ['videos', 'music', 'podcasts'] as const) {
    builtinDownloadsDirs[kind] = path.join(dir, kind);
    fs.mkdirSync(builtinDownloadsDirs[kind]);
  }
  db = realDb.openDatabase(path.join(dir, 'youkeep.db'));
  (globalThis as any).getDb = () => db;
  Object.assign(globalThis as any, auth);
  for (const role of ['admin', 'user'] as const) {
    db.prepare('INSERT INTO users (id, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, 1)').run(role, role, 'x', role);
    db.prepare('INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)').run(`s-${role}`, role, Date.now() + 3_600_000);
  }
  probes.next = {};
  imports.importDeps.fetchPicture = async () => null;
  for (const key of ['youtubeVideo', 'youtubeSearch', 'songs', 'episodes'] as const) vi.spyOn(identifyDeps, key as any).mockResolvedValue(key === 'youtubeVideo' ? null : []);
});
afterEach(async () => {
  await imports.whenImportsIdle();
  db.close();
  Object.assign(builtinDownloadsDirs, before);
  fs.rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const part = (text: string) => [Buffer.from(text)] as unknown as AsyncIterable<Buffer>;
async function send(fileName: string, content = 'content', kind?: string) {
  const item = await imports.createImport(db, { fileName, size: content.length, kind });
  await imports.receivePart(db, item.id, 0, part(content), content.length);
  await imports.whenImportsIdle();
  return imports.getImport(db, item.id);
}
const files = (folder: string) => (fs.readdirSync(path.join(dir, folder), { recursive: true }) as string[]).filter((f) => fs.statSync(path.join(dir, folder, f)).isFile()).sort();
const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

describe('receiving a file', () => {
  it('takes it in parts, and tells where to go on after a cut', async () => {
    probes.next = { tags: { title: 'T', artist: 'A' } };
    const { id } = await imports.createImport(db, { fileName: 'a.mp3', size: 6 });
    expect((await imports.receivePart(db, id, 0, part('abc'), 3)).received).toBe(3);
    await expect(imports.receivePart(db, id, 0, part('abc'), 3)).rejects.toMatchObject({ statusCode: 409, data: { received: 3 } });
    await expect(imports.receivePart(db, id, 3, part('d'), 3)).rejects.toMatchObject({ statusCode: 400 });
    await expect(imports.receivePart(db, id, 3, part('defg'), 4)).rejects.toMatchObject({ statusCode: 400 });
    expect(imports.getImport(db, id).received).toBe(3);
    await imports.receivePart(db, id, 3, part('def'), 3);
    await imports.whenImportsIdle();
    expect(imports.getImport(db, id).status).toBe('done');
    expect(fs.readFileSync(path.join(dir, 'music', files('music')[0]!), 'utf8')).toBe('abcdef');
  });

  it('refuses other files, and never leaves its folder', async () => {
    for (const body of [{ fileName: 'a.exe', size: 1 }, { fileName: 'a.mp3', size: 0 }, { fileName: '', size: 1 }, { fileName: 'a.mp3', size: 1, kind: 'film' }]) {
      await expect(imports.createImport(db, body)).rejects.toMatchObject({ statusCode: 400 });
    }
    expect((await imports.createImport(db, { fileName: '../../etc/a.mp3', size: 1 })).fileName).toBe('a.mp3');
  });
});

describe('the robot', () => {
  it('files what it is sure of, and cleans up behind itself', async () => {
    probes.next = { tags: { title: 'Song', artist: 'Band', album: 'Record', date: '2019', track: '3' } };
    const item = await send('x.mp3');
    expect(item).toMatchObject({ status: 'done', kind: 'music', link: expect.stringContaining('/music?artistId=local-') });
    const track = db.prepare('SELECT t.*, a.name, a.sync_status, al.title AS album, al.release_year FROM music_tracks t JOIN music_artists a ON a.id = t.artist_id JOIN music_albums al ON al.id = t.album_id').get() as any;
    expect(track).toMatchObject({ title: 'Song', name: 'Band', album: 'Record', release_year: 2019, track_number: 3, upload_date: '20190101', duration: 100, download_status: 'completed', sync_status: 'paused' });
    expect(files('music')).toEqual([`Band/${track.id}.mp3`]);
  });

  it('puts a second song with the same artist and album, whatever their case', async () => {
    probes.next = { tags: { title: 'One', artist: 'Band', album: 'Record' } };
    await send('1.mp3');
    probes.next = { tags: { title: 'Two', artist: 'BAND', album: 'record' } };
    await send('2.mp3');
    expect([count('music_artists'), count('music_albums'), count('music_tracks')]).toEqual([1, 1, 2]);
  });

  it('does not add the same song twice by itself', async () => {
    probes.next = { tags: { title: 'One', artist: 'Band' } };
    await send('1.mp3');
    const again = await send('copy.mp3');
    expect(again).toMatchObject({ status: 'needs_info', doubt: 'duplicate' });
    await imports.answerImport(db, again.id, { file: true });
    await imports.whenImportsIdle();
    expect(count('music_tracks')).toBe(2);
  });

  it('asks when it does not know, then files what it is told', async () => {
    probes.next = { video: { codec: 'mpeg4', width: 640, height: 480 } };
    const item = await send('holidays.avi');
    expect(item).toMatchObject({ status: 'needs_info', kind: 'video', meta: { title: 'holidays', owner: '' } });
    await expect(imports.answerImport(db, item.id, { file: true })).rejects.toMatchObject({ statusCode: 400 });
    await expect(imports.answerImport(db, item.id, { date: '2009-13-01' })).rejects.toMatchObject({ statusCode: 400 });
    await imports.answerImport(db, item.id, { title: 'Holidays', owner: 'Family', date: '2009-07', file: true });
    await imports.whenImportsIdle();
    const video = db.prepare('SELECT * FROM videos').get() as any;
    expect(video).toMatchObject({ title: 'Holidays', upload_date: '20090701', added_by_hand: 1, is_short: 0, download_status: 'completed' });
    expect(files('videos')).toEqual([`Family/Holidays [${video.id}]/Holidays [${video.id}].mp4`]);
    expect(imports.getImport(db, item.id)).toMatchObject({ status: 'done', link: `/watch/${video.id}` });
  });

  it('keeps the YouTube id, so that the channel never downloads the video again', async () => {
    const info = { id: 'dQw4w9WgXcQ', title: 'Talk', channel: 'Chan', channel_id: `UC${'a'.repeat(22)}`, upload_date: '20200102', view_count: 5 };
    vi.mocked(identifyDeps.youtubeVideo).mockResolvedValue(info);
    probes.next = { video: { codec: 'h264', width: 2, height: 1 }, audio: { codec: 'aac' } };
    await send('Talk [dQw4w9WgXcQ].mp4');
    expect(db.prepare('SELECT id, channel_id, view_count FROM videos').get()).toEqual({ id: info.id, channel_id: info.channel_id, view_count: 5 });
    // The same one again: told, not filed.
    const again = await send('Talk [dQw4w9WgXcQ].mp4');
    expect(again).toMatchObject({ status: 'needs_info', doubt: 'duplicate' });
    expect(count('videos')).toBe(1);
  });

  it('says why a file failed, and tries again', async () => {
    probes.next = new Error('This is not a readable video or audio file.');
    const item = await send('a.mp3');
    expect(item).toMatchObject({ status: 'failed', error: expect.stringContaining('not a readable') });
    probes.next = { tags: { title: 'T', artist: 'A' } };
    imports.retryImport(db, item.id);
    await imports.whenImportsIdle();
    expect(imports.getImport(db, item.id).status).toBe('done');
  });

  it('goes on after a restart, and forgets abandoned uploads', async () => {
    const { id } = await imports.createImport(db, { fileName: 'a.mp3', size: 5 });
    const left = await imports.createImport(db, { fileName: 'b.mp3', size: 5 });
    const work = (db.prepare('SELECT work_dir FROM media_imports WHERE id = ?').get(id) as any).work_dir;
    fs.writeFileSync(path.join(work, 'source.mp3'), 'hello');
    db.prepare("UPDATE media_imports SET status = 'analysing' WHERE id = ?").run(id);
    db.prepare('UPDATE media_imports SET updated_at = 1 WHERE id = ?').run(left.id);
    probes.next = { tags: { title: 'T', artist: 'A' } };
    await imports.resumeImports(db);
    await imports.whenImportsIdle();
    expect(imports.listImports(db).map((i) => [i.id, i.status])).toEqual([[id, 'done']]);
  });
});

describe('a filed media', () => {
  it('moves with its files when its artist is corrected', async () => {
    probes.next = { tags: { title: 'Song', artist: 'Bnad', album: 'Record' } };
    const item = await send('x.mp3');
    await imports.answerImport(db, item.id, { owner: 'Band', title: 'The song' });
    const track = db.prepare('SELECT t.id, t.title, t.local_file_path, a.name FROM music_tracks t JOIN music_artists a ON a.id = t.artist_id').get() as any;
    expect(track).toMatchObject({ title: 'The song', name: 'Band', local_file_path: `/downloads-music/Band/${track.id}.mp3` });
    expect(files('music')).toEqual([`Band/${track.id}.mp3`]);
    // The misspelt artist and its album are gone.
    expect([count('music_artists'), count('music_albums')]).toEqual([1, 1]);
  });

  it('moves a video to another channel', async () => {
    probes.next = { video: { codec: 'h264', width: 2, height: 1 }, audio: { codec: 'aac' }, tags: { title: 'V', artist: 'One' } };
    const item = await send('v.mp4');
    await imports.answerImport(db, item.id, { owner: 'Two' });
    const { id, local_video_path } = db.prepare('SELECT id, local_video_path FROM videos').get() as any;
    expect(files('videos')).toEqual([`Two/V [${id}]/V [${id}].mp4`]);
    expect(decodeURIComponent(local_video_path)).toBe(`/downloads/Two/V [${id}]/V [${id}].mp4`);
  });

  it.each(['video', 'music', 'podcast'] as const)('leaves nothing behind when it is taken out (%s)', async (kind) => {
    probes.next = { tags: { title: 'T', artist: 'A', album: 'B', show: kind === 'podcast' ? 'A' : undefined }, ...(kind === 'video' ? { video: { codec: 'h264', width: 2, height: 1 }, audio: { codec: 'aac' } } : {}) };
    if (kind !== 'podcast') delete probes.next.tags.show;
    const item = await send(kind === 'video' ? 'v.mp4' : 'x.mp3', 'content', kind);
    expect(item.status).toBe('done');
    await imports.removeImport(db, item.id, true);
    expect(files({ video: 'videos', music: 'music', podcast: 'podcasts' }[kind])).toEqual([]);
    expect(['videos', 'channels', 'music_tracks', 'music_artists', 'music_albums', 'podcast_episodes', 'podcast_shows', 'media_imports'].map(count)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
  });

  it('stays in the library when only its line is removed', async () => {
    probes.next = { tags: { title: 'T', artist: 'A' } };
    const item = await send('x.mp3');
    await imports.removeImport(db, item.id, false);
    expect([count('music_tracks'), files('music').length]).toEqual([1, 1]);
  });
});

describe('who may add files', () => {
  const ROUTES = ['index.get', 'index.post', 'owners.get', '[id].patch', '[id].delete', '[id]/chunk.put', '[id]/cover.put', '[id]/cover.get', '[id]/choose.post', '[id]/search.post', '[id]/retry.post'];

  it.each(ROUTES)('%s: administrators only', async (name) => {
    const handler = await route(name);
    const status = async (cookie?: string) => {
      try { await handler(mockEvent(cookie, { path: '/api/admin/media-imports?kind=video&offset=0', params: { id: 'nope' }, body: {}, method: name.split('.')[1]!.toUpperCase() })); return 200; } catch (err: any) { return err.statusCode; }
    };
    expect(await status()).toBe(401);
    expect(await status(sessionCookie('s-user'))).toBe(403);
    expect([200, 400, 404]).toContain(await status(sessionCookie('s-admin')));
  });

  it('lets raw bytes through on the upload routes only, and never too many', async () => {
    const ask = async (url: string, method: string, headers: Record<string, string>) => {
      try { await guards(mockEvent(undefined, { path: url, method, headers })); return 200; } catch (err: any) { return err.statusCode; }
    };
    const raw = (length: number) => ({ 'content-type': 'application/octet-stream', 'content-length': String(length) });
    const chunk = '/api/admin/media-imports/abc/chunk?offset=0';
    expect(await ask(chunk, 'PUT', raw(8 * 1024 * 1024))).toBe(200);
    expect(await ask(chunk, 'PUT', raw(8 * 1024 * 1024 + 1))).toBe(413);
    expect(await ask(chunk, 'PUT', { 'content-type': 'application/octet-stream', 'transfer-encoding': 'chunked' })).toBe(411);
    expect(await ask(chunk, 'PUT', { 'content-type': 'text/plain', 'content-length': '5' })).toBe(415);
    expect(await ask('/api/admin/media-imports/abc', 'PATCH', raw(5))).toBe(415);
    expect(await ask('/api/playlists/personal', 'POST', raw(5))).toBe(415);
  });
});
