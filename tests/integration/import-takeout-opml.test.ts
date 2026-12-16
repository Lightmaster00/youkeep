import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { fileURLToPath } from 'node:url';

// The two ingest paths are simulated: the batch queue runs them and records
// their outcome, which is what the tracking screen shows.
const ingestCalls: { url: string; options: any }[] = [];
let feedResults: Record<string, { success: boolean; message: string }> = {};
vi.mock('../../server/utils/channelIngest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../server/utils/channelIngest')>();
  return {
    ...actual,
    ingestUrl: vi.fn(async (url: string, options: any = {}) => {
      ingestCalls.push({ url, options });
      // The simulated follow creates the channel row, like the real one does.
      const channelId = options.hints?.channelId ?? 'UCsimulated';
      getDb().prepare('INSERT OR IGNORE INTO channels (id, title, created_at) VALUES (?, ?, ?)').run(channelId, options.hints?.name ?? 'Sim', Date.now());
      return { success: true, message: 'ok', count: 0, channelId };
    }),
  };
});
vi.mock('../../server/utils/podcastDownloader', () => ({
  ingestPodcastFeed: vi.fn(async (url: string) => {
    const result = feedResults[url] ?? { success: true, message: 'ok' };
    return { ...result, count: 0 };
  }),
}));

import previewHandler from '../../server/api/admin/import/preview.post';
import commitHandler from '../../server/api/admin/import/commit.post';
import statusHandler from '../../server/api/admin/import/status/[id].get';
import retryHandler from '../../server/api/admin/import/retry.post';
import { createTestDb, insertChannel, insertPodcastShow, mockEvent } from '../helpers/testDb';
import { backgroundImportsIdle } from '../../server/utils/backgroundImports';
import { getDb } from '../../server/utils/db';

let db: Database.Database;
const fixture = (name: string) => fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../fixtures', name), 'utf8');

beforeEach(() => {
  db = createTestDb();
  for (const col of ['description TEXT', 'banner_url TEXT', 'download_videos INTEGER DEFAULT 1', 'download_shorts INTEGER DEFAULT 0',
    'download_lives INTEGER DEFAULT 0', 'date_after TEXT']) db.exec(`ALTER TABLE channels ADD COLUMN ${col}`);
  (globalThis as any).getDb = () => db;
  (globalThis as any).requireAdmin = async () => ({ id: 'admin', role: 'admin' });
  ingestCalls.length = 0;
  feedResults = {};
});

afterEach(async () => {
  await backgroundImportsIdle();
  vi.restoreAllMocks();
});

const channelCount = () => (db.prepare('SELECT COUNT(*) AS n FROM channels').get() as any).n;

describe('POST /api/admin/import/preview', () => {
  it('lists a real Takeout subscriptions.csv without creating anything', async () => {
    insertChannel(db, { id: 'UCGpHq5QaV7tC8lZ0QEjYP2A', title: 'Already there' });

    const res = await previewHandler(mockEvent('', { method: 'POST', body: { source: 'takeout', content: fixture('takeout-subscriptions.csv') } })) as any;

    expect(res.items).toHaveLength(5); // six rows, one without an address
    expect(res.problems).toHaveLength(1);
    const linus = res.items.find((i: any) => i.channelId === 'UCGpHq5QaV7tC8lZ0QEjYP2A');
    expect(linus.alreadyFollowed).toBe(true); // shown as followed, never touched
    expect(res.items.filter((i: any) => i.alreadyFollowed)).toHaveLength(1);
    expect(res.items.find((i: any) => i.name === 'Linus Media Group, Inc.')).toBeTruthy();
    // Nothing was created at this step.
    expect(channelCount()).toBe(1);
  });

  it('reads AntennaPod and Pocket Casts OPML exports', async () => {
    insertPodcastShow(db, { id: 'show1', feedUrl: 'https://syntax.fm/rss' });

    const antenna = await previewHandler(mockEvent('', { method: 'POST', body: { content: fixture('antennapod.opml') } })) as any;
    expect(antenna.items.map((i: any) => i.name)).toEqual(['Syntax', 'The Changelog', 'Hacker News Podcast & Co']);
    expect(antenna.items.find((i: any) => i.url === 'https://syntax.fm/rss').alreadyFollowed).toBe(true);

    const pocket = await previewHandler(mockEvent('', { method: 'POST', body: { content: fixture('pocketcasts.opml') } })) as any;
    expect(pocket.items).toHaveLength(2);
  });

  it('refuses a file over the 1 MiB limit with a clear message, not a 500', async () => {
    const big = 'Channel Id,Channel Url,Channel Title\n' + 'UCa,https://www.youtube.com/channel/UCa,A\n'.repeat(60_000);
    expect(big.length).toBeGreaterThan(1_048_576);
    await expect(previewHandler(mockEvent('', { method: 'POST', body: { content: big } }))).rejects.toMatchObject({ statusCode: 413 });
  });

  it('refuses an OPML that declares a DTD', async () => {
    const text = '<?xml version="1.0"?><!DOCTYPE opml [<!ENTITY x "y">]><opml><body/></opml>';
    await expect(previewHandler(mockEvent('', { method: 'POST', body: { content: text } }))).rejects.toMatchObject({ statusCode: 400 });
  });
});

