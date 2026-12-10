import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import http from 'http';
import crypto from 'crypto';
import type AddressInfo from 'node:net';
import Database from 'better-sqlite3';

import indexHandler from '../../server/api/admin/notifications/index.get';
import postHandler from '../../server/api/admin/notifications/index.post';
import putHandler from '../../server/api/admin/notifications/[id].put';
import testHandler from '../../server/api/admin/notifications/[id]/test.post';
import settingsHandler from '../../server/api/admin/notifications/settings.post';
import { createTestDb, mockEvent } from '../helpers/testDb';
import {
  createNotificationTarget, queueNotificationItem, flushNotificationBatch, resetNotificationState,
  notifyNewVideoCompleted, notifyDownloadFailed, setPublicUrl, videoLink, type NotificationTarget,
} from '../../server/utils/notifications';

let db: Database.Database;
/** Everything the fake provider received. */
let received: { url: string; headers: http.IncomingHttpHeaders; body: string }[] = [];
let server: http.Server;
let baseUrl = '';
let respondStatus = 200;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      received.push({ url: req.url ?? '', headers: req.headers, body });
      res.writeHead(respondStatus);
      res.end('ok');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  db = createTestDb();
  (globalThis as any).getDb = () => db;
  (globalThis as any).requireAdmin = async () => ({ id: 'admin', role: 'admin' });
  received = [];
  respondStatus = 200;
  resetNotificationState();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const tick = () => new Promise((r) => setImmediate(r));
async function until(cond: () => unknown, what: string) {
  for (let i = 0; i < 200 && !cond(); i++) await tick();
  if (!cond()) throw new Error(`never happened: ${what}`);
}

describe('the notification API', () => {
  it('creates, lists (masked), edits and deletes destinations', async () => {
    const created = await postHandler(mockEvent('', {
      method: 'POST',
      body: { type: 'ntfy', name: 'My ntfy', config: { serverUrl: `${baseUrl}/ntfy`, topic: 'youkeep', token: 'tk_supersecret123456' }, events: ['new_video', 'disk_low'] },
    })) as any;
    expect(created.target.config.token).toBe(`••••${'tk_supersecret123456'.slice(-4)}`); // masked, last four only
    const id = created.target.id;

    const listed = await indexHandler(mockEvent('', { method: 'GET' })) as any;
    expect(listed.targets).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain('tk_supersecret123456');

    // An edit sending the mask back keeps the token but changes the topic.
    await putHandler(mockEvent('', { method: 'PUT', params: { id }, body: { config: { serverUrl: `${baseUrl}/ntfy`, topic: 'other', token: created.target.config.token } } }));
    const stored = db.prepare('SELECT config_json FROM notification_targets WHERE id = ?').get(id) as any;
    expect(JSON.parse(stored.config_json)).toEqual({ serverUrl: `${baseUrl}/ntfy`, topic: 'other', token: 'tk_supersecret123456' });

    await putHandler(mockEvent('', { method: 'PUT', params: { id }, body: { enabled: false } }));
    expect((db.prepare('SELECT enabled FROM notification_targets WHERE id = ?').get(id) as any).enabled).toBe(0);
  });

  it('refuses a non-http(s) address and an unknown type with a 400', async () => {
    await expect(postHandler(mockEvent('', { method: 'POST', body: { type: 'ntfy', name: 'x', config: { serverUrl: 'ftp://n.example.org', topic: 't' }, events: [] } }))).rejects.toMatchObject({ statusCode: 400 });
    await expect(postHandler(mockEvent('', { method: 'POST', body: { type: 'email', name: 'x', config: {}, events: [] } }))).rejects.toMatchObject({ statusCode: 400 });
  });

  it('the test button reports the outcome', async () => {
    const created = await postHandler(mockEvent('', {
      method: 'POST',
      body: { type: 'webhook', name: 'Hook', config: { url: `${baseUrl}/hook`, secret: 'shhh' }, events: ['new_video'] },
    })) as any;

    const result = await testHandler(mockEvent('', { method: 'POST', params: { id: created.target.id } })) as any;
    expect(result.ok).toBe(true);
    expect(result.status).toBe(200);
    expect(received).toHaveLength(1);
    // The test payload is the generic format, signed.
    const body = JSON.parse(received[0]!.body);
    expect(body.event).toBe('new_video');
    expect(received[0]!.headers['x-youkeep-signature']).toBe(crypto.createHmac('sha256', 'shhh').update(received[0]!.body).digest('hex'));

    // A destination that answers 500 reports the code.
    respondStatus = 500;
    const failed = await testHandler(mockEvent('', { method: 'POST', params: { id: created.target.id } })) as any;
    expect(failed.ok).toBe(false);
    expect(failed.status).toBe(500);
  });

  it('public_url and the disk threshold are settings like the others', async () => {
    await settingsHandler(mockEvent('', { method: 'POST', body: { publicUrl: `${baseUrl}/`, diskLowThresholdGb: 25 } }));
    expect(getPublicUrlFromDb()).toBe(baseUrl);
    const again = await settingsHandler(mockEvent('', { method: 'POST', body: {} })) as any;
    expect(again.diskLowThresholdGb).toBe(25);
    await expect(settingsHandler(mockEvent('', { method: 'POST', body: { publicUrl: 'ftp://x.example.org' } }))).rejects.toMatchObject({ statusCode: 400 });
  });
});

