/**
 * The half-signed login token a TOTP-protected account gets instead of a
 * session: { userId, ip, exp }, base64url + "." + HMAC-SHA256 (key derived
 * from the server's csrf_secret). Valid five minutes, bound to the account and
 * the address that started the login.
 */

import crypto from 'crypto';
import { getDb } from './db';

export const TOTP_CHALLENGE_TTL_MS = 5 * 60 * 1000;

// The CSRF secret is read once per process and cached (auth.ts and totp.ts do
// the same): a fresh random key on every call would invalidate every challenge.
let cachedKeyMaterial: Buffer | null = null;

function challengeKey(): Buffer {
  if (cachedKeyMaterial) return cachedKeyMaterial;
  let material: Buffer | null = null;
  try {
    const row = getDb().prepare("SELECT value FROM settings WHERE key = 'csrf_secret'").get() as { value?: string } | undefined;
    if (row && /^[0-9a-f]{64}$/.test(row.value)) material = Buffer.from(row.value, 'hex');
  } catch {
    // No settings table (some tests): an in-memory key, like auth.ts does.
  }
  cachedKeyMaterial = crypto.createHash('sha256').update(material ?? crypto.randomBytes(32)).digest();
  return cachedKeyMaterial;
}

/** Forgets the cached key material, as a restart would (tests only). */
export function resetTotpChallengeCacheForTests(): void {
  cachedKeyMaterial = null;
}

export function createTotpChallenge(userId: string, ip: string | null): string {
  const payload = Buffer.from(JSON.stringify({ userId, ip: ip ?? null, exp: Date.now() + TOTP_CHALLENGE_TTL_MS })).toString('base64url');
  const signature = crypto.createHmac('sha256', challengeKey()).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

/** The account and address a challenge was issued to, or null when invalid/expired. */
export function verifyTotpChallenge(challenge: unknown): { userId: string; ip: string | null } | null {
  if (typeof challenge !== 'string') return null;
  const [payload, signature] = challenge.split('.');
  if (!payload || !signature) return null;
  const expected = crypto.createHmac('sha256', challengeKey()).update(payload).digest();
  let given: Buffer;
  try {
    given = Buffer.from(signature, 'base64url');
  } catch {
    return null;
  }
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (typeof parsed?.userId !== 'string' || typeof parsed?.exp !== 'number') return null;
    if (Date.now() > parsed.exp) return null; // five minutes, no more
    return { userId: parsed.userId, ip: typeof parsed.ip === 'string' ? parsed.ip : null };
  } catch {
    return null;
  }
}