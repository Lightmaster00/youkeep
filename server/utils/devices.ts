import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { createError, getCookie, type H3Event } from 'h3';
import { DEVICE_PLATFORMS, type ConnectedDevice, type DevicePlatform } from '../../shared/mobileApi';
import { createApiToken } from './apiTokens';
import { SESSION_COOKIE_NAME } from './auth';
import { badRequest } from './validation';

/**
 * Phones connected with the mobile app. Each has its own token (an api_tokens
 * row of kind 'device'), which ends after 90 days unused. It acts for its
 * owner everywhere but in administration, passwords and other credentials.
 */
export const DEVICE_IDLE_MS = 90 * 24 * 60 * 60 * 1000;
export const MAX_DEVICES_PER_USER = 20;

export interface DeviceInfo { name: string; platform: DevicePlatform }

/** The `device` of a sign-in request; undefined when a browser signs in. */
export function readDeviceInfo(value: unknown): DeviceInfo | undefined {
  if (value === undefined) return undefined;
  const { name, platform } = (value ?? {}) as Record<string, unknown>;
  const clean = typeof name === 'string' ? name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 60) : '';
  if (!clean || !DEVICE_PLATFORMS.includes(platform as DevicePlatform)) badRequest(`device needs a name and a platform (${DEVICE_PLATFORMS.join(' or ')}).`);
  return { name: clean, platform: platform as DevicePlatform };
}

/**
 * The `device` of a sign-in with a password or the site's QR code: phones
 * only. TVs sign in with a code that the mobile app approves (tv/start).
 */
export function readPhoneInfo(value: unknown): DeviceInfo | undefined {
  const device = readDeviceInfo(value);
  if (device && !PHONE_PLATFORMS.includes(device.platform)) {
    throw createError({ statusCode: 403, statusMessage: TV_APP_ONLY_MESSAGE });
  }
  return device;
}

/** Connects a phone and returns its token, shown to it only once. The longest unused phones make room past the limit. */
export function connectDevice(db: Database.Database, userId: string, device: DeviceInfo): { id: string; token: string } {
  return db.transaction(() => {
    const created = createApiToken(userId, device.name, { scope: 'full', expiresAt: Date.now() + DEVICE_IDLE_MS, kind: 'device', platform: device.platform });
    db.prepare(`
      DELETE FROM api_tokens WHERE user_id = ? AND kind = 'device' AND id != ? AND id NOT IN (
        SELECT id FROM api_tokens WHERE user_id = ? AND kind = 'device' AND id != ? ORDER BY COALESCE(last_used_at, created_at) DESC LIMIT ?
      )
    `).run(userId, created.id, userId, created.id, MAX_DEVICES_PER_USER - 1);
    return created;
  })();
}

export function listDevices(db: Database.Database, userId: string): ConnectedDevice[] {
  return db.prepare(`
    SELECT id, label AS name, platform, created_at AS createdAt, last_used_at AS lastUsedAt FROM api_tokens
    WHERE user_id = ? AND kind = 'device' AND expires_at > ? ORDER BY COALESCE(last_used_at, created_at) DESC
  `).all(userId, Date.now()) as ConnectedDevice[];
}

export function removeDevice(db: Database.Database, userId: string, id: string): string | null {
  const row = db.prepare("DELETE FROM api_tokens WHERE id = ? AND user_id = ? AND kind = 'device' RETURNING label").get(id, userId) as { label: string } | undefined;
  return row?.label ?? null;
}

/** An account that still has something to do on the site first cannot connect a phone. */
export function assertReadyForDevice(user: { mustChangePassword: boolean; totpSetupRequired: boolean }): void {
  const reason = user.mustChangePassword ? 'passwordChange' : user.totpSetupRequired ? 'twoFactorSetup' : null;
  if (!reason) return;
  throw createError({
    statusCode: 403,
    statusMessage: reason === 'passwordChange'
      ? 'Sign in on the YouKeep site first, to choose your own password.'
      : 'Sign in on the YouKeep site first, to set up two-factor authentication.',
    data: { reason },
  });
}

/** A session must have proved a two-factor code within this long to hand out a token. */
const TOTP_FRESH_WINDOW_MS = 10 * 60 * 1000;

/** Two-factor on: new credentials only from a session that proved a code less than ten minutes ago. */
export function assertFreshTwoFactor(db: Database.Database, event: H3Event, message: string): void {
  const gate = db.prepare(`
    SELECT u.totp_enabled, s.totp_verified_at
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.id = ?
  `).get(getCookie(event, SESSION_COOKIE_NAME)) as { totp_enabled?: number; totp_verified_at?: number | null } | undefined;
  if (gate?.totp_enabled === 1 && (!gate.totp_verified_at || Date.now() - gate.totp_verified_at > TOTP_FRESH_WINDOW_MS)) {
    throw createError({ statusCode: 403, statusMessage: message });
  }
}

// --- QR code pairing -----------------------------------------------------------
// The site shows a code to someone already signed in; the phone trades it for
// its token. One use, five minutes, one at a time per account, never stored.
export const PAIRING_TTL_MS = 5 * 60 * 1000;
const pairings = new Map<string, { hash: string; expiresAt: number }>();
const hashCode = (code: string) => crypto.createHash('sha256').update(code).digest('hex');

export function startPairing(userId: string, now = Date.now()): { code: string; expiresAt: number } {
  for (const [id, p] of pairings) if (p.expiresAt <= now) pairings.delete(id);
  const code = crypto.randomBytes(24).toString('base64url');
  const expiresAt = now + PAIRING_TTL_MS;
  pairings.set(userId, { hash: hashCode(code), expiresAt });
  return { code, expiresAt };
}

/** The account a code was made for; the code is used up. */
export function redeemPairing(code: unknown, now = Date.now()): string | null {
  if (typeof code !== 'string' || code.length > 100) return null;
  const hash = hashCode(code);
  for (const [userId, p] of pairings) {
    if (p.hash !== hash) continue;
    pairings.delete(userId);
    return p.expiresAt > now ? userId : null;
  }
  return null;
}

// --- "Site and app only" ---------------------------------------------------------
const APP_ONLY = 'api_app_only';

/** API tokens made by hand stop working: only the site and connected phones use the API. */
export function isAppOnly(db: Database.Database): boolean {
  return (db.prepare('SELECT value FROM settings WHERE key = ?').get(APP_ONLY) as { value: string } | undefined)?.value === '1';
}

export function setAppOnly(db: Database.Database, on: boolean): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(APP_ONLY, on ? '1' : '0');
}

/** Phones: the devices with the mobile app, the only ones that can connect a TV. */
export const PHONE_PLATFORMS: readonly DevicePlatform[] = ['android', 'ios'];
export const TV_APP_ONLY_MESSAGE = 'TVs connect with the YouKeep app on your phone: open it and scan the QR code shown on the TV.';

/** Only the mobile app on a phone may answer a TV: not the site, an API token or another TV. */
export function assertPhone(db: Database.Database, user: { deviceId?: string }): void {
  const row = user.deviceId
    ? db.prepare("SELECT platform FROM api_tokens WHERE id = ? AND kind = 'device'").get(user.deviceId) as { platform: string | null } | undefined
    : undefined;
  // Phones connected before platforms were recorded were all Android ones.
  const platform = row ? (row.platform ?? 'android') : null;
  if (!platform || !PHONE_PLATFORMS.includes(platform as DevicePlatform)) {
    throw createError({ statusCode: 403, statusMessage: TV_APP_ONLY_MESSAGE });
  }
}
