/**
 * Runs one subscription import item inside the background import queue (at
 * most MAX_CONCURRENT_IMPORTS at a time, like every other listing): a YouTube
 * channel through ingestUrl() with the CSV hints, a podcast feed through
 * ingestPodcastFeed(). Each task records its own outcome in the batch so the
 * tracking screen can show "34 / 120 imported, 2 failed" and their reasons.
 */

import { getDb } from './db';
import { ingestUrl } from './channelIngest';
import { normalizeDateAfter } from './dateAfter';
import { ingestPodcastFeed } from './podcastDownloader';
import { enqueueBackgroundImport } from './backgroundImports';
import { markImportItem, type ImportBatchItem, type ImportBatchOptions } from './importBatch';

/** Queues one item; false when an import with the same key is already running. */
export function enqueueSubscriptionImport(batchId: string, item: ImportBatchItem, options: ImportBatchOptions): boolean {
  return enqueueBackgroundImport(item.key, async () => {
    try {
      if (item.kind === 'channel') {
        const res = await ingestUrl(item.url, {
          download_videos: options.downloadVideos === undefined ? undefined : (options.downloadVideos ? 1 : 0),
          download_shorts: options.downloadShorts === undefined ? undefined : (options.downloadShorts ? 1 : 0),
          download_lives: options.downloadLives === undefined ? undefined : (options.downloadLives ? 1 : 0),
          date_after: options.dateAfter ? normalizeDateAfter(options.dateAfter) ?? null : undefined,
          sync_status: options.syncStatus || 'paused',
          visibility: options.visibility,
          // The CSV carries the channel id and name: no search needed.
          hints: item.channelId ? { channelId: item.channelId, name: item.name } : undefined,
        });
        if (!res.success) throw new Error(res.message);
        // The common quality option (a Y1 feature) applies to imported channels.
        const quality = options.quality;
        if (quality) {
          const channelId = res.channelId ?? item.channelId;
          if (channelId) getDb().prepare('UPDATE channels SET download_quality = ? WHERE id = ?').run(quality, channelId);
        }
      } else {
        const res = await ingestPodcastFeed(item.url, {
          sync_status: options.syncStatus || 'paused',
          visibility: options.visibility,
        });
        if (!res.success) throw new Error(res.message);
      }
      markImportItem(batchId, item.key, 'done');
    } catch (err: any) {
      const message = String(err?.message || err).slice(0, 300);
      markImportItem(batchId, item.key, 'failed', message);
    }
  });
}