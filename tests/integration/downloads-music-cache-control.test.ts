import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import handler from '../../server/routes/downloads-music/[...path]';
import { createTestDb, insertMusicArtist, insertMusicTrack, mockEvent } from '../helpers/testDb';
import { getMusicDownloadsDir } from '../../server/utils/musicDownloader';
import { sanitizeFolderName } from '../../server/utils/downloadFolders';
import { canAccessMusicTrack } from '../../server/utils/auth';

let db: Database.Database;
const artistId = 'cache-control-test-artist';
let artistDir: string;

beforeEach(() => {
  db = createTestDb();
  (globalThis as any).getDb = () => db;
  (globalThis as any).getMusicDownloadsDir = getMusicDownloadsDir;
  (globalThis as any).sanitizeFolderName = sanitizeFolderName;
  (globalThis as any).canAccessMusicTrack = canAccessMusicTrack;
  insertMusicArtist(db, { id: artistId, name: `Artist ${artistId}`, visibility: 'public' });
  artistDir = path.join(getMusicDownloadsDir(), sanitizeFolderName(`Artist ${artistId}`));
  fs.mkdirSync(artistDir, { recursive: true });
});

afterEach(async () => {
  // fs.createReadStream() opens the underlying fd lazily on the next tick —
  // if a test's returned stream is never consumed, that open can still be
  // pending when this cleanup deletes the fixture file, producing a spurious
  // unhandled ENOENT. Destroy any stream the test captured and yield one
  // tick before removing the directory so any already-pending open settles
  // (harmlessly, since nothing is listening) rather than firing later.
  await new Promise((resolve) => setImmediate(resolve));
  fs.rmSync(artistDir, { recursive: true, force: true });
});

function closeIfStream(result: any) {
  if (result && typeof result.destroy === 'function') {
    result.on?.('error', () => {});
    result.destroy();
  }
}

function writeFile(trackId: string, ext: string, mtime?: Date) {
  const filePath = path.join(artistDir, `${trackId}.${ext}`);
  fs.writeFileSync(filePath, 'x');
  if (mtime) fs.utimesSync(filePath, mtime, mtime);
  return filePath;
}

function eventFor(trackId: string, ext: string, headers?: Record<string, string>) {
  return mockEvent(undefined, { path: `/downloads-music/${artistId}/${trackId}.${ext}`, params: { path: `${artistId}/${trackId}.${ext}` }, headers });
}

describe('GET /downloads-music/[...path] — Cache-Control', () => {
  it('audio and clip (.mp4) files revalidate daily (they can be replaced or lose visibility), with Last-Modified', async () => {
    insertMusicTrack(db, { id: 't1', artistId, downloadStatus: 'completed' });
    insertMusicTrack(db, { id: 't2', artistId, downloadStatus: 'completed', hasClip: true });
    writeFile('t1', 'opus');
    writeFile('t2', 'mp4');
    for (const event of [eventFor('t1', 'opus'), eventFor('t2', 'mp4')]) {
      closeIfStream(await handler(event));
      expect(event.node.res.headers['cache-control']).toBe('private, max-age=86400, must-revalidate');
      expect(event.node.res.headers['last-modified']).toBeDefined();
    }
  });

  it('sets a must-revalidate Cache-Control and Last-Modified on a cover image', async () => {
    insertMusicTrack(db, { id: 't3', artistId, downloadStatus: 'completed' });
    writeFile('t3', 'jpg');
    const event = eventFor('t3', 'jpg');

    closeIfStream(await handler(event));

    expect(event.node.res.headers['cache-control']).toBe('private, max-age=86400, must-revalidate');
    expect(event.node.res.headers['last-modified']).toBeDefined();
  });

  it('answers If-Modified-Since: 304 with no body at or after the file mtime, 200 with content before it', async () => {
    insertMusicTrack(db, { id: 't4', artistId, downloadStatus: 'completed' });
    const mtime = new Date('2026-01-01T00:00:00Z');
    writeFile('t4', 'jpg', mtime);
    const notModified = eventFor('t4', 'jpg', { 'if-modified-since': mtime.toUTCString() });
    expect(await handler(notModified)).toBeFalsy();
    expect(notModified.node.res.statusCode).toBe(304);

    const modified = eventFor('t4', 'jpg', { 'if-modified-since': new Date('2025-01-01T00:00:00Z').toUTCString() });
    const result = await handler(modified);
    closeIfStream(result);
    expect(modified.node.res.statusCode).toBe(200);
    expect(result).toBeTruthy();
  });

  it('returns the same 404 as a missing file for a private artist without access', async () => {
    const privateArtistId = 'cache-control-private-artist';
    insertMusicArtist(db, { id: privateArtistId, name: `Artist ${privateArtistId}`, visibility: 'private' });
    const privateDir = path.join(getMusicDownloadsDir(), sanitizeFolderName(`Artist ${privateArtistId}`));
    fs.mkdirSync(privateDir, { recursive: true });
    fs.writeFileSync(path.join(privateDir, 't6.opus'), 'x');
    insertMusicTrack(db, { id: 't6', artistId: privateArtistId, downloadStatus: 'completed' });

    try {
      await expect(handler(mockEvent(undefined, { path: `/downloads-music/${privateArtistId}/t6.opus`, params: { path: `${privateArtistId}/t6.opus` } }))).rejects.toMatchObject({ statusCode: 404 });
    } finally {
      fs.rmSync(privateDir, { recursive: true, force: true });
    }
  });

  it('still returns 404 for a missing file (regression)', async () => {
    insertMusicTrack(db, { id: 't7', artistId, downloadStatus: 'completed' });
    await expect(handler(eventFor('t7', 'opus'))).rejects.toMatchObject({ statusCode: 404 });
  });

  it('still supports Range requests with 206 on audio (regression)', async () => {
    insertMusicTrack(db, { id: 't8', artistId, downloadStatus: 'completed' });
    writeFile('t8', 'opus');
    const event = eventFor('t8', 'opus', { range: 'bytes=0-0' });

    closeIfStream(await handler(event));

    expect(event.node.res.statusCode).toBe(206);
    expect(event.node.res.headers['content-range']).toBe('bytes 0-0/1');
  });
});
