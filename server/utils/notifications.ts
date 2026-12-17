/**
 * Notifications to the admin when something happens: ntfy, Discord or a
 * generic webhook. Several destinations can coexist, each subscribed to its
 * own events. Sending is always fire-and-forget from the caller's point of
 * view: a notification never slows down or breaks a download.
 *
 * Secrets (ntfy token, webhook URL, webhook secret) are stored in config_json,
 * masked by the API (only "••••abcd" ever leaves it) and redacted from logs.
 */

import crypto from 'crypto';
import type Database from 'better-sqlite3';
import { getDb } from './db';
import { describeErrorForLog, maskSecret } from './redact';

export const NOTIFICATION_EVENTS = ['new_video', 'download_failed', 'disk_low', 'ytdlp_broken', 'backup_failed', 'archive_problem'] as const;
export type NotificationEvent = (typeof NOTIFICATION_EVENTS)[number];

export const NOTIFICATION_TYPES = ['ntfy', 'discord', 'webhook'] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/** The config fields that are secrets: masked by the API, redacted from logs. */
const SECRET_CONFIG_FIELDS: Record<NotificationType, string[]> = {
  ntfy: ['token'],
  discord: ['webhookUrl'],
  webhook: ['url', 'secret'],
};

export interface NotificationTarget {
  id: string;
  type: NotificationType;
  name: string;
  config: Record<string, string>;
  events: NotificationEvent[];
  enabled: boolean;
  createdAt: number;
}

interface TargetRow {
  id: string;
  type: string;
  name: string;
  config_json: string;
  events_json: string;
  enabled: number;
  created_at: number;
}

function rowToTarget(row: TargetRow): NotificationTarget | null {
  if (!(NOTIFICATION_TYPES as readonly string[]).includes(row.type)) return null;
  let config: Record<string, string> = {};
  let events: NotificationEvent[] = [];
  try { config = JSON.parse(row.config_json) ?? {}; } catch { config = {}; }
  try {
    const parsed = JSON.parse(row.events_json);
    if (Array.isArray(parsed)) events = parsed.filter((e) => (NOTIFICATION_EVENTS as readonly string[]).includes(e));
  } catch { events = []; }
  return { id: row.id, type: row.type as NotificationType, name: row.name, config, events, enabled: row.enabled === 1, createdAt: row.created_at };
}

export function listNotificationTargets(db: Database.Database): NotificationTarget[] {
  return (db.prepare('SELECT * FROM notification_targets ORDER BY created_at').all() as TargetRow[])
    .map(rowToTarget)
    .filter((t): t is NotificationTarget => t !== null);
}

/** The enabled destinations subscribed to one event. */
export function getEnabledTargetsFor(db: Database.Database, event: NotificationEvent): NotificationTarget[] {
  return listNotificationTargets(db).filter((t) => t.enabled && t.events.includes(event));
}

/** What the API may show: every secret field replaced by its mask. */
export function maskTargetForApi(target: NotificationTarget): NotificationTarget {
  const config = { ...target.config };
  for (const field of SECRET_CONFIG_FIELDS[target.type] ?? []) {
    if (config[field]) config[field] = maskSecret(config[field]);
  }
  return { ...target, config };
}

/** True when a submitted value is the mask of the stored one: keep it. */
function isMaskOf(submitted: string | undefined, stored: string | undefined): boolean {
  if (!submitted || !stored) return false;
  return submitted === maskSecret(stored);
}

export function createNotificationTarget(db: Database.Database, input: { type: string; name: string; config: Record<string, unknown>; events: unknown }): NotificationTarget {
  const target: NotificationTarget = {
    id: crypto.randomUUID(),
    type: input.type as NotificationType,
    name: String(input.name ?? '').slice(0, 120),
    config: stringifyConfig(input.config),
    events: normalizeEvents(input.events),
    enabled: true,
    createdAt: Date.now(),
  };
  db.prepare('INSERT INTO notification_targets (id, type, name, config_json, events_json, enabled, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)')
    .run(target.id, target.type, target.name, JSON.stringify(target.config), JSON.stringify(target.events), target.createdAt);
  return target;
}