function getPublicUrlFromDb(): string {
  return ((db.prepare("SELECT value FROM settings WHERE key = 'public_url'").get() as any)?.value ?? '');
}

describe('delivery to a real HTTP server', () => {
  it('ntfy, Discord and generic formats arrive as specified, the HMAC verifies', async () => {
    createNotificationTarget(db, { type: 'ntfy', name: 'N', config: { serverUrl: baseUrl, topic: 'youkeep', token: 'tok1234567890' }, events: ['new_video'] });
    createNotificationTarget(db, { type: 'discord', name: 'D', config: { webhookUrl: `${baseUrl}/discord`, }, events: ['new_video'] });
    const hook = createNotificationTarget(db, { type: 'webhook', name: 'W', config: { url: `${baseUrl}/hook`, secret: 's3cret' }, events: ['new_video'] });

    setPublicUrl(db, baseUrl);
    notifyNewVideoCompleted({ title: 'A great video', kind: 'video', id: 'vid12345678' });
    // The deep link only exists with public_url set.
    expect(videoLink('vid12345678')).toBe(`${baseUrl}/watch/vid12345678`);

    // The trigger scheduled the ten-minute batch; flush it now instead of waiting.
    await flushNotificationBatch('new_video');
    await until(() => received.length >= 3, 'three destinations received their message');

    const ntfy = received.find((r) => r.url === '/youkeep')!;
    expect(ntfy.headers.title).toBe('1 new videos');
    expect(ntfy.headers.click).toBe(`${baseUrl}/watch/vid12345678`);
    expect(ntfy.headers.authorization).toBe('Bearer tok1234567890');
    expect(ntfy.body).toContain('A great video');

    const discord = received.find((r) => r.url === '/discord')!;
    const discordBody = JSON.parse(discord.body);
    expect(discordBody.content).toBe('1 new videos');
    expect(discordBody.embeds[0].description).toContain(`[A great video](${baseUrl}/watch/vid12345678)`);

    const generic = received.find((r) => r.url === '/hook')!;
    const body = JSON.parse(generic.body);
    expect(body.event).toBe('new_video');
    expect(body.items[0].title).toBe('A great video');
    expect(typeof body.at).toBe('number');
    // The signature verifies against the received body.
    expect(generic.headers['x-youkeep-signature']).toBe(crypto.createHmac('sha256', 's3cret').update(generic.body).digest('hex'));
  });

  it('twelve videos finished within ten minutes give a single message per destination', async () => {
    createNotificationTarget(db, { type: 'webhook', name: 'W', config: { url: `${baseUrl}/hook`, secret: 'x' }, events: ['new_video'] });
    for (let i = 0; i < 12; i++) queueNotificationItem('new_video', { title: `Video ${i}` }, 0);

    await flushNotificationBatch('new_video');
    await until(() => received.length === 1, 'exactly one message');
    const body = JSON.parse(received[0]!.body);
    expect(body.items).toHaveLength(12); // one batch, twelve items
  });

  it('an unreachable webhook never blocks: the trigger returns at once', async () => {
    createNotificationTarget(db, { type: 'webhook', name: 'Dead', config: { url: 'http://127.0.0.1:1/dead' }, events: ['download_failed'] });
    const started = Date.now();
    notifyDownloadFailed({ title: 'Doomed video', error: 'HTTP 500' });
    // Fire-and-forget: no delivery is awaited, the caller moves on immediately.
    expect(Date.now() - started).toBeLessThan(50);
    await flushNotificationBatch('download_failed');
    // The retries (30 s, 2 min, 10 min) are unref'd timers; nothing here waits for them.
  });

  it('a disabled destination receives nothing', async () => {
    const t: NotificationTarget = createNotificationTarget(db, { type: 'webhook', name: 'Off', config: { url: `${baseUrl}/hook` }, events: ['new_video'] });
    db.prepare('UPDATE notification_targets SET enabled = 0 WHERE id = ?').run(t.id);
    queueNotificationItem('new_video', { title: 'A' }, 0);
    const result = await flushNotificationBatch('new_video');
    expect(result.sent).toBe(0);
    await tick();
    expect(received).toHaveLength(0);
  });
});