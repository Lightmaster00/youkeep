import { describe, it, expect, beforeEach } from 'vitest';
import crypto from 'crypto';
import {
  generateTotpSecret, totpAt, verifyTotp, otpauthUrl, base32Encode, base32Decode,
  encryptTotpSecret, decryptTotpSecret, generateRecoveryCodes, normalizeRecoveryCode, RECOVERY_CODE_COUNT,
  resetTotpKeyCacheForTests,
} from '../../server/utils/totp';
import { createTestDb } from '../helpers/testDb';

// The encryption key is cached per process (like the CSRF secret): each test
// starts from a clean slate so a fresh database gets its own key.
beforeEach(() => {
  const db = createTestDb();
  (globalThis as any).getDb = () => db;
  resetTotpKeyCacheForTests();
});

// The RFC 6238 test secret: the ASCII string "12345678901234567890".
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890', 'ascii'));

describe('RFC 6238 (annex B / RFC 4226 appendix D vectors)', () => {
  // The published eight-digit codes, truncated to the six digits YouKeep uses.
  const vectors: Array<[timeSeconds: number, code8: string]> = [
    [59, '94287082'],
    [1111111109, '07081804'],
    [1111111111, '14050471'],
    [1234567890, '89005924'],
    [2000000000, '69279037'],
  ];

  it('matches the published codes for every vector time', () => {
    for (const [seconds, code8] of vectors) {
      expect(totpAt(RFC_SECRET, seconds * 1000), `t=${seconds}s`).toBe(code8.slice(-6));
    }
  });

  it('handles the counter beyond 2^32 (the last vector)', () => {
    // t = 20000000000 s is far past a 32-bit counter; the code must still match.
    expect(totpAt(RFC_SECRET, 20_000_000_000 * 1000)).toBe('65353130'.slice(-6));
  });

  it('generates six-digit codes and a 160-bit base32 secret', () => {
    const secret = generateTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/); // 20 bytes in base32, no padding
    expect(base32Decode(secret)).toHaveLength(20);
    for (let i = 0; i < 50; i++) {
      expect(totpAt(secret, Date.now())).toMatch(/^\d{6}$/);
    }
  });

  it('accepts a code within ±1 step and refuses anything else', () => {
    const secret = generateTotpSecret();
    const now = 1_700_000_000_000;
    const current = totpAt(secret, now);
    expect(verifyTotp(secret, current, now).ok).toBe(true);

    // One step earlier and later still verify (the window is ~90 s wide).
    const prev = totpAt(secret, now - 30_000);
    const next = totpAt(secret, now + 30_000);
    expect(verifyTotp(secret, prev, now).ok).toBe(true);
    expect(verifyTotp(secret, next, now).ok).toBe(true);

    // Two steps away: out of the window.
    const far = totpAt(secret, now - 60_000);
    expect(verifyTotp(secret, far, now).ok).toBe(false);

    for (const bad of ['', '12345', '1234567', 'abcdef', null, undefined, 123456]) {
      expect(verifyTotp(secret, bad, now).ok, String(bad)).toBe(false);
    }
  });

  it('builds the otpauth:// URI an authenticator app reads', () => {
    const url = otpauthUrl('alice', 'JBSWY3DPEHPK3PXP');
    expect(url.startsWith('otpauth://totp/YouKeep%3Aalice?')).toBe(true);
    expect(url).toContain('secret=JBSWY3DPEHPK3PXP');
    expect(url).toContain('issuer=YouKeep');
  });
});

describe('the secret at rest', () => {
  it('round-trips through AES-256-GCM and refuses tampering', () => {
    const secret = generateTotpSecret();
    const stored = encryptTotpSecret(secret);
    expect(stored).not.toContain(secret); // the plaintext is nowhere in it
    expect(decryptTotpSecret(stored)).toBe(secret);

    // One flipped bit breaks the authentication tag.
    const parts = stored.split(':');
    const encrypted = Buffer.from(parts[3]!, 'base64');
    encrypted[0]! ^= 1;
    const tampered = [...parts.slice(0, 3), encrypted.toString('base64')].join(':');
    expect(decryptTotpSecret(tampered)).toBeNull();
    expect(decryptTotpSecret('garbage')).toBeNull();
  });
});

describe('recovery codes', () => {
  it('generates ten distinct single-use-shaped codes', () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(RECOVERY_CODE_COUNT);
    expect(new Set(codes).size).toBe(RECOVERY_CODE_COUNT);
    for (const code of codes) expect(code).toMatch(/^[A-Z2-7]{10}$/);
  });

  it('normalizes case and separators for matching', () => {
    expect(normalizeRecoveryCode('ab-cd-ef')).toBe('ABCDEF');
  });
});