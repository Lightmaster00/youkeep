import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'events';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';

// yt-dlp and ffmpeg are never run: spawn hands back controllable fake processes.
const children: { args: string[]; child: any }[] = [];
vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  return {
    ...actual,
    // status 0 everywhere: ffmpeg counts as available.
    spawnSync: () => ({ status: 0, stdout: Buffer.from(''), stderr: Buffer.from('') }),
    spawn: (_cmd: string, args: string[]) => {
      const child: any = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = vi.fn();
      children.push({ args, child });
      if (args.includes('--get-comments')) setImmediate(() => child.emit('close', 1));
      return child;
    },
  };
});

import optionsHandler from '../../server/api/admin/channels/[id]/options.put';
import { downloadVideoFile } from '../../server/utils/videoDownload';
import { buildVideoPaths, locateDownloadedFiles } from '../../server/utils/videoPaths';
import { getDataDir } from '../../server/utils/dataDir';
import { assertInTmp, createTestDb, insertChannel, insertVideo, mockEvent } from '../helpers/testDb';

let db: Database.Database;
let dir: string;

beforeAll(() => {
  // getYtdlPath() finds a (fake) managed binary instead of downloading one.
  const bin = path.join(getDataDir(), 'bin');
  assertInTmp(bin);
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp'), 'fake');
});

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  db = createTestDb();
  // The shared test schema lacks the follow-option columns options.put reads.
  for (const col of ['download_videos INTEGER DEFAULT 1', 'download_shorts INTEGER DEFAULT 0',
    'download_lives INTEGER DEFAULT 0', 'date_after TEXT']) db.exec(`ALTER TABLE channels ADD COLUMN ${col}`);
  (globalThis as any).getDb = () => db;
  (globalThis as any).requireAdmin = async () => ({ id: 'admin', role: 'admin' });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yk-quality-'));
  db.prepare("INSERT INTO settings (key, value) VALUES ('default_downloads_dir', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(dir);
  children.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

const tick = () => new Promise((r) => setImmediate(r));

describe('PUT /api/admin/channels/:id/options — downloadQuality', () => {
  it('stores a known quality and clears with null', async () => {
    insertChannel(db, { id: 'c1', title: 'Chan' });
    await optionsHandler(mockEvent('', { method: 'PUT', params: { id: 'c1' }, body: { downloadQuality: '720' } }));
    expect((db.prepare('SELECT download_quality FROM channels WHERE id = ?').get('c1') as any).download_quality).toBe('720');
    await optionsHandler(mockEvent('', { method: 'PUT', params: { id: 'c1' }, body: { downloadQuality: null } }));
    expect((db.prepare('SELECT download_quality FROM channels WHERE id = ?').get('c1') as any).download_quality).toBeNull();
  });

  it('keeps the current quality when the field is not sent', async () => {
    insertChannel(db, { id: 'c1', title: 'Chan' });
    db.prepare("UPDATE channels SET download_quality = '480' WHERE id = 'c1'").run();
    await optionsHandler(mockEvent('', { method: 'PUT', params: { id: 'c1' }, body: { downloadVideos: true } }));
    expect((db.prepare('SELECT download_quality FROM channels WHERE id = ?').get('c1') as any).download_quality).toBe('480');
  });

  it.each(['4k', '1080p', '-720', '', 'BEST'])('refuses %j with a 400 (empty string clears instead)', async (bad) => {
    insertChannel(db, { id: 'c1', title: 'Chan' });
    if (bad === '') {
      await optionsHandler(mockEvent('', { method: 'PUT', params: { id: 'c1' }, body: { downloadQuality: '' } }));
      expect((db.prepare('SELECT download_quality FROM channels WHERE id = ?').get('c1') as any).download_quality).toBeNull();
      return;
    }
    await expect(optionsHandler(mockEvent('', { method: 'PUT', params: { id: 'c1' }, body: { downloadQuality: bad } }))).rejects.toMatchObject({ statusCode: 400 });
    expect((db.prepare('SELECT download_quality FROM channels WHERE id = ?').get('c1') as any).download_quality).toBeNull();
  });
});

describe('a channel capped at 720 hands height<=720 to yt-dlp', () => {
  it('passes the capped selector in the spawned arguments', async () => {
    insertChannel(db, { id: 'c1', title: 'Chan', customSavePath: dir });
    db.prepare("UPDATE channels SET download_quality = '720' WHERE id = 'c1'").run();
    insertVideo(db, { id: 'v1', channelId: 'c1', downloadStatus: 'downloading' });

    // The fake process never closes on its own; the promise stays pending and
    // is discarded — only the spawned arguments matter here.
    void downloadVideoFile('v1', 'c1').catch(() => {});
    for (let i = 0; i < 50 && !children.some((c) => c.args.includes('--no-playlist')); i++) await tick();

    const main = children.find((c) => c.args.includes('--no-playlist'));
    expect(main, 'yt-dlp was never spawned').toBeTruthy();
    const fIndex = main!.args.indexOf('-f');
    expect(fIndex).toBeGreaterThan(-1);
    expect(main!.args[fIndex + 1]).toContain('height<=720');
    expect(main!.args[fIndex + 1].endsWith('/best')).toBe(true); // uncapped last fallback
  });

  it('a channel without a choice follows the global default', async () => {
    insertChannel(db, { id: 'c2', title: 'Chan2', customSavePath: dir });
    db.prepare("INSERT INTO settings (key, value) VALUES ('default_download_quality', '360') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
    insertVideo(db, { id: 'v2', channelId: 'c2', downloadStatus: 'downloading' });

    void downloadVideoFile('v2', 'c2').catch(() => {});
    for (let i = 0; i < 50 && !children.some((c) => c.args.includes('--no-playlist')); i++) await tick();

    const main = children.find((c) => c.args.includes('--no-playlist'))!;
    const fIndex = main.args.indexOf('-f');
    expect(main.args[fIndex + 1]).toContain('height<=360');
  });
});

describe('an audio-only channel', () => {
  const start = async (id: string) => {
    const done = downloadVideoFile(id, 'c1');
    for (let i = 0; i < 50 && !children.some((c) => c.args.includes('--no-playlist')); i++) await tick();
    return { done, main: children.find((c) => c.args.includes('--no-playlist'))! };
  };

  it('finds and stores the .m4a yt-dlp leaves', async () => {
    insertChannel(db, { id: 'c1', title: 'Chan', customSavePath: dir });
    db.prepare("UPDATE channels SET download_quality = 'audio' WHERE id = 'c1'").run();
    insertVideo(db, { id: 'a1', channelId: 'c1', title: 'Talk', downloadStatus: 'downloading' });
    for (const col of ['size_bytes INTEGER', 'description TEXT', 'like_count INTEGER', 'was_live INTEGER DEFAULT 0', 'metadata_enriched_at INTEGER', 'categories TEXT', 'tags TEXT']) {
      try { db.exec(`ALTER TABLE videos ADD COLUMN ${col}`); } catch { /* already in the shared schema */ }
    }
    const { done, main } = await start('a1');
    expect(main.args).toContain('-x');
    const paths = buildVideoPaths({ baseDir: dir, channelFolder: 'Chan', title: 'Talk', id: 'a1' });
    fs.mkdirSync(paths.dir, { recursive: true });
    fs.writeFileSync(path.join(paths.dir, `${paths.baseName}.m4a`), 'audio');
    main.child.emit('close', 0);
    await done;
    expect(db.prepare('SELECT local_video_path, size_bytes FROM videos WHERE id = ?').get('a1')).toEqual({ local_video_path: paths.videoUrlFor('m4a'), size_bytes: 5 });
  });

  it('a short is capped on its width', async () => {
    insertChannel(db, { id: 'c1', title: 'Chan', customSavePath: dir });
    db.prepare("UPDATE channels SET download_quality = '720' WHERE id = 'c1'").run();
    insertVideo(db, { id: 's1', channelId: 'c1', downloadStatus: 'downloading' });
    db.prepare("UPDATE videos SET is_short = 1 WHERE id = 's1'").run();
    const { done, main } = await start('s1');
    void done.catch(() => {});
    expect(main.args[main.args.indexOf('-f') + 1]).toContain('width<=720');
  });
});

it('a video file wins over a leftover .m4a', () => {
  const paths = buildVideoPaths({ baseDir: dir, channelFolder: 'Chan', title: 'T', id: 'v9' });
  fs.mkdirSync(paths.dir, { recursive: true });
  for (const ext of ['m4a', 'mp4']) fs.writeFileSync(path.join(paths.dir, `${paths.baseName}.${ext}`), 'x');
  expect(locateDownloadedFiles(paths).videoUrl).toBe(paths.videoUrlFor('mp4'));
});
