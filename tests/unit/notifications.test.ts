import { describe, it, expect, beforeEach, vi } from 'vitest';
import crypto from 'crypto';
import Database from 'better-sqlite3';
import {
  buildNtfyRequest, buildDiscordRequest, buildWebhookRequest, signWebhookBody, buildRequestFor,
  maskTargetForApi, createNotificationTarget, updateNotificationTarget, listNotificationTargets,
  getEnabledTargetsFor, queueNotificationItem, flushNotificationBatch, resetNotificationState,
  isSendableUrl, getDiskLowThresholdBytes, setPublicUrl, getPublicUrl,
  notificationTitle, notifyDiskLow, sendWithRetries,
  type NotificationTarget,
} from '../../server/utils/notifications';
import { createTestDb } from '../helpers/testDb';

let db: Database.Database;

const target = (over: Partial<NotificationTarget> = {}): NotificationTarget => ({
  id: 't1', type: 'webhook', name: 'Hook', config: {}, events: ['new_video'], enabled: true, createdAt: 0, ...over,
});

beforeEach(() => {
  db = createTestDb();
  (globalThis as any).getDb = () => db;
  resetNotificationState();
});

describe('payload builders', () => {
  it('ntfy: POST <server>/<topic> with Title and Click, Bearer when a token is set', () => {
    const t = target({ type: 'ntfy', config: { serverUrl: 'https://ntfy.example.org/', topic: '/youkeep', token: 'tk_live_1234567890' } });
    const req = buildNtfyRequest(t, '4 new videos', 'A\nB', 'https://yk.example.org/watch/abc');
    expect(req.url).toBe('https://ntfy.example.org/youkeep');
    expect(req.headers.Title).toBe('4 new videos');
    expect(req.headers.Click).toBe('https://yk.example.org/watch/abc');
    expect(req.headers.Authorization).toBe('Bearer tk_live_1234567890');
    expect(req.body).toBe('A\nB');

    // No public_url, no Click header; no token, no Authorization.
    const plain = buildNtfyRequest(target({ type: 'ntfy', config: { serverUrl: 'http://192.168.1.5:8090', topic: 'yk' } }), 'T', 'm');
    expect(plain.url).toBe('http://192.168.1.5:8090/yk');
    expect(plain.headers.Click).toBeUndefined();
    expect(plain.headers.Authorization).toBeUndefined();
  });

  it('Discord: JSON {content, embeds} with the items as a list', () => {
    const t = target({ type: 'discord', config: { webhookUrl: 'https://discord.com/api/webhooks/1/abc' } });
    const req = buildDiscordRequest(t, '2 new videos', [{ title: 'A', url: 'https://yk.example.org/watch/a' }, { title: 'B' }]);
    expect(req.url).toBe('https://discord.com/api/webhooks/1/abc');
    const body = JSON.parse(req.body);
    expect(body.content).toBe('2 new videos');
    expect(body.embeds[0].description).toContain('[A](https://yk.example.org/watch/a)');
    expect(body.embeds[0].description).toContain('• B');
  });

  it('generic webhook: JSON {event, items[], at} and an HMAC-SHA256 signature when a secret is set', () => {
    const t = target({ config: { url: 'https://hook.example.org/in', secret: 's3cret-value' } });
    const req = buildWebhookRequest(t, 'new_video', [{ title: 'A' }], 1234);
    expect(req.url).toBe('https://hook.example.org/in');
    expect(JSON.parse(req.body)).toEqual({ event: 'new_video', items: [{ title: 'A' }], at: 1234 });
    expect(req.headers['X-YouKeep-Signature']).toBe(crypto.createHmac('sha256', 's3cret-value').update(req.body).digest('hex'));

    // No secret, no signature header.
    const plain = buildWebhookRequest(target({ config: { url: 'https://hook.example.org/in' } }), 'disk_low', [], 1);
    expect(plain.headers['X-YouKeep-Signature']).toBeUndefined();
  });

  it('buildRequestFor picks the builder by type', () => {
    expect(buildRequestFor(target({ type: 'ntfy', config: { serverUrl: 'https://n.example.org', topic: 't' } }), 'new_video', 'T', [], 1)!.url).toBe('https://n.example.org/t');
    expect(buildRequestFor(target({ type: 'discord', config: { webhookUrl: 'https://d.example.org/w' } }), 'new_video', 'T', [], 1)!.url).toBe('https://d.example.org/w');
    expect(buildRequestFor(target(), 'disk_low', 'T', [], 1)!.url).toBe('');
  });

  it('only http(s) addresses are sendable (a LAN ntfy is fine, ftp is not)', () => {
    expect(isSendableUrl('http://192.168.1.5:8090/yk')).toBe(true);
    expect(isSendableUrl('https://ntfy.example.org/yk')).toBe(true);
    for (const bad of ['ftp://x.example.org', 'file:///etc/passwd', 'javascript:alert(1)', 'not a url', '']) {
      expect(isSendableUrl(bad), bad).toBe(false);
    }
  });
});