export function updateNotificationTarget(db: Database.Database, id: string, input: { name?: unknown; config?: Record<string, unknown>; events?: unknown; enabled?: unknown }): boolean {
  const existing = listNotificationTargets(db).find((t) => t.id === id);
  if (!existing) return false;
  const config = { ...existing.config };
  for (const [key, value] of Object.entries(input.config ?? {})) {
    // A masked or empty field means "keep the stored secret".
    if (typeof value !== 'string' || value === '' || isMaskOf(value, existing.config[key])) continue;
    config[key] = value;
  }
  const name = typeof input.name === 'string' && input.name.trim() !== '' ? input.name.trim().slice(0, 120) : existing.name;
  const events = input.events === undefined ? existing.events : normalizeEvents(input.events);
  const enabled = typeof input.enabled === 'boolean' ? (input.enabled ? 1 : 0) : (existing.enabled ? 1 : 0);
  db.prepare('UPDATE notification_targets SET name = ?, config_json = ?, events_json = ?, enabled = ? WHERE id = ?')
    .run(name, JSON.stringify(config), JSON.stringify(events), enabled, id);
  return true;
}

export function deleteNotificationTarget(db: Database.Database, id: string): boolean {
  return db.prepare('DELETE FROM notification_targets WHERE id = ?').run(id).changes > 0;
}

function stringifyConfig(config: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(config)) {
    if (typeof value === 'string') out[key] = value.trim();
  }
  return out;
}

function normalizeEvents(events: unknown): NotificationEvent[] {
  if (!Array.isArray(events)) return [];
  return [...new Set(events.filter((e): e is NotificationEvent => (NOTIFICATION_EVENTS as readonly string[]).includes(e as string)))];
}

// ---------------------------------------------------------------------------
// Settings: the public address and the disk threshold
// ---------------------------------------------------------------------------

/** YouKeep's address seen from outside; empty when not set (then no links). */
export function getPublicUrl(db: Database.Database): string {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'public_url'").get() as { value?: string } | undefined;
  return (row?.value ?? '').trim().replace(/\/+$/, '');
}

export function setPublicUrl(db: Database.Database, url: string): void {
  db.prepare("INSERT INTO settings (key, value) VALUES ('public_url', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(url.trim());
}

/** Free space under this many GB raises the disk_low event (default 10). */
export function getDiskLowThresholdBytes(db: Database.Database): number {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'notify_disk_low_gb'").get() as { value?: string } | undefined;
  const parsed = Number(row?.value);
  const gb = Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 10_000) : 10;
  return gb * 1024 * 1024 * 1024;
}

// ---------------------------------------------------------------------------
// Payload builders (pure, exported for tests)
// ---------------------------------------------------------------------------

export interface NotificationItem {
  title: string;
  /** Deep link into YouKeep, when public_url is set. */
  url?: string;
  detail?: string;
}

/** A fully built HTTP request, ready to send. */
export interface BuiltRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
}

/** ntfy: POST <server>/<topic> with Title and Click headers. */
export function buildNtfyRequest(target: NotificationTarget, title: string, message: string, clickUrl?: string): BuiltRequest {
  const server = (target.config.serverUrl ?? '').replace(/\/+$/, '');
  const topic = (target.config.topic ?? '').replace(/^\/+/, '');
  const headers: Record<string, string> = { Title: title };
  if (clickUrl) headers.Click = clickUrl;
  if (target.config.token) headers.Authorization = `Bearer ${target.config.token}`;
  return { url: `${server}/${topic}`, headers, body: message };
}

/** Discord webhook: JSON {content, embeds}. */
export function buildDiscordRequest(target: NotificationTarget, title: string, items: NotificationItem[]): BuiltRequest {
  const description = joinWithin(items.map((item) => (item.url ? `• [${item.title}](${item.url})` : `• ${item.title}`)), DISCORD_MAX_BYTES) || ' ';
  return {
    url: target.config.webhookUrl ?? '',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: title, embeds: [{ title: 'YouKeep', description }] }),
  };
}

