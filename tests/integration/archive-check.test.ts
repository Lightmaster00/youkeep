import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type Database from 'better-sqlite3';
import checkRoute from '../../server/api/admin/archive/check.post';
import listRoute from '../../server/api/admin/archive/index.get';
import redownloadRoute from '../../server/api/admin/archive/redownload.post';
import settingsRoute from '../../server/api/admin/archive/settings.post';
import { describeArchive, redownloadVideos, runArchiveCheck } from '../../server/utils/archiveCheck';
import { archiveFileDeps, checkArchiveFiles, runProbe } from '../../server/utils/archiveFiles';
import { archiveYoutubeDeps, askYoutube, checkYoutubeAvailability, isRefusal, readYoutubeError, recordAvailability, type Availability } from '../../server/utils/archiveYoutube';
import { getDataDir } from '../../server/utils/dataDir';
import { resetNotificationState } from '../../server/utils/notifications';
import { planChannelPrune } from '../../server/utils/retention';
import { buildVideoPaths } from '../../server/utils/videoPaths';
import { assertInTmp, createTestDb, insertChannel, insertSession, insertUser, insertVideo, mockEvent, sessionCookie } from '../helpers/testDb';

const HOUR = 3600_000;
let root: string;
let downloads: string;
let db: Database.Database;
let refused: Set<string>;
const realAsk = archiveYoutubeDeps.ask;
const vid = (n: number) => `video${String(n).padStart(6, '0')}`;

function add(id: string, content: string | null = 'content', channel = 'c', folder = 'Chan'): string {
  const p = buildVideoPaths({ baseDir: downloads, channelFolder: folder, title: 'T', id });
  insertVideo(db, { id, channelId: channel, title: `Title ${id}`, localVideoPath: p.videoUrlFor('mp4') } as any);
  db.prepare("UPDATE videos SET download_status = 'completed', local_video_path = ?, size_bytes = ? WHERE id = ?").run(p.videoUrlFor('mp4'), content?.length ?? 7, id);
  const file = path.join(p.dir, `${p.baseName}.mp4`);
  if (content !== null) {
    fs.mkdirSync(p.dir, { recursive: true });
    fs.writeFileSync(file, content);
  }
  return file;
}
const check = (id: string) => db.prepare('SELECT * FROM video_checks WHERE video_id = ?').get(id) as any;
const status = (id: string) => (db.prepare('SELECT download_status AS s FROM videos WHERE id = ?').get(id) as any).s;
const answer = (map: Record<string, Availability>, turnedAway = false) => {
  const asked: string[][] = [];
  archiveYoutubeDeps.ask = async (ids) => {
    asked.push(ids);
    return { answers: new Map(ids.filter((id) => map[id]).map((id) => [id, map[id]!])), refused: turnedAway };
  };
  return asked;
};

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'yk-archive-'));
  assertInTmp(root);
  downloads = path.join(root, 'dl');
  fs.mkdirSync(downloads);
  db = createTestDb();
  db.prepare("UPDATE settings SET value = ? WHERE key = 'default_downloads_dir'").run(downloads);
  (globalThis as any).getDb = () => db;
  insertChannel(db, { id: 'c', title: 'Chan' });
  insertUser(db, { id: 'a', role: 'admin' });
  insertSession(db, { id: 's', userId: 'a' });
  refused = new Set();
  archiveFileDeps.probe = async (args) => (refused.has(args.at(-1)!) ? 'refused' : args.includes('-read_intervals') ? '99\n' : '100\n');
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  archiveFileDeps.probe = runProbe;
  archiveYoutubeDeps.ask = realAsk;
  resetNotificationState();
  fs.rmSync(root, { recursive: true, force: true });
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('files', () => {
  it('finds the missing, empty and unreadable ones, and reports each once', async () => {
    add(vid(1));
    add(vid(2), null);
    add(vid(3), '');
    refused.add(add(vid(4)));
    const first = await checkArchiveFiles(db);
    expect(first).toMatchObject({ checked: 4, missing: 1, damaged: 2, unreachable: [] });
    expect(first.newProblems).toHaveLength(3);
    expect([1, 2, 3, 4].map((n) => check(vid(n)).file_state)).toEqual(['ok', 'missing', 'damaged', 'damaged']);
    expect((await checkArchiveFiles(db)).newProblems).toEqual([]);
    refused.clear();
    await checkArchiveFiles(db);
    expect(check(vid(4)).file_state).toBe('ok');
  });

  it('an unmounted share marks nothing: folder gone, or there but empty', async () => {
    for (let n = 1; n <= 3; n++) add(vid(n));
    await checkArchiveFiles(db);
    fs.renameSync(downloads, `${downloads}-away`);
    for (const prepare of [() => {}, () => fs.mkdirSync(downloads)]) {
      prepare();
      expect(await checkArchiveFiles(db)).toMatchObject({ checked: 0, missing: 0, unreachable: [downloads] });
      expect(check(vid(1)).file_state).toBe('ok');
    }
  });

  it('a channel saved elsewhere is judged on its own folder', async () => {
    const other = path.join(root, 'other');
    insertChannel(db, { id: 'd', title: 'Other' });
    db.prepare("UPDATE channels SET custom_save_path = ? WHERE id = 'd'").run(other);
    add(vid(1));
    add(vid(2), null);
    for (let n = 3; n <= 5; n++) add(vid(n), null, 'd', 'Other');
    const result = await checkArchiveFiles(db);
    expect(result.unreachable).toEqual([other]);
    expect(result.missing).toBe(1);
    expect((await redownloadVideos(db, [vid(3)])).queued).toEqual([]);

    // Mounted, with one file really lost.
    db.prepare('DELETE FROM video_checks').run();
    for (const n of [3, 4]) {
      const p = buildVideoPaths({ baseDir: other, channelFolder: 'Other', title: 'T', id: vid(n) });
      fs.mkdirSync(p.dir, { recursive: true });
      fs.writeFileSync(path.join(p.dir, `${p.baseName}.mp4`), 'content');
    }
    expect(await checkArchiveFiles(db)).toMatchObject({ missing: 2, unreachable: [] });
    expect(check(vid(5)).file_state).toBe('missing');
  });

  it('without an answer from ffprobe, nothing is said of the file', async () => {
    add(vid(1));
    archiveFileDeps.probe = async () => null;
    expect(await checkArchiveFiles(db)).toMatchObject({ checked: 0, damaged: 0 });
    expect(check(vid(1))).toBeUndefined();
  });

  it('a smaller file is read near its end: cut is damaged, re-encoded is fine and its new size kept', async () => {
    const cut = add(vid(1), 'x'.repeat(100));
    const smaller = add(vid(2), 'x'.repeat(100));
    for (const f of [cut, smaller]) fs.writeFileSync(f, 'x'.repeat(60));
    archiveFileDeps.probe = async (args) => (!args.includes('-read_intervals') ? '100\n' : args.at(-1) === cut ? '' : '99.5\n');
    await checkArchiveFiles(db);
    expect([check(vid(1)).file_state, check(vid(2)).file_state]).toEqual(['damaged', 'ok']);
    expect(db.prepare('SELECT size_bytes FROM videos ORDER BY id').pluck().all()).toEqual([100, 60]);
  });

  it('can be stopped', async () => {
    for (let n = 1; n <= 5; n++) add(vid(n));
    let probed = 0;
    archiveFileDeps.probe = async () => { probed++; return '100'; };
    expect((await checkArchiveFiles(db, { cancelled: () => probed >= 2 })).checked).toBe(2);
  });
});

