import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type Database from 'better-sqlite3';
import route from '../../server/api/videos/subtitle-search.get';
import { getUserFromSession } from '../../server/utils/auth';
import { indexMissingSubtitles, indexVideoSubtitles } from '../../server/utils/subtitleIndex';
import { buildVideoPaths } from '../../server/utils/videoPaths';
import { assertInTmp, insertChannel, insertSession, insertUser, insertVideo, mockEvent, sessionCookie } from '../helpers/testDb';

const { openDatabase } = await vi.importActual<typeof import('../../server/utils/db')>('../../server/utils/db');

let root: string;
let downloads: string;
let db: Database.Database;
const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const matches = (word: string) => (db.prepare('SELECT COUNT(*) AS n FROM subtitles_fts WHERE subtitles_fts MATCH ?').get(word) as { n: number }).n;
const stamp = (s: number) => new Date(s * 1000).toISOString().slice(11, 23);
/** One line every 4 seconds. */
const vtt = (...lines: string[]) => `WEBVTT\n\n${lines.map((l, i) => `${stamp(i * 4)} --> ${stamp(i * 4 + 4)}\n${l}\n`).join('\n')}`;

function addVideo(id: string, subs: Record<string, string>, opts: { visibility?: string; status?: string } = {}) {
  const p = buildVideoPaths({ baseDir: downloads, channelFolder: 'Chan', title: `Title ${id}`, id });
  insertVideo(db, { id, channelId: 'c', title: `Title ${id}`, visibility: opts.visibility, status: opts.status, localVideoPath: p.videoUrlFor('mp4') } as any);
  if (opts.status) db.prepare('UPDATE videos SET download_status = ? WHERE id = ?').run(opts.status, id);
  fs.mkdirSync(p.dir, { recursive: true });
  fs.writeFileSync(path.join(p.dir, `${p.baseName}.mp4`), 'x');
  for (const [lang, text] of Object.entries(subs)) fs.writeFileSync(path.join(p.dir, `${p.baseName}.${lang}.vtt`), text);
  return p;
}
const search = (q: string, cookie?: string, extra = '') => route(mockEvent(cookie, { path: `/api/videos/subtitle-search?q=${encodeURIComponent(q)}${extra}` })) as Promise<any>;
const ids = async (q: string, cookie?: string) => (await search(q, cookie)).results.map((r: any) => r.video.id);
const index = (...list: string[]) => { for (const id of list) expect(indexVideoSubtitles(db, id)).toBe(true); };

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'yk-subs-'));
  assertInTmp(root);
  downloads = path.join(root, 'dl');
  fs.mkdirSync(downloads);
  db = openDatabase(path.join(root, 'youkeep.db'));
  db.prepare("INSERT INTO settings (key, value) VALUES ('default_downloads_dir', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(downloads);
  (globalThis as any).getDb = () => db;
  (globalThis as any).getUserFromSession = getUserFromSession;
  insertChannel(db, { id: 'c', title: 'Chan' });
  insertUser(db, { id: 'u', role: 'user' });
  insertSession(db, { id: 's', userId: 'u' });
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('finding what is said', () => {
  it('gives the moment and the words around it, without caring about accents or case', async () => {
    addVideo('v1', { fr: vtt('bonjour à tous', 'aujourd\'hui on répare', 'une vieille moto', 'merci') });
    index('v1');
    const { results, hasMore } = await search('REPARE une vieille');
    expect(hasMore).toBe(false);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ lang: 'fr', video: { id: 'v1', channel_title: 'Chan' } });
    expect(results[0].moments).toHaveLength(1);
    expect(results[0].moments[0].start).toBe(4);
    expect(results[0].moments[0].excerpt.filter((p: any) => p.match).map((p: any) => p.text)).toEqual(['répare', 'une', 'vieille']);
  });

  it('puts the exact phrase first, then the words said close together', async () => {
    addVideo('exact', { en: vtt('the red motorbike runs') });
    addVideo('loose', { en: vtt('a motorbike that is red') });
    addVideo('none', { en: vtt('a motorbike') });
    index('exact', 'loose', 'none');
    expect(await ids('red motorbike')).toEqual(['exact', 'loose']);
  });

  it('finds a phrase that falls between two passages, once', async () => {
    const filler = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');
    addVideo('v1', { en: vtt(filler(38), 'the secret recipe is butter', filler(30)) });
    index('v1');
    const { results } = await search('secret recipe is butter');
    expect(results[0].moments.map((m: any) => m.start)).toEqual([4]);
  });

  it('shows at most three moments, in order, and one language per video', async () => {
    const lines = Array.from({ length: 60 }, (_, i) => (i % 10 === 5 ? 'say banana now' : `some other words here number ${i}`));
    addVideo('v1', { en: vtt(...lines), es: vtt('banana') });
    index('v1');
    const { results } = await search('banana');
    expect(results).toHaveLength(1);
    expect(results[0].lang).toBe('en');
    expect(results[0].moments.map((m: any) => m.start)).toEqual([20, 60, 100]);
  });

  it('says when there is more', async () => {
    for (let i = 0; i < 4; i++) addVideo(`v${i}`, { en: vtt('hello world') });
    index('v0', 'v1', 'v2', 'v3');
    const few = await search('hello', undefined, '&limit=3');
    expect(few.results).toHaveLength(3);
    expect(few.hasMore).toBe(true);
    expect((await search('hello', undefined, '&limit=4')).hasMore).toBe(false);
    for (const bad of ['0', '31', 'x', '1.5']) await expect(search('hello', undefined, `&limit=${bad}`)).rejects.toMatchObject({ statusCode: 400 });
  });

  it('answers an empty or hostile search with nothing, never an error', async () => {
    addVideo('v1', { en: vtt('hello world') });
    index('v1');
    for (const q of ['', 'a', '"', '*', 'NEAR(', '" OR "1', 'text:', '-', '\u0000\u0000\u0000']) expect(await ids(q)).toEqual([]);
  });

  it('leaves out a video whose subtitles are gone', async () => {
    const p = addVideo('v1', { en: vtt('hello world') });
    index('v1');
    fs.rmSync(path.join(p.dir, `${p.baseName}.en.vtt`));
    expect(await ids('hello')).toEqual([]);
  });
});