/** Generic webhook: JSON {event, items[], at}; HMAC-SHA256 of the body when a secret is set. */
export function buildWebhookRequest(target: NotificationTarget, event: NotificationEvent, items: NotificationItem[], at: number): BuiltRequest {
  const body = JSON.stringify({ event, items, at });
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const secret = target.config.secret;
  if (secret) headers['X-YouKeep-Signature'] = signWebhookBody(body, secret);
  return { url: target.config.url ?? '', headers, body };
}

export function signWebhookBody(body: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(body).digest('hex');
}

/** The request a destination gets for one event batch. */
export function buildRequestFor(target: NotificationTarget, event: NotificationEvent, title: string, items: NotificationItem[], at: number): BuiltRequest | null {
  if (target.type === 'ntfy') return buildNtfyRequest(target, title, formatMessage(items), items.find((i) => i.url)?.url);
  if (target.type === 'discord') return buildDiscordRequest(target, title, items);
  return buildWebhookRequest(target, event, items, at);
}

function formatMessage(items: NotificationItem[]): string {
  return joinWithin(items.map((item) => (item.detail ? `${item.title} — ${item.detail}` : item.title)), NTFY_MAX_BYTES);
}

/** ntfy turns a message over 4096 bytes into an attachment, or refuses it. */
const NTFY_MAX_BYTES = 4000;
/** Discord refuses an embed description over 4096 characters. */
const DISCORD_MAX_BYTES = 4000;

/** Whole lines up to `maxBytes`, then how many were left out. */
function joinWithin(lines: string[], maxBytes: number): string {
  const kept: string[] = [];
  let used = 40; // room for the last line
  for (const line of lines) {
    used += Buffer.byteLength(line, 'utf8') + 1;
    if (used > maxBytes) break;
    kept.push(line);
  }
  if (kept.length < lines.length) kept.push(`…and ${lines.length - kept.length} more`);
  return kept.join('\n');
}

// ---------------------------------------------------------------------------
// Delivery: one attempt with a 10 s cap, then the spaced retries
// ---------------------------------------------------------------------------

export const DELIVERY_TIMEOUT_MS = 10_000;
/** After a failed attempt: 30 s, then 2 min, then 10 min. */
export const RETRY_DELAYS_MS = [30_000, 120_000, 600_000];