describe('POST /api/admin/import/commit and the tracking screen', () => {
  it('queues the selection with the CSV hints, applies the common options, and tracks progress', async () => {
    // One of the six rows is already followed: it must be skipped, never modified.
    insertChannel(db, { id: 'UCGpHq5QaV7tC8lZ0QEjYP2A', title: 'Already there' });
    const preview = await previewHandler(mockEvent('', { method: 'POST', body: { content: fixture('takeout-subscriptions.csv') } })) as any;
    // Everything is sent, followed ones included: the commit skips them itself.
    const commit = await commitHandler(mockEvent('', {
      method: 'POST',
      body: {
        items: preview.items,
        options: { downloadVideos: true, downloadShorts: false, dateAfter: '2024-01-31', visibility: 'private', syncStatus: 'downloading', quality: '720' },
      },
    })) as any;

    expect(commit.queued).toBe(4); // the followed one is skipped, never modified
    expect(commit.skipped).toBe(1);

    await backgroundImportsIdle();

    // Every channel went through ingestUrl with its hints and the options.
    expect(ingestCalls).toHaveLength(4);
    const fireship = ingestCalls.find((c) => c.options.hints?.channelId === 'UCCfItLNt1qY0BffDFB4L1ww');
    expect(fireship!.options.hints.name).toBe('Fireship');
    expect(fireship!.options.sync_status).toBe('downloading');
    expect(fireship!.options.download_shorts).toBe(0);
    // The quality option reached the channel rows (a Y1 column).
    const quality = db.prepare("SELECT download_quality FROM channels WHERE id = 'UCCfItLNt1qY0BffDFB4L1ww'").get() as any;
    expect(quality.download_quality).toBe('720');

    // The tracking screen: 4 / 4 imported (the followed one was skipped).
    const status = await statusHandler(mockEvent('', { method: 'GET', params: { id: commit.batchId } })) as any;
    expect(status.items.filter((i: any) => i.status === 'done')).toHaveLength(4);
  });

  it('channels are created in sync pause by default', async () => {
    const commit = await commitHandler(mockEvent('', {
      method: 'POST',
      body: { items: [{ kind: 'channel', name: 'A', url: 'https://www.youtube.com/channel/UCdefaultpause', channelId: 'UCdefaultpause' }] },
    })) as any;
    await backgroundImportsIdle();
    expect(ingestCalls[0]!.options.sync_status).toBe('paused');
    expect(commit.queued).toBe(1);
  });

  it('reports failures with their reason and retries them', async () => {
    feedResults = { 'https://feeds.example.com/broken': { success: false, message: 'The feed did not answer within 30 s.' } };
    const commit = await commitHandler(mockEvent('', {
      method: 'POST',
      body: {
        items: [
          { kind: 'feed', name: 'Broken', url: 'https://feeds.example.com/broken' },
          { kind: 'feed', name: 'Fine', url: 'https://feeds.example.com/fine' },
        ],
      },
    })) as any;
    await backgroundImportsIdle();

    let status = await statusHandler(mockEvent('', { method: 'GET', params: { id: commit.batchId } })) as any;
    expect(status.items.filter((i: any) => i.status === 'done')).toHaveLength(1);
    const failed = status.items.find((i: any) => i.status === 'failed');
    expect(failed.name).toBe('Broken');
    expect(failed.error).toMatch(/did not answer/);

    // The same feed now answers: the retry succeeds.
    delete feedResults['https://feeds.example.com/broken'];
    const retry = await retryHandler(mockEvent('', { method: 'POST', body: { batchId: commit.batchId } })) as any;
    expect(retry.retried).toBe(1);
    await backgroundImportsIdle();

    status = await statusHandler(mockEvent('', { method: 'GET', params: { id: commit.batchId } })) as any;
    expect(status.items.every((i: any) => i.status === 'done')).toBe(true);
  });

  it('re-importing the same file creates no duplicate', async () => {
    const first = await previewHandler(mockEvent('', { method: 'POST', body: { content: fixture('takeout-subscriptions.csv') } })) as any;
    await commitHandler(mockEvent('', { method: 'POST', body: { items: first.items.filter((i: any) => !i.alreadyFollowed) } }));
    await backgroundImportsIdle();
    const afterFirst = channelCount();

    // The same file again: everything is already followed.
    const second = await previewHandler(mockEvent('', { method: 'POST', body: { content: fixture('takeout-subscriptions.csv') } })) as any;
    expect(second.items.filter((i: any) => i.alreadyFollowed)).toHaveLength(5);
    const commit2 = await commitHandler(mockEvent('', { method: 'POST', body: { items: second.items } })) as any;
    expect(commit2.queued).toBe(0);
    expect(commit2.skipped).toBe(5);
    await backgroundImportsIdle();
    expect(channelCount()).toBe(afterFirst); // nothing added, nothing modified twice
  });

  it('refuses items that are not channels or feeds, or without an http(s) address', async () => {
    await expect(commitHandler(mockEvent('', { method: 'POST', body: { items: [{ kind: 'video', url: 'https://a.b/c' }] } }))).rejects.toMatchObject({ statusCode: 400 });
    await expect(commitHandler(mockEvent('', { method: 'POST', body: { items: [{ kind: 'feed', name: 'x', url: 'ftp://a.b/c' }] } }))).rejects.toMatchObject({ statusCode: 400 });
    await expect(commitHandler(mockEvent('', { method: 'POST', body: { items: [] } }))).rejects.toMatchObject({ statusCode: 400 });
  });

  it('refuses an unknown quality with a 400', async () => {
    await expect(commitHandler(mockEvent('', {
      method: 'POST',
      body: { items: [{ kind: 'feed', name: 'x', url: 'https://a.b/c' }], options: { quality: '4k' } },
    }))).rejects.toMatchObject({ statusCode: 400 });
  });
});