describe('what YouTube says', () => {
  it.each([
    ["Private video. Sign in if you've been granted access to this video. Use --cookies for the current session", 'private'],
    ['Video unavailable. This video has been removed by the uploader', 'removed'],
    ["Video unavailable. This video is no longer available because the YouTube account associated with this video has been terminated.", 'account'],
    ['Video unavailable. This video is no longer available due to a copyright claim by X', 'removed'],
    ['Video unavailable', 'unavailable'],
    ['This video is not available', 'unavailable'],
    ['Video unavailable. The uploader has not made this video available in your country', null],
    ["Sign in to confirm your age. This video may be inappropriate for some users.", null],
    ["Join this channel to get access to members-only content like this video", null],
    ['Premieres in 3 hours', null],
    ['Requested format is not available. Use --list-formats', null],
    ['Unable to download webpage: timed out', null],
    ["Video unavailable. This content isn't available, try again later. The current session has been rate-limited by YouTube", null],
    ["Sign in to confirm you're not a bot", null],
  ])('%s -> %s', (message, expected) => {
    expect(readYoutubeError(message)).toBe(expected);
  });

  it('tells a refusal of the server apart', () => {
    for (const m of ["Sign in to confirm you’re not a bot", 'HTTP Error 429: Too Many Requests', 'has been rate-limited by YouTube', 'requiring a captcha challenge']) expect(isRefusal(m)).toBe(true);
    expect(isRefusal('Video unavailable')).toBe(false);
  });

  it('reads a real run of yt-dlp: ids on stdout, errors on stderr', async () => {
    const bin = path.join(getDataDir(), 'bin', 'yt-dlp');
    assertInTmp(bin);
    fs.mkdirSync(path.dirname(bin), { recursive: true });
    fs.writeFileSync(bin, `#!/bin/sh\necho ${vid(1)}\necho 'ERROR: [youtube] ${vid(2)}: Private video. Sign in' >&2\necho 'ERROR: [youtube] ${vid(3)}: Unable to download webpage' >&2\nexit 1\n`, { mode: 0o755 });
    try {
      const { answers, refused: away } = await askYoutube([vid(1), vid(2), vid(3)]);
      expect([...answers]).toEqual([[vid(1), 'ok'], [vid(2), 'private']]);
      expect(away).toBe(false);
    } finally {
      fs.rmSync(path.dirname(bin), { recursive: true, force: true });
    }
  });

  it('a video is gone only after a second check 12 hours later, and comes back if it does', () => {
    add(vid(1));
    const t = Date.now();
    expect(recordAvailability(db, vid(1), 'private', t)).toBe(false);
    expect(recordAvailability(db, vid(1), 'private', t + HOUR)).toBe(false);
    expect(check(vid(1)).gone_confirmed).toBe(0);
    expect(recordAvailability(db, vid(1), 'removed', t + 13 * HOUR)).toBe(true);
    expect(check(vid(1))).toMatchObject({ gone_confirmed: 1, gone_since: t, youtube_state: 'removed' });
    expect(recordAvailability(db, vid(1), 'removed', t + 26 * HOUR)).toBe(false); // said once
    recordAvailability(db, vid(1), 'ok', t + 39 * HOUR);
    expect(check(vid(1))).toMatchObject({ gone_confirmed: 0, gone_since: null });
  });

  it('asks first about those to confirm, then never checked, and not twice in a row', async () => {
    for (let n = 1; n <= 4; n++) add(vid(n));
    const old = Date.now() - 48 * HOUR;
    recordAvailability(db, vid(1), 'ok', old);
    recordAvailability(db, vid(2), 'private', old);
    const asked = answer({ [vid(2)]: 'private', [vid(3)]: 'ok', [vid(4)]: 'ok' });
    const result = await checkYoutubeAvailability(db, { limit: 3 });
    expect(asked[0]![0]).toBe(vid(2));
    expect(asked[0]!.slice(1).sort()).toEqual([vid(3), vid(4)]);
    expect(result).toEqual({ checked: 3, newlyGone: [`Title ${vid(2)}`], stopped: null });
    await checkYoutubeAvailability(db);
    expect(asked[1]).toEqual([vid(1)]);
  });

  it('stops when YouTube turns the server away, and throws away a run where all seems gone', async () => {
    for (let n = 1; n <= 45; n++) add(vid(n));
    const asked = answer({}, true);
    expect(await checkYoutubeAvailability(db)).toMatchObject({ checked: 0, stopped: 'refused' });
    expect(asked).toHaveLength(1);
    answer(Object.fromEntries(Array.from({ length: 45 }, (_, i) => [vid(i + 1), 'unavailable' as const])));
    expect(await checkYoutubeAvailability(db)).toMatchObject({ checked: 0, stopped: 'suspicious' });
    expect(db.prepare('SELECT COUNT(*) FROM video_checks').pluck().get()).toBe(0);
  });

  it('retention never removes a video that is gone', () => {
    db.prepare("UPDATE channels SET retention_keep_last = 1 WHERE id = 'c'").run();
    for (let n = 1; n <= 3; n++) {
      add(vid(n));
      db.prepare('UPDATE videos SET upload_date = ? WHERE id = ?').run(`2026010${n}`, vid(n));
    }
    expect(planChannelPrune(db, 'c').map((p) => p.id).sort()).toEqual([vid(1), vid(2)]);
    recordAvailability(db, vid(1), 'private', Date.now() - 13 * HOUR);
    recordAvailability(db, vid(1), 'private');
    expect(planChannelPrune(db, 'c').map((p) => p.id)).toEqual([vid(2)]);
  });
});

