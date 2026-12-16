import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import optionsHandler from '../../server/api/admin/channels/[id]/options.put';
import { ingestUrl, videoImportDeps } from '../../server/utils/channelIngest';
import { planChannelPrune } from '../../server/utils/retention';
import { backgroundImportsIdle } from '../../server/utils/backgroundImports';
import { createTestDb, insertChannel, insertVideo, mockEvent } from '../helpers/testDb';

let db: Database.Database;
const originalDeps = { ...videoImportDeps };
let tabs: Record<string, any[]>;
let listed: string[];

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  db = createTestDb();
  for (const col of ['description TEXT', 'banner_url TEXT', 'download_videos INTEGER DEFAULT 1', 'download_shorts INTEGER DEFAULT 0',
    'download_lives INTEGER DEFAULT 0', 'date_after TEXT']) db.exec(`ALTER TABLE channels ADD COLUMN ${col}`);
  (globalThis as any).getDb = () => db;
  (globalThis as any).requireAdmin = async () => ({ id: 'admin', role: 'admin' });
  tabs = { videos: [{ id: 'vid1', title: 'Concert - Live' }], shorts: [], streams: [{ id: 'live1', title: 'Stream 1', live_status: 'was_live' }] };
  listed = [];
  videoImportDeps.runYtdl = (async (args: string[]) => {
    const url = args.at(-1)!;
    const tab = /\/(videos|shorts|streams)$/.exec(url)?.[1];
    if (tab) listed.push(tab);
    const entries = tab ? tabs[tab] : [];
    // yt-dlp's answer for a tab the channel does not have.
    if (!entries) return { stdout: '', stderr: 'ERROR: This channel does not have a streams tab', status: 1 };
    const title = `Chan - ${{ videos: 'Videos', shorts: 'Shorts', streams: 'Live' }[tab ?? 'videos']}`;
    return {
      stdout: JSON.stringify({ _type: 'playlist', id: 'UC1', channel_id: 'UC1', channel: 'Chan', title, webpage_url: url, entries: entries.map((e) => ({ _type: 'url', ...e })) }),
      stderr: '', status: 0,
    };
  }) as any;
  videoImportDeps.startWorker = vi.fn();
  videoImportDeps.syncPlaylists = vi.fn(async () => {}) as any;
});
afterEach(async () => {
  await backgroundImportsIdle();
  Object.assign(videoImportDeps, originalDeps);
  vi.restoreAllMocks();
});

const URL = 'https://www.youtube.com/channel/UC1';
const rows = () => db.prepare('SELECT id, is_short, was_live FROM videos ORDER BY id').all();
const follow = (download_lives: number) => insertChannelWith({ download_lives });
function insertChannelWith(prefs: Record<string, number>) {
  insertChannel(db, { id: 'UC1', title: 'Chan' });
  for (const [k, v] of Object.entries(prefs)) db.prepare(`UPDATE channels SET ${k} = ? WHERE id = 'UC1'`).run(v);
}

describe('the live recordings option', () => {
  it('off: the Live tab is not even listed', async () => {
    follow(0);
    await ingestUrl(URL);
    expect(listed).not.toContain('streams');
    expect(rows()).toEqual([{ id: 'vid1', is_short: 0, was_live: 0 }]);
  });

  it('on: a sync queues the recordings, marked as such', async () => {
    follow(1);
    const res = await ingestUrl(URL);
    expect(res.message).toContain('Live recordings');
    expect(res.count).toBe(2);
    expect(rows()).toEqual([{ id: 'live1', is_short: 0, was_live: 1 }, { id: 'vid1', is_short: 0, was_live: 0 }]);
  });

  it('a new follow lists them in the background', async () => {
    await ingestUrl(URL, { background: true, download_lives: 1, download_videos: 0, hints: { channelId: 'UC1', name: 'Chan' } });
    await backgroundImportsIdle();
    expect(listed).toEqual(['streams']);
    expect(rows()).toEqual([{ id: 'live1', is_short: 0, was_live: 1 }]);
  });

  it('a pasted /streams address of a new channel follows the options sent with it', async () => {
    await ingestUrl(`${URL}/streams`, { download_lives: 1 });
    expect(rows()).toEqual([{ id: 'live1', is_short: 0, was_live: 1 }]);
  });

  it('a channel that never streamed still syncs', async () => {
    delete (tabs as any).streams;
    insertChannelWith({ download_lives: 1 });
    expect(await ingestUrl(URL)).toMatchObject({ success: true, count: 1 });
  });

  it('a stream on air or announced waits until it is over', async () => {
    follow(1);
    tabs.streams = [{ id: 'up', title: 'Soon', live_status: 'is_upcoming' }, { id: 'on', title: 'Now', live_status: 'is_live' }, { id: 'done', title: 'Over', live_status: 'was_live' }];
    await ingestUrl(URL);
    expect((rows() as any[]).map((r) => r.id)).toEqual(['done', 'vid1']);
    tabs.streams[1].live_status = 'was_live';
    await ingestUrl(URL);
    expect((rows() as any[]).map((r) => r.id)).toEqual(['done', 'on', 'vid1']);
  });
});

describe('turning options off', () => {
  beforeEach(() => {
    insertChannel(db, { id: 'UC1', title: 'Chan' });
    for (const id of ['live1', 'vid1']) insertVideo(db, { id, channelId: 'UC1', downloadStatus: 'pending' });
    db.prepare("UPDATE videos SET was_live = 1 WHERE id = 'live1'").run();
  });
  const put = (body: unknown) => optionsHandler(mockEvent('', { method: 'PUT', params: { id: 'UC1' }, body }));

  it('live recordings off: only they leave the queue', async () => {
    await put({ downloadLives: false });
    expect((rows() as any[]).map((r) => r.id)).toEqual(['vid1']);
  });
  it('videos off: the recordings stay', async () => {
    await put({ downloadVideos: false });
    expect((rows() as any[]).map((r) => r.id)).toEqual(['live1']);
  });
});

it('"keep the last N" counts recordings apart from videos', () => {
  insertChannel(db, { id: 'UC1', title: 'Chan' });
  db.prepare("UPDATE channels SET retention_keep_last = 1 WHERE id = 'UC1'").run();
  for (const [id, date, live] of [['l2', '20260105', 1], ['l1', '20260104', 1], ['v2', '20260103', 0], ['v1', '20260102', 0]] as const) {
    insertVideo(db, { id, channelId: 'UC1', downloadStatus: 'completed', uploadDate: date });
    db.prepare('UPDATE videos SET was_live = ? WHERE id = ?').run(live, id);
  }
  expect(planChannelPrune(db, 'UC1').map((i) => i.id).sort()).toEqual(['l1', 'v1']);
});
