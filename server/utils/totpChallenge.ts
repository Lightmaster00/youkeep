/**
 * The half-signed login token a TOTP-protected account gets instead of a
 * session: { userId, ip, exp }, base64url + "." + HMAC-SHA256 (key derived
 * from the server's csrf_secret). Valid five minutes, bound to the account and
 * the address that started the login.
 */

import crypto from 'crypto';
import { getCsrfSecret, resetCsrfSecretCacheForTests } from './auth';

export const TOTP_CHALLENGE_TTL_MS = 5 * 60 * 1000;

// The label keeps this key distinct from the CSRF and secret-encryption keys.
function challengeKey(): Buffer {
  return crypto.createHmac('sha256', getCsrfSecret()).update('youkeep:totp-challenge').digest();
}

/** Forgets the cached server secret, as a restart would (tests only). */
export function resetTotpChallengeCacheForTests(): void {
  resetCsrfSecretCacheForTests();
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