describe('downloading again', () => {
  it('queues a missing video without asking, keeping its history', async () => {
    add(vid(1));
    add(vid(2), null);
    db.prepare("INSERT INTO user_history (user_id, video_id, watched_at, position_seconds) VALUES ('a', ?, 1, 5)").run(vid(2));
    await checkArchiveFiles(db);
    const asked = answer({});
    expect(await redownloadVideos(db, [vid(1), vid(2), vid(2), 'nope'])).toEqual({ queued: [vid(2)], kept: [] });
    expect(asked).toEqual([]);
    expect(db.prepare('SELECT download_status, is_manually_queued FROM videos WHERE id = ?').get(vid(2))).toEqual({ download_status: 'pending', is_manually_queued: 1 });
    expect(db.prepare('SELECT COUNT(*) FROM user_history').pluck().get()).toBe(1);
    expect(status(vid(1))).toBe('completed');
  });

  it('removes a damaged file only when YouTube still has the video', async () => {
    const files = [1, 2, 3].map((n) => add(vid(n)));
    files.forEach((f) => refused.add(f));
    await checkArchiveFiles(db);
    answer({ [vid(1)]: 'ok', [vid(2)]: 'private' }); // no answer for 3
    const result = await redownloadVideos(db, [vid(1), vid(2), vid(3)]);
    expect(result.queued).toEqual([vid(1)]);
    expect(result.kept.map((k) => k.id)).toEqual([vid(2), vid(3)]);
    expect(files.map((f) => fs.existsSync(f))).toEqual([false, true, true]);
    expect([1, 2, 3].map((n) => status(vid(n)))).toEqual(['pending', 'completed', 'completed']);
  });

  it('does nothing for a file that came back or a folder out of reach', async () => {
    const file = add(vid(1), null);
    add(vid(2));
    await checkArchiveFiles(db);
    fs.renameSync(downloads, `${downloads}-away`);
    expect((await redownloadVideos(db, [vid(1)])).kept[0]!.reason).toMatch(/cannot be reached/);
    fs.renameSync(`${downloads}-away`, downloads);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'back');
    expect(await redownloadVideos(db, [vid(1)])).toMatchObject({ queued: [], kept: [{ reason: 'Its file is back.' }] });
    expect(describeArchive(db).files).toEqual([]);
  });
});

