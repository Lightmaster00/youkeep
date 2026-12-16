import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { planChannelPrune } from '../../server/utils/retention';
import { readRetentionSettings } from '../../server/utils/retentionLimits';
import { createTestDb, insertChannel, insertVideo, insertUser, insertPersonalPlaylist, insertUserHistory } from '../helpers/testDb';

let db: Database.Database;
const NOW = Date.parse('2026-12-10T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

/** A channel with retention limits and `n` completed videos, oldest first. */
function seed(ids: string[], opts: { keepLast?: number | null; maxAgeDays?: number | null; shortsSeparate?: boolean } = {}) {
  insertChannel(db, { id: 'c1', title: 'Chan' });
  db.prepare('UPDATE channels SET retention_keep_last = ?, retention_max_age_days = ?, retention_shorts_separate = ? WHERE id = ?')
    .run(opts.keepLast ?? null, opts.maxAgeDays ?? null, opts.shortsSeparate === undefined ? 1 : (opts.shortsSeparate ? 1 : 0), 'c1');
  ids.forEach((id, i) => {
    insertVideo(db, { id, channelId: 'c1', downloadStatus: 'completed', uploadDate: `202501${String(i + 1).padStart(2, '0')}`, createdAt: NOW - (ids.length - i) * DAY });
  });
}
const planned = (channelId = 'c1') => planChannelPrune(db, channelId, NOW).map((item) => item.id);

beforeEach(() => {
  db = createTestDb();
  insertUser(db, { id: 'u1', role: 'user' });
});

describe('readRetentionSettings', () => {
  it('is null when the channel has no limit, and shorts count apart by default', () => {
    seed(['aaaaaaaaaaa']);
    expect(readRetentionSettings(db, 'c1')).toBeNull();
    db.prepare('UPDATE channels SET retention_keep_last = 3 WHERE id = ?').run('c1');
    expect(readRetentionSettings(db, 'c1')).toEqual({ keepLast: 3, maxAgeDays: null, shortsSeparate: true });
  });
});

describe('planChannelPrune — keep the N last', () => {
  it('plans the oldest videos beyond N, files untouched by the plan itself', () => {
    seed(['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc', 'ddddddddddd', 'eeeeeeeeeee'], { keepLast: 3 });
    // The three newest stay; the two oldest go.
    expect(planned().sort()).toEqual(['aaaaaaaaaaa', 'bbbbbbbbbbb']);
    expect(planChannelPrune(db, 'c1', NOW).every((item) => item.reason === 'keep_last')).toBe(true);
  });

  it('orders by upload date first, then added date; only completed videos count', () => {
    seed(['aaaaaaaaaaa', 'bbbbbbbbbbb'], { keepLast: 1 });
    // A pending video is not part of the archive yet: never pruned, never counted.
    insertVideo(db, { id: 'ccccccccccc', channelId: 'c1', downloadStatus: 'pending' });
    expect(planned()).toEqual(['aaaaaaaaaaa']);
  });

  it('counts shorts in their own bucket when they count apart', () => {
    seed(['aaaaaaaaaaa', 'bbbbbbbbbbb'], { keepLast: 2 });
    db.prepare("UPDATE videos SET is_short = 1 WHERE id IN ('aaaaaaaaaaa', 'bbbbbbbbbbb')").run();
    // One regular video, newer than both shorts.
    insertVideo(db, { id: 'ccccccccccc', channelId: 'c1', downloadStatus: 'completed', uploadDate: '20250201', createdAt: NOW });
    // The two shorts keep their own two slots; the video keeps its own.
    expect(planned()).toEqual([]);

    db.prepare('UPDATE channels SET retention_shorts_separate = 0 WHERE id = ?').run('c1');
    // Together, the three share two slots: the oldest goes.
    expect(planned()).toEqual(['aaaaaaaaaaa']);
  });
});

describe('planChannelPrune — protected videos', () => {
  it('never prunes a video in a personal playlist, and does not count it', () => {
    seed(['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc', 'ddddddddddd'], { keepLast: 2 });
    insertPersonalPlaylist(db, { id: 'pl1', userId: 'u1', videoIds: ['aaaaaaaaaaa'] });
    // The playlist video is out of the ranking entirely: even as the oldest,
    // it survives; among the rest only the one beyond N goes.
    expect(planned()).toEqual(['bbbbbbbbbbb']);
  });

  it('never prunes a video queued by hand', () => {
    seed(['aaaaaaaaaaa', 'bbbbbbbbbbb'], { keepLast: 1 });
    db.prepare('UPDATE videos SET is_manually_queued = 1 WHERE id = ?').run('aaaaaaaaaaa');
    expect(planned()).toEqual([]);
  });

  it('never prunes a video being watched (started in the last 24 h, not finished)', () => {
    seed(['aaaaaaaaaaa', 'bbbbbbbbbbb'], { keepLast: 1 });
    // Started an hour ago at 30 s of a 10 min video: in progress.
    insertUserHistory(db, { userId: 'u1', videoId: 'aaaaaaaaaaa', watchedAt: NOW - 60 * 60 * 1000, positionSeconds: 30, durationSeconds: 600 });
    expect(planned()).toEqual([]);

    // Watched to the end: no protection.
    db.prepare('DELETE FROM user_history').run();
    insertUserHistory(db, { userId: 'u1', videoId: 'aaaaaaaaaaa', watchedAt: NOW - 60 * 60 * 1000, positionSeconds: 590, durationSeconds: 600 });
    expect(planned()).toEqual(['aaaaaaaaaaa']);

    // Started but more than 24 h ago and not finished: no protection either.
    db.prepare('DELETE FROM user_history').run();
    insertUserHistory(db, { userId: 'u1', videoId: 'aaaaaaaaaaa', watchedAt: NOW - 25 * 60 * 60 * 1000, positionSeconds: 30, durationSeconds: 600 });
    expect(planned()).toEqual(['aaaaaaaaaaa']);
  });
});

describe('planChannelPrune — keep less than X days', () => {
  it('plans everything uploaded before the cutoff, and spares videos without a date', () => {
    seed([], { maxAgeDays: 30 });
    const old = new Date(NOW - 45 * DAY).toISOString().slice(0, 10).replace(/-/g, '');
    const recent = new Date(NOW - 10 * DAY).toISOString().slice(0, 10).replace(/-/g, '');
    insertVideo(db, { id: 'aaaaaaaaaaa', channelId: 'c1', downloadStatus: 'completed', uploadDate: old });
    insertVideo(db, { id: 'bbbbbbbbbbb', channelId: 'c1', downloadStatus: 'completed', uploadDate: recent });
    insertVideo(db, { id: 'ccccccccccc', channelId: 'c1', downloadStatus: 'completed', uploadDate: null });
    const plan = planChannelPrune(db, 'c1', NOW);
    expect(plan.map((item) => item.id)).toEqual(['aaaaaaaaaaa']);
    expect(plan[0]!.reason).toBe('max_age');
  });

  it('a video goes as soon as it exceeds either limit', () => {
    seed([], { keepLast: 2, maxAgeDays: 30 });
    const old = new Date(NOW - 45 * DAY).toISOString().slice(0, 10).replace(/-/g, '');
    // Newest first by upload date; the two oldest exceed one limit each.
    insertVideo(db, { id: 'aaaaaaaaaaa', channelId: 'c1', downloadStatus: 'completed', uploadDate: old });
    insertVideo(db, { id: 'bbbbbbbbbbb', channelId: 'c1', downloadStatus: 'completed', uploadDate: new Date(NOW - 40 * DAY).toISOString().slice(0, 10).replace(/-/g, '') });
    insertVideo(db, { id: 'ccccccccccc', channelId: 'c1', downloadStatus: 'completed', uploadDate: new Date(NOW - 5 * DAY).toISOString().slice(0, 10).replace(/-/g, '') });
    const plan = planChannelPrune(db, 'c1', NOW);
    expect(plan.map((item) => item.id).sort()).toEqual(['aaaaaaaaaaa', 'bbbbbbbbbbb']);
  });
});