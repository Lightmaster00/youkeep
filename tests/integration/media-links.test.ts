import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import bcrypt from 'bcryptjs';
import type Database from 'better-sqlite3';
import { connectDevice } from '../../server/utils/devices';
import links from '../../server/api/media/links.post';
import removeDeviceRoute from '../../server/api/account/devices/[id].delete';
import requireLoginGate from '../../server/middleware/requireLogin';
import * as auth from '../../server/utils/auth';
import { MEDIA_LINK_TTL_MS, mediaPathKey } from '../../server/utils/mediaLinks';
import { resetAllRateLimits } from '../../server/utils/rateLimit';
import { assertInTmp, insertSession, insertUser, mockEvent, sessionCookie } from '../helpers/testDb';

vi.setConfig({ testTimeout: 30_000 });
const { openDatabase } = await vi.importActual<typeof import('../../server/utils/db')>('../../server/utils/db');
let db: Database.Database;
let dir: string;

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yk-media-'));
  assertInTmp(dir);
  db = openDatabase(path.join(dir, 'youkeep.db'));
  Object.assign(globalThis, { getDb: () => db, ...auth });
  resetAllRateLimits();
  insertUser(db, { id: 'ann', role: 'user' });
  insertSession(db, { id: 's-ann', userId: 'ann' });
  db.prepare('UPDATE users SET username = ?, password_hash = ? WHERE id = ?').run('ann', bcrypt.hashSync('right-password', 4), 'ann');
  db.prepare("INSERT INTO settings (key, value) VALUES ('require_login', '1')").run();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const event = (opts: any = {}) => mockEvent(opts.sid && sessionCookie(opts.sid), { method: opts.body === undefined ? (opts.method ?? 'GET') : 'POST', ...opts, headers: opts.token ? { authorization: `Bearer ${opts.token}` } : {} }) as any;
const status = (p: any) => Promise.resolve(p).then(() => 200, (e: any) => e.statusCode);
// A connected TV (TVs connect with a code the mobile app approves: tv-link.test.ts).
const tv = async () => connectDevice(db, 'ann', { name: 'Salon', platform: 'samsung-tv' }).token;
const gate = (url: string, method = 'GET') => status((requireLoginGate as any)(event({ path: url, method })));

describe('signed media links', () => {
  it('a TV gets links that open their own files, without its token', async () => {
    const token = await tv();
    const r: any = await links(event({ token, body: { paths: ['/downloads/Benchlab/benchlab001.mp4', '/downloads-music/Nora%20Vale/track000001.m4a', '/downloads/Benchlab/benchlab001.fr.vtt?x=1'] } }));
    expect(r.links).toHaveLength(3);
    expect(r.expiresAt).toBeGreaterThan(Date.now() + MEDIA_LINK_TTL_MS - 5_000);
    for (const url of r.links) expect(await gate(url)).toBe(200);
    expect(r.links[2]).toMatch(/\?x=1&yk_media=/);
    // A player that decodes the address (Nora%20Vale → Nora Vale) still matches.
    expect(await gate(r.links[1].replace('%20', ' '))).toBe(200);
    // Without the link, the file stays closed.
    expect(await gate('/downloads/Benchlab/benchlab001.mp4')).toBe(401);
  });

  it('a link opens its file and nothing else, and only for reading', async () => {
    const token = await tv();
    const [url] = ((await links(event({ token, body: { paths: ['/downloads/Benchlab/benchlab001.mp4'] } }))) as any).links;
    const sig = url.split('?')[1];
    expect(await gate(`/downloads/Benchlab/benchlab002.mp4?${sig}`)).toBe(401);
    expect(await gate(`/api/videos?${sig}`)).toBe(401);
    expect(await gate(url.replace(/.$/, url.endsWith('A') ? 'B' : 'A'))).toBe(401);
    expect(await gate(url, 'DELETE')).toBe(401);
    expect(await gate(url, 'HEAD')).toBe(200);
  });

  it('stops working after six hours, and as soon as the TV is disconnected', async () => {
    const token = await tv();
    const [url] = ((await links(event({ token, body: { paths: ['/downloads/Benchlab/benchlab001.mp4'] } }))) as any).links;
    vi.useFakeTimers({ now: Date.now() + MEDIA_LINK_TTL_MS + 1000, toFake: ['Date'] });
    expect(await gate(url)).toBe(401);
    vi.useRealTimers();

    const [fresh] = ((await links(event({ token, body: { paths: ['/downloads/Benchlab/benchlab001.mp4'] } }))) as any).links;
    expect(await gate(fresh)).toBe(200);
    const id = db.prepare("SELECT id FROM api_tokens WHERE kind = 'device'").get() as { id: string };
    await removeDeviceRoute(event({ sid: 's-ann', method: 'DELETE', params: { id: id.id } }));
    expect(await gate(fresh)).toBe(401);
  });

  it('only connected devices may ask, and only for files of the server', async () => {
    expect(await status(links(event({ sid: 's-ann', body: { paths: ['/downloads/a/b.mp4'] } })))).toBe(403);
    const token = await tv();
    expect(await status(links(event({ token, body: { paths: ['/api/videos'] } })))).toBe(400);
    expect(await status(links(event({ token, body: { paths: ['/downloads/../data/youkeep.db'] } })))).toBe(400);
    expect(await status(links(event({ token, body: { paths: [] } })))).toBe(400);
    expect(await status(links(event({ token, body: { paths: Array(101).fill('/downloads/a/b.mp4') } })))).toBe(400);
  });

  it('reads a path the same however it is encoded', () => {
    expect(mediaPathKey('/downloads-music/Nora%20Vale/t.m4a?w=320')).toBe('/downloads-music/Nora Vale/t.m4a');
    expect(mediaPathKey('/downloads/%E0%A4%A.mp4')).toBe('/downloads/%E0%A4%A.mp4');
  });
});
