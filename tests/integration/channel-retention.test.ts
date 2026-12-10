import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';

import optionsHandler from '../../server/api/admin/channels/[id]/options.put';
import previewHandler from '../../server/api/admin/channels/[id]/retention-preview.get';
import { ingestUrl, videoImportDeps } from '../../server/utils/downloader';
import { runRetentionPassForChannel } from '../../server/utils/retention';
import { backgroundImportsIdle } from '../../server/utils/backgroundImports';
import { createTestDb, insertChannel, insertVideo, mockEvent } from '../helpers/testDb';

let db: Database.Database;
let dir: string;
const originalDeps = { ...videoImportDeps };

// Eleven-character ids: the deletion path only removes flat files by pattern
// for ids that look like real media ids.
const IDS = ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc', 'ddddddddddd', 'eeeeeeeeeee'];

const ok = (data: any) => ({ stdout: JSON.stringify(data), stderr: '', status: 0 });
const videoRow = (id: string) => db.prepare('SELECT * FROM videos WHERE id = ?').get(id) as any;
const prunedRows = () => db.prepare('SELECT * FROM pruned_videos ORDER BY video_id').all() as any[];

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  db = createTestDb();
  for (const col of ['description TEXT', 'banner_url TEXT', 'download_videos INTEGER DEFAULT 1', 'download_shorts INTEGER DEFAULT 0',
    'download_lives INTEGER DEFAULT 0', 'date_after TEXT']) db.exec(`ALTER TABLE channels ADD COLUMN ${col}`);
  (globalThis as any).getDb = () => db;
  (globalThis as any).requireAdmin = async () => ({ id: 'admin', role: 'admin' });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yk-retention-'));
  db.prepare("INSERT INTO settings (key, value) VALUES ('default_downloads_dir', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(dir);
  videoImportDeps.startWorker = vi.fn();
  videoImportDeps.syncPlaylists = vi.fn(async () => {}) as any;
});

afterEach(async () => {
  await backgroundImportsIdle();
  Object.assign(videoImportDeps, originalDeps);
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A channel with five completed videos (legacy flat files) and a "keep 3" limit. */
function seedChannelWithFiles() {
  insertChannel(db, { id: 'c1', title: 'Chan', customSavePath: dir });
  db.prepare('UPDATE channels SET retention_keep_last = 3 WHERE id = ?').run('c1');
  fs.mkdirSync(path.join(dir, 'Chan'), { recursive: true });
  IDS.forEach((id, i) => {
    insertVideo(db, { id, channelId: 'c1', downloadStatus: 'completed', uploadDate: `202501${String(i + 1).padStart(2, '0')}`, createdAt: Date.now() - (IDS.length - i) * 1000 });
    db.prepare('UPDATE videos SET local_video_path = ? WHERE id = ?').run(`/downloads/Chan/${id}.mp4`, id);
    fs.writeFileSync(path.join(dir, 'Chan', `${id}.mp4`), `content-${id}`);
  });
}

describe('a retention pass', () => {
  it('removes the oldest videos beyond N — rows and files — and records them as pruned', () => {
    seedChannelWithFiles();

    const result = runRetentionPassForChannel('c1');

    expect(result.removed).toBe(2);
    // The two oldest are gone, row and file; the three newest stay.
    expect(videoRow(IDS[0]!)).toBeUndefined();
    expect(videoRow(IDS[1]!)).toBeUndefined();
    expect(fs.existsSync(path.join(dir, 'Chan', `${IDS[0]}.mp4`))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'Chan', `${IDS[1]}.mp4`))).toBe(false);
    expect(videoRow(IDS[2]!)).toBeTruthy();
    expect(fs.readdirSync(path.join(dir, 'Chan')).sort()).toEqual([`${IDS[2]}.mp4`, `${IDS[3]}.mp4`, `${IDS[4]}.mp4`]);
    // Each removed video is recorded so a sync never re-queues it.
    expect(prunedRows().map((r) => r.video_id)).toEqual([IDS[0]!, IDS[1]!]);
    expect(prunedRows().every((r) => r.channel_id === 'c1' && r.reason === 'keep_last')).toBe(true);
  });

  it('a second pass removes nothing more', () => {
    seedChannelWithFiles();
    runRetentionPassForChannel('c1');
    expect(runRetentionPassForChannel('c1').removed).toBe(0);
  });

  it('does nothing for a channel without limits', () => {
    insertChannel(db, { id: 'c2', title: 'NoLimits' });
    insertVideo(db, { id: IDS[0]!, channelId: 'c2', downloadStatus: 'completed' });
    expect(runRetentionPassForChannel('c2').removed).toBe(0);
    expect(videoRow(IDS[0]!)).toBeTruthy();
  });
});

describe('GET /api/admin/channels/:id/retention-preview', () => {
  it('lists what would go without removing anything', async () => {
    seedChannelWithFiles();

    const res = await previewHandler(mockEvent('', { method: 'GET', params: { id: 'c1' } })) as any;

    expect(res.items.map((i: any) => i.id).sort()).toEqual([IDS[0]!, IDS[1]!]);
    // Nothing was touched.
    expect(videoRow(IDS[0]!)).toBeTruthy();
    expect(fs.existsSync(path.join(dir, 'Chan', `${IDS[0]}.mp4`))).toBe(true);
    expect(prunedRows()).toEqual([]);
  });
});