/** Only http(s): a self-hosted ntfy on the LAN is fine, anything else is not. */
export function isSendableUrl(value: string): boolean {
  try {
    const protocol = new URL(value).protocol;
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

/** The host only: a webhook's path or query is its secret, an ntfy topic too. */
function hostForLog(url: string): string {
  try { return new URL(url).host; } catch { return 'invalid address'; }
}

/** One delivery attempt. Never throws: the outcome comes back as a result. */
export async function deliverOnce(target: NotificationTarget, request: BuiltRequest): Promise<{ ok: boolean; status?: number; error?: string }> {
  if (!isSendableUrl(request.url)) return { ok: false, error: 'The destination address is not an http(s) URL.' };
  const secrets = (SECRET_CONFIG_FIELDS[target.type] ?? []).map((field) => target.config[field]);
  try {
    // redirect: 'manual' — a notification endpoint must never be bounced elsewhere.
    const res = await fetch(request.url, {
      method: 'POST',
      headers: request.headers,
      body: request.body,
      redirect: 'manual',
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
    });
    if (!res.ok) return { ok: false, status: res.status, error: `HTTP ${res.status}` };
    return { ok: true, status: res.status };
  } catch (err) {
    return { ok: false, error: describeErrorForLog(err, secrets) };
  }
}

/**
 * Sends one request in the background: the first attempt now, then up to three
 * retries at RETRY_DELAYS_MS. The timers are unref'd so they never hold the
 * process (or a test run) open, and nothing here is ever awaited by a caller.
 */
export function sendWithRetries(target: NotificationTarget, request: BuiltRequest, delaysMs: number[] = RETRY_DELAYS_MS): void {
  const attempt = async (remaining: number[]) => {
    const result = await deliverOnce(target, request);
    if (result.ok || remaining.length === 0) {
      if (!result.ok) console.error(`[notifications] "${target.name}" could not be reached (${hostForLog(request.url)}): ${result.error}`);
      return;
    }
    const timer = setTimeout(() => { void attempt(remaining.slice(1)); }, remaining[0]!);
    (timer as any).unref?.();
  };
  void attempt(delaysMs);
}

// ---------------------------------------------------------------------------
// Batching and rate limits (in memory, like the import queue's state)
// ---------------------------------------------------------------------------

/** new_video and download_failed wait for this window: one message per batch. */
export const BATCH_WINDOW_MS = 10 * 60 * 1000;
/** disk_low, ytdlp_broken and backup_failed: at most one message per day while it lasts. */
export const RATE_LIMITED_EVENTS: NotificationEvent[] = ['disk_low', 'ytdlp_broken', 'backup_failed'];
const RATE_LIMIT_MS = 24 * 60 * 60 * 1000;

interface BatchState {
  buffers: Map<NotificationEvent, NotificationItem[]>;
  timers: Map<NotificationEvent, ReturnType<typeof setTimeout>>;
  lastSentAt: Map<NotificationEvent, number>;
}

const G_NOTIFICATIONS = Symbol.for('YouKeep.notifications');
const _g = globalThis as any;
if (!(G_NOTIFICATIONS in _g)) {
  _g[G_NOTIFICATIONS] = { buffers: new Map(), timers: new Map(), lastSentAt: new Map() } satisfies BatchState;
}
const state: BatchState = _g[G_NOTIFICATIONS];

/** Test hook: forget every pending batch and rate-limit mark. */
export function resetNotificationState(): void {
  for (const timer of state.timers.values()) clearTimeout(timer);
  state.buffers.clear();
  state.timers.clear();
  state.lastSentAt.clear();
}

/**
 * Adds an item to its event's batch and makes sure the batch is flushed once.
 * `windowMs` exists for tests (0 flushes on the next turn of the loop).
 */
export function queueNotificationItem(event: NotificationEvent, item: NotificationItem, windowMs: number = BATCH_WINDOW_MS): void {
  if (RATE_LIMITED_EVENTS.includes(event)) {
    // A condition, not a list: every check reports it again (the queue looks at
    // the disk each turn), so only the latest state is kept, once a day.
    if (wasSentToday(event)) return;
    state.buffers.set(event, [item]);
  } else {
    const buffer = state.buffers.get(event) ?? [];
    buffer.push(item);
    state.buffers.set(event, buffer);
  }
  if (state.timers.has(event)) return; // the scheduled flush picks this one up too
  const timer = setTimeout(() => { void flushNotificationBatch(event); }, windowMs);
  (timer as any).unref?.();
  state.timers.set(event, timer);
}

function wasSentToday(event: NotificationEvent): boolean {
  return Date.now() - (state.lastSentAt.get(event) ?? 0) < RATE_LIMIT_MS;
}

/** The headline of one message: "1 new video", "The download disk is almost full". */
export function notificationTitle(event: NotificationEvent, count: number): string {
  switch (event) {
    case 'new_video': return `${count} new ${count === 1 ? 'video' : 'videos'}`;
    case 'download_failed': return `${count} failed ${count === 1 ? 'download' : 'downloads'}`;
    case 'disk_low': return 'The download disk is almost full';
    case 'ytdlp_broken': return 'yt-dlp is not working';
    case 'backup_failed': return 'The database backup failed';
    case 'archive_problem': return count === 1 ? 'A video needs attention' : `${count} videos need attention`;
  }
}

/** Sends what the batch holds to every subscribed destination, then clears it. */
export async function flushNotificationBatch(event: NotificationEvent): Promise<{ sent: number; items: number }> {
  const timer = state.timers.get(event);
  if (timer) { clearTimeout(timer); state.timers.delete(event); }
  const items = state.buffers.get(event) ?? [];
  state.buffers.set(event, []);
  if (items.length === 0) return { sent: 0, items: 0 };

  // Rate-limited events: at most one message per day while the condition lasts.
  const rateLimited = RATE_LIMITED_EVENTS.includes(event);
  if (rateLimited && wasSentToday(event)) return { sent: 0, items: items.length };

  const db = getDb();
  const targets = getEnabledTargetsFor(db, event);
  if (targets.length === 0) return { sent: 0, items: items.length };

  const title = notificationTitle(event, items.length);
  const at = Date.now();
  let sent = 0;
  for (const target of targets) {
    // Items carry their deep link already (added when queued, only when
    // public_url is set); the ntfy Click header uses the first one.
    const request = buildRequestFor(target, event, title, items, at);
    if (!request || !isSendableUrl(request.url)) continue;
    sendWithRetries(target, request);
    sent++;
  }
  // Only a message that left uses up the day: a destination added later still gets one.
  if (rateLimited && sent > 0) state.lastSentAt.set(event, Date.now());
  return { sent, items: items.length };
}

// ---------------------------------------------------------------------------
// Triggers — called from the downloaders and the scheduler; never throw
// ---------------------------------------------------------------------------

/** A download just completed (video, music track or podcast episode). */
export function notifyNewVideoCompleted(item: { title: string; kind: 'video' | 'music' | 'podcast'; id?: string }): void {
  try {
    queueNotificationItem('new_video', {
      title: item.title,
      ...(item.id ? { detail: item.kind } : {}),
      url: item.id && item.kind === 'video' ? videoLink(item.id) : undefined,
    });
  } catch (err) {
    console.error('[notifications] Could not queue the new-video notification:', err);
  }
}

/** A download failed for good, after its retries. */
export function notifyDownloadFailed(item: { title: string; error?: string }): void {
  try {
    queueNotificationItem('download_failed', { title: item.title, ...(item.error ? { detail: item.error.slice(0, 200) } : {}) });
  } catch (err) {
    console.error('[notifications] Could not queue the failure notification:', err);
  }
}

/** The download folder is under the configured free-space threshold. */
export function notifyDiskLow(freeBytes: number): void {
  try {
    const gb = (freeBytes / (1024 ** 3)).toFixed(1);
    queueNotificationItem('disk_low', { title: `Only ${gb} GB left on the download disk.` });
  } catch (err) {
    console.error('[notifications] Could not queue the disk notification:', err);
  }
}

/** The yt-dlp binary failed to update or to run. */
export function notifyYtdlpBroken(reason: string): void {
  try {
    queueNotificationItem('ytdlp_broken', { title: 'yt-dlp failed.', detail: reason.slice(0, 200) });
  } catch (err) {
    console.error('[notifications] Could not queue the yt-dlp notification:', err);
  }
}

/** The watch link of a video, or undefined when public_url is not set. */
export function videoLink(videoId: string): string | undefined {
  try {
    const publicUrl = getPublicUrl(getDb());
    return publicUrl ? `${publicUrl}/watch/${encodeURIComponent(videoId)}` : undefined;
  } catch {
    return undefined;
  }
}

/** The database could not be saved (dbBackup.ts). */
export function notifyBackupFailed(reason: string): void {
  try {
    queueNotificationItem('backup_failed', { title: 'The database was not saved.', detail: reason.slice(0, 200) });
  } catch (err) {
    console.error('[notifications] Could not queue the backup notification:', err);
  }
}

/** What a check of the archive found for the first time (archiveCheck.ts). */
export function notifyArchiveProblem(titles: string[], detail: string): void {
  try {
    for (const title of titles) queueNotificationItem('archive_problem', { title, detail });
  } catch (err) {
    console.error('[notifications] Could not queue the archive notification:', err);
  }
}