describe('secrets never leave the API in full', () => {
  it('masks token, webhook URL and secret; keeps the rest readable', () => {
    const t = target({ type: 'ntfy', config: { serverUrl: 'https://n.example.org', topic: 'yk', token: 'tk_live_1234567890' } });
    const masked = maskTargetForApi(t);
    expect(masked.config.token).toBe(`••••${'tk_live_1234567890'.slice(-4)}`); // only the last four
    expect(masked.config.serverUrl).toBe('https://n.example.org');

    const hook = target({ type: 'webhook', config: { url: 'https://hook.example.org/in?token=abc123', secret: 'signing-secret-value' } });
    const maskedHook = maskTargetForApi(hook);
    expect(maskedHook.config.url).toBe('••••c123');
    expect(maskedHook.config.secret).toBe(`••••${'signing-secret-value'.slice(-4)}`);
    expect(JSON.stringify(maskedHook)).not.toContain('signing-secret-value');
  });

  it('an update sending the mask back keeps the stored secret', () => {
    const created = createNotificationTarget(db, { type: 'webhook', name: 'Hook', config: { url: 'https://h.example.org/in', secret: 'the-real-secret' }, events: ['new_video'] });
    updateNotificationTarget(db, created.id, { config: { url: 'https://h2.example.org/in', secret: maskTargetForApi(created).config.secret } });
    const stored = listNotificationTargets(db)[0]!;
    expect(stored.config.url).toBe('https://h2.example.org/in'); // the address changed
    expect(stored.config.secret).toBe('the-real-secret'); // the masked secret was kept
  });

  it('only the subscribed, enabled destinations receive an event', () => {
    createNotificationTarget(db, { type: 'ntfy', name: 'N', config: { serverUrl: 'https://n.example.org', topic: 't' }, events: ['new_video'] });
    createNotificationTarget(db, { type: 'webhook', name: 'W', config: { url: 'https://h.example.org' }, events: ['disk_low'] });
    const disabled = createNotificationTarget(db, { type: 'discord', name: 'D', config: { webhookUrl: 'https://d.example.org/w' }, events: ['new_video'] });
    updateNotificationTarget(db, disabled.id, { enabled: false });

    expect(getEnabledTargetsFor(db, 'new_video').map((t) => t.name)).toEqual(['N']);
    expect(getEnabledTargetsFor(db, 'disk_low').map((t) => t.name)).toEqual(['W']);
  });
});