describe('who sees it', () => {
  it('guests see public videos only, members also private ones, and nobody a hidden, unlisted or unfinished one', async () => {
    addVideo('pub', { en: vtt('hello world') });
    addVideo('priv', { en: vtt('hello world') }, { visibility: 'private' });
    addVideo('unlisted', { en: vtt('hello world') }, { visibility: 'unlisted' });
    addVideo('hid', { en: vtt('hello world') });
    addVideo('again', { en: vtt('hello world') });
    index('pub', 'priv', 'unlisted', 'hid', 'again');
    db.prepare("UPDATE videos SET download_status = 'pending' WHERE id = 'again'").run();
    db.prepare("INSERT INTO user_hidden_videos (user_id, video_id, hidden_at) VALUES ('u', 'hid', 1)").run();
    expect((await ids('hello')).sort()).toEqual(['hid', 'pub']);
    expect((await ids('hello', sessionCookie('s'))).sort()).toEqual(['priv', 'pub']);
    const { results } = await search('hello');
    expect(results[0].video).not.toHaveProperty('share_token');
  });
});

describe('the index', () => {
  it('reads an existing archive once, videos without subtitles included', async () => {
    addVideo('v1', { en: vtt('hello world'), fr: vtt('bonjour') });
    addVideo('v2', {});
    addVideo('v3', { en: vtt('hello') }, { status: 'pending' });
    expect(await indexMissingSubtitles(0)).toBe(2);
    expect(await indexMissingSubtitles(0)).toBe(0);
    expect(count('video_subtitle_scans')).toBe(2);
    expect(await ids('bonjour')).toEqual(['v1']);
  });

  it('records nothing while the files cannot be reached, and tries again', async () => {
    addVideo('v1', { en: vtt('hello world') });
    fs.renameSync(downloads, `${downloads}-unmounted`);
    expect(await indexMissingSubtitles(0)).toBe(0);
    expect(count('video_subtitle_scans')).toBe(0);
    fs.rmSync(downloads, { recursive: true, force: true });
    fs.renameSync(`${downloads}-unmounted`, downloads);
    expect(await indexMissingSubtitles(0)).toBe(1);
  });

  it('a new download replaces the old words', () => {
    const p = addVideo('v1', { en: vtt('first version') });
    index('v1');
    fs.writeFileSync(path.join(p.dir, `${p.baseName}.en.vtt`), vtt('second version'));
    index('v1');
    expect([matches('first'), matches('second'), count('subtitle_passages')]).toEqual([0, 1, 1]);
  });

  it('deleting a video or its whole channel leaves no word behind', () => {
    addVideo('v1', { en: vtt('hello') });
    addVideo('v2', { en: vtt('hello') });
    index('v1', 'v2');
    db.prepare("DELETE FROM videos WHERE id = 'v1'").run();
    expect([matches('hello'), count('subtitle_passages')]).toEqual([1, 1]);
    db.prepare("DELETE FROM channels WHERE id = 'c'").run();
    expect([matches('hello'), count('subtitle_passages'), count('video_subtitle_scans')]).toEqual([0, 0, 0]);
  });
});
