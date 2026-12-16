/**
 * Time-based one-time passwords (RFC 6238), with nothing but node:crypto:
 * SHA-1, six digits, a 30 s step and a ±1 step tolerance. The secret is a
 * 160-bit random value in base32; it is stored encrypted (AES-256-GCM) with a
 * key derived from the server's csrf_secret, so a database leak alone does not
 * expose any account's second factor.
 */

import crypto from 'crypto';
import { getDb } from './db';
import { hashPassword } from './auth';

export const TOTP_DIGITS = 6;
export const TOTP_PERIOD_SECONDS = 30;
/** One step of slack on each side: a code stays valid for ~90 s in all. */
export const TOTP_TOLERANCE_STEPS = 1;
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** A fresh 160-bit secret, base32 (no padding). */
export function generateTotpSecret(): string {
  return base32Encode(crypto.randomBytes(20));
}

export function base32Encode(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(secret: string): Buffer {
  const clean = secret.replace(/=+$/g, '').replace(/\s/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const index = BASE32_ALPHABET.indexOf(ch);
    if (index < 0) throw new Error('Invalid base32 secret.');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** The six-digit code for one step of the timeline. */
export function totpAt(secretBase32: string, timeMs: number): string {
  const counter = Math.floor(timeMs / 1000 / TOTP_PERIOD_SECONDS);
  const key = base32Decode(secretBase32);
  const buffer = Buffer.alloc(8);
  buffer.writeUInt32BE(Math.floor(counter / 2 ** 32), 0);
  buffer.writeUInt32BE(counter >>> 0, 4);
  const hmac = crypto.createHmac('sha1', key).update(buffer).digest();
  // Dynamic truncation (RFC 4226 §5.3).
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const code = ((hmac[offset]! & 0x7f) << 24 | hmac[offset + 1]! << 16 | hmac[offset + 2]! << 8 | hmac[offset + 3]!) % 10 ** TOTP_DIGITS;
  return String(code).padStart(TOTP_DIGITS, '0');
}

export interface TotpVerification {
  ok: boolean;
  /** The step whose code matched (for the replay guard); null when nothing did. */
  step?: number | null;
}

/**
 * Checks a submitted code against the ±1 step window. Constant-time per
 * candidate; the caller applies the replay rule with the returned step.
 */
export function verifyTotp(secretBase32: string, code: unknown, now = Date.now()): TotpVerification {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return { ok: false, step: null };
  const currentStep = Math.floor(now / 1000 / TOTP_PERIOD_SECONDS);
  for (let step = currentStep - TOTP_TOLERANCE_STEPS; step <= currentStep + TOTP_TOLERANCE_STEPS; step++) {
    const expected = totpAt(secretBase32, step * TOTP_PERIOD_SECONDS * 1000);
    if (expected.length === code.length && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(code))) {
      return { ok: true, step };
    }
  }
  return { ok: false, step: null };
}

/** The otpauth:// URI an authenticator app reads from the QR code. */
export function otpauthUrl(username: string, secretBase32: string, issuer = 'YouKeep'): string {
  const label = `${issuer}:${username}`;
  return `otpauth://totp/${encodeURIComponent(label)}?secret=${secretBase32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_PERIOD_SECONDS}`;
}

// ---------------------------------------------------------------------------
// The secret at rest: AES-256-GCM, key derived from the server's csrf_secret
// ---------------------------------------------------------------------------

// The CSRF secret is read once per process and cached (auth.ts does the same):
// a fresh random key on every call would make stored secrets undecryptable.
let cachedKeyMaterial: Buffer | null = null;

/** The same stored server secret the CSRF tokens are signed with. */
function serverKeyMaterial(): Buffer {
  if (cachedKeyMaterial) return cachedKeyMaterial;
  try {
    const row = getDb().prepare("SELECT value FROM settings WHERE key = 'csrf_secret'").get() as { value?: string } | undefined;
    if (row && /^[0-9a-f]{64}$/.test(row.value)) {
      cachedKeyMaterial = Buffer.from(row.value, 'hex');
      return cachedKeyMaterial;
    }
  } catch {
    // No settings table (some tests): fall through to an in-memory key.
  }
  cachedKeyMaterial = crypto.randomBytes(32);
  return cachedKeyMaterial;
}

/** Forgets the cached key material, as a restart would (tests only). */
export function resetTotpKeyCacheForTests(): void {
  cachedKeyMaterial = null;
}

function encryptionKey(): Buffer {
  return crypto.createHash('sha256').update(serverKeyMaterial()).digest(); // 32 bytes = AES-256
}

/** "v1:" + base64(iv + tag + ciphertext), the stored form of a secret. */
export function encryptTotpSecret(plainBase32: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plainBase32, 'utf8'), cipher.final()]);
  return `v1:${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptTotpSecret(stored: string): string | null {
  const parts = stored.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') return null;
  try {
    const iv = Buffer.from(parts[1]!, 'base64');
    const tag = Buffer.from(parts[2]!, 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(Buffer.from(parts[3]!, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    // A wrong key or a tampered row: the account simply has no usable secret.
    return null;
  }
}

// ---------------------------------------------------------------------------
// Recovery codes: ten single-use codes, stored bcrypt-hashed
// ---------------------------------------------------------------------------

export const RECOVERY_CODE_COUNT = 10;

/** Ten fresh recovery codes (the plaintext exists only once, at generation). */
export function generateRecoveryCodes(): string[] {
  const codes: string[] = [];
  while (codes.length < RECOVERY_CODE_COUNT) {
    let code = '';
    for (const byte of crypto.randomBytes(RECOVERY_CODE_COUNT)) code += BASE32_ALPHABET[byte % 32];
    if (!codes.includes(code)) codes.push(code);
  }
  return codes;
}

/** The stored form of a recovery code: its bcrypt hash. */
export async function hashRecoveryCode(code: string): Promise<string> {
  return hashPassword(normalizeRecoveryCode(code));
}

/** Codes are matched ignoring case and the dash separator. */
export function normalizeRecoveryCode(code: string): string {
  return code.replace(/-/g, '').toUpperCase();
}