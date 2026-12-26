import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createTestDb } from '../helpers/testDb';
import { artworkDeps, getArtwork, isKnownArtwork, parseArtworkUrl, resetArtworkState, sweepArtwork, ARTWORK_MAX_AGE_MS } from '../../server/utils/artworkCache';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const lookupTo = (address: string) => async () => [{ address, family: 4 }];

let dir: string;
let calls: string[];
const respond = (body: Buffer | string, status = 200, headers: Record<string, string> = {}) => {
  artworkDeps.fetch = (async (url: any) => { calls.push(String(url)); return new Response(body, { status, headers }); }) as typeof fetch;
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yk-art-'));
  artworkDeps.dir = dir;
  artworkDeps.lookup = lookupTo('93.184.216.34');
  calls = [];
  resetArtworkState();
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  delete artworkDeps.dir; delete artworkDeps.fetch; delete artworkDeps.lookup;
});

describe('parseArtworkUrl', () => {
  it('takes http(s) addresses only', () => {
    expect(parseArtworkUrl('https://a.example/x.jpg')?.hostname).toBe('a.example');
    for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', '/downloads/a.jpg', 'https://u:p@a.example/x', '', 42, 'x'.repeat(3000)]) {
      expect(parseArtworkUrl(bad)).toBeNull();
    }
  });
});

describe('isKnownArtwork', () => {
  it('accepts YouTube image hosts and addresses the library holds, nothing else', () => {
    const db = createTestDb();
    db.prepare("INSERT INTO podcast_shows (id, feed_url, title, cover_url, created_at) VALUES ('s', 'https://f.example/rss', 'S', 'https://cdn.example/cover.jpg', 0)").run();
    expect(isKnownArtwork(db, new URL('https://i.ytimg.com/vi/a/mqdefault.jpg'))).toBe(true);
    expect(isKnownArtwork(db, new URL('https://cdn.example/cover.jpg'))).toBe(true);
    expect(isKnownArtwork(db, new URL('https://evil.example/anything.jpg'))).toBe(false);
  });
});

describe('getArtwork', () => {
  it('fetches once, keeps the copy and serves it afterwards', async () => {
    respond(PNG, 200, { 'content-type': 'image/png' });
    const url = new URL('https://cdn.example/a.png');
    const first = await getArtwork(url);
    expect(first.kind).toBe('file');
    if (first.kind === 'file') {
      expect(first.contentType).toBe('image/png');
      expect(fs.readFileSync(first.file)).toEqual(PNG);
    }
    const again = await getArtwork(url);
    expect(again.kind).toBe('file');
    expect(calls).toHaveLength(1);
  });

  it('refuses what is not an image, whatever the server says, and does not retry at once', async () => {
    respond('<html>hi</html>', 200, { 'content-type': 'image/png' });
    const url = new URL('https://cdn.example/b.png');
    expect((await getArtwork(url)).kind).toBe('missing');
    expect((await getArtwork(url)).kind).toBe('missing');
    expect(calls).toHaveLength(1);
  });

  it('reports a missing image on an error answer', async () => {
    respond('nope', 404);
    expect((await getArtwork(new URL('https://cdn.example/c.png'))).kind).toBe('missing');
  });

  it('never fetches a private address: the browser is sent there instead', async () => {
    respond(PNG);
    artworkDeps.lookup = lookupTo('192.168.1.10');
    const url = new URL('http://nas.lan/cover.png');
    expect(await getArtwork(url)).toEqual({ kind: 'redirect', url: url.toString() });
    expect(calls).toHaveLength(0);
  });

  it('refuses images larger than the limit', async () => {
    respond(Buffer.concat([PNG, Buffer.alloc(9 * 1024 * 1024)]));
    expect((await getArtwork(new URL('https://cdn.example/huge.png'))).kind).toBe('missing');
  });
});

describe('sweepArtwork', () => {
  it('removes copies unused for six months and leftovers', async () => {
    respond(PNG);
    const r = await getArtwork(new URL('https://cdn.example/old.png'));
    if (r.kind !== 'file') throw new Error('expected a file');
    expect(sweepArtwork()).toBe(0);
    const old = new Date(Date.now() - ARTWORK_MAX_AGE_MS - 1000);
    fs.utimesSync(r.file, old, old);
    expect(sweepArtwork()).toBe(1);
    expect(fs.existsSync(r.file)).toBe(false);
  });
});