describe('running and routes', () => {
  const post = (route: any, body: unknown) => route(mockEvent(sessionCookie('s'), { method: 'POST', body })) as Promise<any>;

  it('a check leaves a report, and a failed one says why', async () => {
    add(vid(1));
    add(vid(2), null);
    await runArchiveCheck('files');
    const state = describeArchive(db);
    expect(state.lastFiles).toMatchObject({ checked: 2, missing: 1, cancelled: false });
    expect(state.files).toMatchObject([{ id: vid(2), channel: 'Chan', state: 'missing' }]);
    expect(state.running).toBeNull();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    archiveYoutubeDeps.ask = async () => { throw new Error('no yt-dlp'); };
    await runArchiveCheck('youtube');
    expect(describeArchive(db).lastYoutube).toMatchObject({ error: 'no yt-dlp' });
  });

  it('one check at a time, none of YouTube while downloads are paused', async () => {
    add(vid(1));
    let release = () => {};
    archiveFileDeps.probe = () => new Promise((resolve) => { release = () => resolve('100'); });
    expect((await post(checkRoute, { kind: 'files' })).running).toMatchObject({ kind: 'files' });
    await expect(post(checkRoute, { kind: 'youtube' })).rejects.toMatchObject({ statusCode: 409 });
    await vi.waitFor(() => { release(); expect(describeArchive(db).running).toBeNull(); });
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('downloader_paused', '1')").run();
    await expect(post(checkRoute, { kind: 'youtube' })).rejects.toMatchObject({ statusCode: 409 });
    await expect(post(checkRoute, { kind: 'x' })).rejects.toMatchObject({ statusCode: 400 });
  });

  it('settings are on by default; bad lists are refused; admins only', async () => {
    expect((await post(settingsRoute, { youtube: false })).settings).toEqual({ files: true, youtube: false });
    for (const ids of [undefined, [], 'x', [1], Array(11).fill('a')]) await expect(post(redownloadRoute, { ids })).rejects.toMatchObject({ statusCode: 400 });
    for (const route of [listRoute, checkRoute, settingsRoute, redownloadRoute]) {
      await expect((route as any)(mockEvent('', { method: 'POST', body: {} }))).rejects.toMatchObject({ statusCode: 401 });
    }
  });
});

// Skipped where FFmpeg is not installed.
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;
describe.skipIf(!hasFfmpeg)('with a real ffprobe', () => {
  it('tells a complete file, a re-encoded one and a cut one apart', async () => {
    archiveFileDeps.probe = runProbe;
    const make = (file: string, ...args: string[]) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const res = spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=d=90', ...args, file]);
      expect(String(res.stderr)).toBe('');
    };
    const complete = add(vid(1));
    const shorter = add(vid(2));
    const cut = add(vid(3));
    make(complete, '-c:a', 'aac', '-movflags', '+faststart');
    make(shorter, '-c:a', 'aac', '-b:a', '32k', '-movflags', '+faststart');
    fs.writeFileSync(cut, fs.readFileSync(complete).subarray(0, Math.floor(fs.statSync(complete).size * 0.6)));
    db.prepare('UPDATE videos SET size_bytes = ?').run(fs.statSync(complete).size);
    await checkArchiveFiles(db);
    expect([1, 2, 3].map((n) => check(vid(n)).file_state)).toEqual(['ok', 'ok', 'damaged']);
  });
});
