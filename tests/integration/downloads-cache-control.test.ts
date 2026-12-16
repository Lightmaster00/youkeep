import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import handler from '../../server/routes/downloads/[...path]';
import { createTestDb, insertChannel, insertVideo, mockEvent } from '../helpers/testDb';
import { getDownloadsDir, sanitizeFolderName } from '../../server/utils/downloadFolders';
import { canAccessVideo } from '../../server/utils/auth';

let db: Database.Database;
const channelId = 'cache-control-test-channel';
let channelDir: string;

beforeEach(() => {
  db = createTestDb();
  (globalThis as any).getDb = () => db;
  (globalThis as any).getDownloadsDir = getDownloadsDir;
  (globalThis as any).sanitizeFolderName = sanitizeFolderName;
  (globalThis as any).canAccessVideo = canAccessVideo;
  (globalThis as any).getQuery = () => ({});
  insertChannel(db, { id: channelId, visibility: 'public' });
  channelDir = path.join(getDownloadsDir(), sanitizeFolderName(`Channel ${channelId}`));
  fs.mkdirSync(channelDir, { recursive: true });
});

afterEach(async () => {
  // fs.createReadStream() opens the underlying fd lazily on the next tick —
  // if a test's returned stream is never consumed, that open can still be
  // pending when this cleanup deletes the fixture file, producing a spurious
  // unhandled ENOENT. Destroy any stream the test captured and yield one
  // tick before removing the directory so any already-pending open settles
  // (harmlessly, since nothing is listening) rather than firing later.
  await new Promise((resolve) => setImmediate(resolve));
  fs.rmSync(channelDir, { recursive: true, force: true });
});

function closeIfStream(result: any) {
  if (result && typeof result.destroy === 'function') {
    result.on?.('error', () => {});
    result.destroy();
  }
}

function writeFile(videoId: string, ext: string, mtime?: Date) {
  const filePath = path.join(channelDir, `${videoId}.${ext}`);
  fs.writeFileSync(filePath, 'x');
  if (mtime) fs.utimesSync(filePath, mtime, mtime);
  return filePath;
}

function eventFor(videoId: string, ext: string, headers?: Record<string, string>) {
  return mockEvent(undefined, { path: `/downloads/${channelId}/${videoId}.${ext}`, params: { path: `${channelId}/${videoId}.${ext}` }, headers });
}

describe('GET /downloads/[...path] — Cache-Control', () => {
  it('sets an immutable long-lived Cache-Control on a video file, with no Last-Modified', async () => {
    insertVideo(db, { id: 'v1', channelId, downloadStatus: 'completed' });
    writeFile('v1', 'mp4');
    const event = eventFor('v1', 'mp4');

    closeIfStream(await handler(event));

    expect(event.node.res.headers['cache-control']).toBe('private, max-age=31536000, immutable');
    expect(event.node.res.headers['last-modified']).toBeUndefined();
  });

  it('serves an audio-only download as audio, cached like a video', async () => {
    insertVideo(db, { id: 'a1', channelId, downloadStatus: 'completed' });
    writeFile('a1', 'm4a');
    const event = eventFor('a1', 'm4a');
    closeIfStream(await handler(event));
    expect(event.node.res.headers['content-type']).toBe('audio/mp4');
    expect(event.node.res.headers['cache-control']).toBe('private, max-age=31536000, immutable');
  });

  it('sets a must-revalidate Cache-Control and Last-Modified on a thumbnail', async () => {
    insertVideo(db, { id: 'v2', channelId, downloadStatus: 'completed' });
    writeFile('v2', 'jpg');
    const event = eventFor('v2', 'jpg');

    closeIfStream(await handler(event));

    expect(event.node.res.headers['cache-control']).toBe('private, max-age=86400, must-revalidate');
    expect(event.node.res.headers['last-modified']).toBeDefined();
  });

  it('answers If-Modified-Since: 304 with no body at or after the file mtime, 200 with content before it', async () => {
    insertVideo(db, { id: 'v3', channelId, downloadStatus: 'completed' });
    const mtime = new Date('2026-01-01T00:00:00Z');
    writeFile('v3', 'jpg', mtime);
    const notModified = eventFor('v3', 'jpg', { 'if-modified-since': mtime.toUTCString() });
    expect(await handler(notModified)).toBeFalsy();
    expect(notModified.node.res.statusCode).toBe(304);

    const modified = eventFor('v3', 'jpg', { 'if-modified-since': new Date('2025-01-01T00:00:00Z').toUTCString() });
    const result = await handler(modified);
    closeIfStream(result);
    expect(modified.node.res.statusCode).toBe(200);
    expect(result).toBeTruthy();
  });

  it('still refuses a private channel without access, as a 404 that does not reveal the file exists (regression)', async () => {
    const privateChannelId = 'cache-control-private-channel';
    insertChannel(db, { id: privateChannelId, visibility: 'private' });
    const privateDir = path.join(getDownloadsDir(), sanitizeFolderName(`Channel ${privateChannelId}`));
    fs.mkdirSync(privateDir, { recursive: true });
    fs.writeFileSync(path.join(privateDir, 'v5.mp4'), 'x');
    insertVideo(db, { id: 'v5', channelId: privateChannelId, visibility: 'private', downloadStatus: 'completed' });

    try {
      await expect(handler(mockEvent(undefined, { path: `/downloads/${privateChannelId}/v5.mp4`, params: { path: `${privateChannelId}/v5.mp4` } }))).rejects.toMatchObject({ statusCode: 404 });
    } finally {
      fs.rmSync(privateDir, { recursive: true, force: true });
    }
  });

  it('still returns 404 for a missing file (regression)', async () => {
    insertVideo(db, { id: 'v6', channelId, downloadStatus: 'completed' });
    await expect(handler(eventFor('v6', 'mp4'))).rejects.toMatchObject({ statusCode: 404 });
  });

  it('still supports Range requests with 206 (regression)', async () => {
    insertVideo(db, { id: 'v7', channelId, downloadStatus: 'completed' });
    writeFile('v7', 'mp4');
    const event = eventFor('v7', 'mp4', { range: 'bytes=0-0' });

    closeIfStream(await handler(event));

    expect(event.node.res.statusCode).toBe(206);
    expect(event.node.res.headers['content-range']).toBe('bytes 0-0/1');
  });
});