describe('batching and rate limits', () => {
  it('twelve videos finished within the window give a single message', async () => {
    createNotificationTarget(db, { type: 'webhook', name: 'Hook', config: { url: 'https://h.example.org/in' }, events: ['new_video'] });
    // windowMs 0: every item joins the batch already scheduled by the first one.
    for (let i = 0; i < 12; i++) queueNotificationItem('new_video', { title: `Video ${i}` }, 0);

    const result = await flushNotificationBatch('new_video');
    expect(result.items).toBe(12); // one message carrying the twelve items
    // The buffer is empty afterwards.
    const second = await flushNotificationBatch('new_video');
    expect(second.items).toBe(0);
  });

  it('disk_low and ytdlp_broken send at most once per day', async () => {
    createNotificationTarget(db, { type: 'webhook', name: 'Hook', config: { url: 'https://h.example.org/in' }, events: ['disk_low'] });
    queueNotificationItem('disk_low', { title: 'Only 4.0 GB left.' }, 0);
    expect((await flushNotificationBatch('disk_low')).sent).toBe(1);

    // While it lasts: nothing more, even the next day's worth of checks.
    queueNotificationItem('disk_low', { title: 'Still low.' }, 0);
    expect((await flushNotificationBatch('disk_low')).sent).toBe(0);
  });

  it('a destination with no valid address is skipped, not fatal', async () => {
    createNotificationTarget(db, { type: 'webhook', name: 'Broken', config: { url: 'ftp://h.example.org' }, events: ['new_video'] });
    queueNotificationItem('new_video', { title: 'A' }, 0);
    const result = await flushNotificationBatch('new_video');
    expect(result.sent).toBe(0);
    expect(result.items).toBe(1);
  });
});

describe('messages', () => {
  const sendAndCapture = async (type: 'discord' | 'ntfy', event: 'new_video' | 'disk_low') => {
    const bodies: RequestInit[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => { bodies.push(init); return new Response(''); }));
    createNotificationTarget(db, { type, name: 'N', config: { webhookUrl: 'https://d.example.org/w', serverUrl: 'https://n.example.org', topic: 't' }, events: [event] });
    await flushNotificationBatch(event);
    vi.unstubAllGlobals();
    return bodies;
  };

  it('a full disk seen by every queue check is one line', async () => {
    for (let i = 120; i > 0; i--) notifyDiskLow(i * 1024 ** 2);
    const [sent] = await sendAndCapture('discord', 'disk_low');
    const body = JSON.parse(String(sent!.body));
    expect(body.content).toBe('The download disk is almost full');
    expect(body.embeds[0].description).toBe('• Only 0.0 GB left on the download disk.');
  });

  it('an alert nobody received does not use up the day', async () => {
    notifyDiskLow(1);
    expect((await flushNotificationBatch('disk_low')).sent).toBe(0); // no destination yet
    notifyDiskLow(1);
    expect(await sendAndCapture('ntfy', 'disk_low')).toHaveLength(1);
  });

  it('a long batch is cut between lines and says how many are missing', async () => {
    for (let i = 0; i < 200; i++) queueNotificationItem('new_video', { title: `Vidéo ${i} ${'é'.repeat(40)}` });
    const [sent] = await sendAndCapture('ntfy', 'new_video');
    const text = String(sent!.body);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(4096);
    const lines = text.split('\n');
    expect(lines.at(-1)).toBe(`…and ${200 - (lines.length - 1)} more`);
  });

  it('titles agree in number', () => {
    expect(notificationTitle('new_video', 1)).toBe('1 new video');
    expect(notificationTitle('download_failed', 2)).toBe('2 failed downloads');
  });

  it('a failed delivery never logs the address, which is the secret', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })));
    const t = target({ type: 'discord', name: 'D', config: { webhookUrl: 'https://discord.example.org/api/webhooks/1/SECRET' } });
    sendWithRetries(t, buildRequestFor(t, 'new_video', 'T', [], 1)!, []);
    await vi.waitFor(() => expect(err).toHaveBeenCalled());
    const logged = JSON.stringify(err.mock.calls);
    expect(logged).toContain('discord.example.org');
    expect(logged).not.toContain('SECRET');
    err.mockRestore();
    vi.unstubAllGlobals();
  });
});

describe('settings', () => {
  it('the disk threshold defaults to 10 GB and follows the setting', () => {
    expect(getDiskLowThresholdBytes(db)).toBe(10 * 1024 ** 3);
    db.prepare("INSERT INTO settings (key, value) VALUES ('notify_disk_low_gb', '25')").run();
    expect(getDiskLowThresholdBytes(db)).toBe(25 * 1024 ** 3);
  });

  it('public_url is stored trimmed and read back', () => {
    setPublicUrl(db, 'https://yk.example.org/');
    expect(getPublicUrl(db)).toBe('https://yk.example.org');
  });
});