describe('PUT /api/admin/channels/:id/options — retention limits', () => {
  it('stores the limits, clears them with null, and keeps what is not sent', async () => {
    insertChannel(db, { id: 'c1', title: 'Chan' });
    await optionsHandler(mockEvent('', { method: 'PUT', params: { id: 'c1' }, body: { retentionKeepLast: 5, retentionMaxAgeDays: 90, retentionShortsSeparate: false } }));
    let row = db.prepare('SELECT retention_keep_last, retention_max_age_days, retention_shorts_separate FROM channels WHERE id = ?').get('c1') as any;
    expect(row).toEqual({ retention_keep_last: 5, retention_max_age_days: 90, retention_shorts_separate: 0 });

    // Not sent: everything stays.
    await optionsHandler(mockEvent('', { method: 'PUT', params: { id: 'c1' }, body: { downloadVideos: true } }));
    row = db.prepare('SELECT retention_keep_last, retention_max_age_days, retention_shorts_separate FROM channels WHERE id = ?').get('c1') as any;
    expect(row).toEqual({ retention_keep_last: 5, retention_max_age_days: 90, retention_shorts_separate: 0 });

    // null clears one limit.
    await optionsHandler(mockEvent('', { method: 'PUT', params: { id: 'c1' }, body: { retentionKeepLast: null } }));
    row = db.prepare('SELECT retention_keep_last FROM channels WHERE id = ?').get('c1') as any;
    expect(row.retention_keep_last).toBeNull();
  });

  it.each([0, -1, 10_001, 'abc', 2.5])('refuses %j with a 400', async (bad) => {
    insertChannel(db, { id: 'c1', title: 'Chan' });
    await expect(optionsHandler(mockEvent('', { method: 'PUT', params: { id: 'c1' }, body: { retentionKeepLast: bad } }))).rejects.toMatchObject({ statusCode: 400 });
    await expect(optionsHandler(mockEvent('', { method: 'PUT', params: { id: 'c1' }, body: { retentionMaxAgeDays: bad } }))).rejects.toMatchObject({ statusCode: 400 });
  });

  it('accepts the documented bounds', async () => {
    insertChannel(db, { id: 'c1', title: 'Chan' });
    await optionsHandler(mockEvent('', { method: 'PUT', params: { id: 'c1' }, body: { retentionKeepLast: 10_000, retentionMaxAgeDays: 3_650 } }));
    const row = db.prepare('SELECT retention_keep_last, retention_max_age_days FROM channels WHERE id = ?').get('c1') as any;
    expect(row).toEqual({ retention_keep_last: 10_000, retention_max_age_days: 3_650 });
  });
});

describe('syncs and pruned videos', () => {
  it('a channel listing never re-queues a pruned video', async () => {
    insertChannel(db, { id: 'c1', title: 'Chan' });
    db.prepare('INSERT INTO pruned_videos (video_id, channel_id, pruned_at, reason) VALUES (?, ?, ?, ?)').run(IDS[0]!, 'c1', Date.now(), 'keep_last');
    videoImportDeps.runYtdl = vi.fn(async () => ok({
      _type: 'playlist', id: 'c1', channel_id: 'c1', channel: 'Chan', title: 'Chan - videos',
      entries: [{ _type: 'url', id: IDS[0]!, title: 'Pruned' }, { _type: 'url', id: IDS[1]!, title: 'New' }],
    })) as any;

    const res = await ingestUrl('https://www.youtube.com/channel/c1/videos');

    expect(res.count).toBe(1);
    expect(videoRow(IDS[0]!)).toBeUndefined(); // stays out of the archive
    expect(videoRow(IDS[1]!)?.download_status).toBe('pending');
  });

  it('a manual add re-queues a pruned video and removes its record', async () => {
    db.prepare('INSERT INTO pruned_videos (video_id, channel_id, pruned_at, reason) VALUES (?, ?, ?, ?)').run(IDS[2]!, 'c1', Date.now(), 'max_age');
    videoImportDeps.runYtdl = vi.fn(async () => ok({ id: IDS[2]!, title: 'Again', channel_id: 'c9', channel: 'Other' })) as any;

    const res = await ingestUrl(`https://www.youtube.com/watch?v=${IDS[2]}`);

    expect(res.success).toBe(true);
    expect(prunedRows()).toEqual([]); // the record is gone
    expect(videoRow(IDS[2]!)?.download_status).toBe('pending');
    expect(videoRow(IDS[2]!)?.is_manually_queued).toBe(1);
  });

  it('a manual playlist import re-queues its pruned entries', async () => {
    db.prepare('INSERT INTO pruned_videos (video_id, channel_id, pruned_at, reason) VALUES (?, ?, ?, ?)').run(IDS[3]!, 'c1', Date.now(), 'keep_last');
    videoImportDeps.runYtdl = vi.fn(async () => ok({
      _type: 'playlist', id: 'PL1', title: 'List', channel_id: 'UCx', channel: 'X',
      entries: [{ _type: 'url', id: IDS[3]!, title: 'Back' }],
    })) as any;

    await ingestUrl('https://www.youtube.com/playlist?list=PL1');

    expect(prunedRows()).toEqual([]);
    expect(videoRow(IDS[3]!)?.download_status).toBe('pending');
  });
});