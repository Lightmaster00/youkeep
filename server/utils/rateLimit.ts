import { addressKey } from './clientAddress';

// Simple in-memory rate limiter for login attempts. Good enough for a
// single-process self-hosted deployment; not shared across multiple instances.
//
// Three limits apply to every login:
// - per ip:username: 5 failures lock that pair (stops guessing one account);
// - per ip: 30 failures across any usernames lock the address (stops
//   spraying one password over many usernames);
// - per username: 25 failures from any addresses lock the account for devices
//   it does not know (stops many addresses guessing one account). Its owner
//   still gets in from a device or address already used.
// An IPv6 address counts as its /64, all of which belongs to one client.
export const MAX_ATTEMPTS = 5;
export const MAX_ATTEMPTS_PER_IP = 30;
export const MAX_ATTEMPTS_PER_ACCOUNT = 25;
const WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const LOCKOUT_MS = 15 * 60 * 1000;
// Bounded memory: past this many tracked keys the oldest ones are dropped.
export const MAX_TRACKED_KEYS = 10_000;
const CLEANUP_INTERVAL_MS = 60 * 1000;

interface AttemptRecord {
  count: number;
  firstAttemptAt: number;
  lockedUntil?: number;
}

// A Map iterates in insertion order, so its first key is the oldest one.
const attempts = new Map<string, AttemptRecord>();
let lastCleanupAt = 0;

function isExpired(record: AttemptRecord, now: number): boolean {
  return (record.lockedUntil ?? 0) < now && (record.firstAttemptAt + WINDOW_MS) < now;
}

// Full sweeps run at most once a minute; between sweeps the size cap keeps
// the map bounded.
function cleanupStale(now: number) {
  if (now - lastCleanupAt < CLEANUP_INTERVAL_MS) return;
  lastCleanupAt = now;
  for (const [key, record] of attempts) {
    if (isExpired(record, now)) attempts.delete(key);
  }
}

function evictOldest() {
  while (attempts.size >= MAX_TRACKED_KEYS) {
    const oldest = attempts.keys().next().value;
    if (oldest === undefined) return;
    attempts.delete(oldest);
  }
}

export function isLoginLocked(key: string): { locked: boolean; retryAfterMs?: number } {
  const now = Date.now();
  const record = attempts.get(key);
  if (record?.lockedUntil && record.lockedUntil > now) {
    return { locked: true, retryAfterMs: record.lockedUntil - now };
  }
  return { locked: false };
}

export function recordFailedLogin(key: string, maxAttempts = MAX_ATTEMPTS): void {
  const now = Date.now();
  cleanupStale(now);

  const record = attempts.get(key);
  if (!record || (now - record.firstAttemptAt) > WINDOW_MS) {
    if (record) attempts.delete(key);
    evictOldest();
    const fresh: AttemptRecord = { count: 1, firstAttemptAt: now };
    if (maxAttempts <= 1) fresh.lockedUntil = now + LOCKOUT_MS;
    attempts.set(key, fresh);
    return;
  }

  record.count += 1;
  if (record.count >= maxAttempts) {
    record.lockedUntil = now + LOCKOUT_MS;
  }
}

export function clearLoginAttempts(key: string): void {
  attempts.delete(key);
}

export function trackedLoginKeys(): number {
  return attempts.size;
}

/** Forgets every recorded attempt (tests only). */
export function resetAllLoginAttempts(): void {
  attempts.clear();
  lastCleanupAt = 0;
}

// --- Login-specific keys -----------------------------------------------------

export function loginUserKey(ip: string, username: string): string {
  return `login:${addressKey(ip)}:${username.toLowerCase()}`;
}

export function loginIpKey(ip: string): string {
  return `login-ip:${addressKey(ip)}`;
}

export function loginAccountKey(username: string): string {
  return `login-account:${username.toLowerCase()}`;
}

/**
 * Lock state for a login attempt: the ip:username pair, the whole address, or
 * the account when many addresses guess it and this device is not a known one.
 */
export function loginLockStatus(ip: string, username: string, knownDevice = false): { locked: boolean; retryAfterMs?: number } {
  const byIp = isLoginLocked(loginIpKey(ip));
  if (byIp.locked) return byIp;
  const byPair = isLoginLocked(loginUserKey(ip, username));
  return byPair.locked || knownDevice ? byPair : isLoginLocked(loginAccountKey(username));
}

export function recordFailedLoginAttempt(ip: string, username: string): void {
  recordFailedLogin(loginUserKey(ip, username), MAX_ATTEMPTS);
  recordFailedLogin(loginIpKey(ip), MAX_ATTEMPTS_PER_IP);
  recordFailedLogin(loginAccountKey(username), MAX_ATTEMPTS_PER_ACCOUNT);
}

// A success only clears the pair: the per-address counter keeps counting so
// an attacker cannot reset it by logging into their own account in between.
export function clearLoginAttemptsFor(ip: string, username: string): void {
  clearLoginAttempts(loginUserKey(ip, username));
}

// --- Second-factor keys --------------------------------------------------------
// Counted per account whatever the address: whoever gets this far already has
// the password, so changing address must not buy more guesses.
export const MAX_TOTP_ATTEMPTS = 10;

function totpUserKey(userId: string): string {
  return `totp:${userId}`;
}

/** Lock state for a code attempt: the account, the ip:username pair or the address. */
export function totpLockStatus(ip: string, username: string, userId: string): { locked: boolean; retryAfterMs?: number } {
  const byUser = isLoginLocked(totpUserKey(userId));
  // Past the password: the account-wide lock on guessing it no longer applies.
  return byUser.locked ? byUser : loginLockStatus(ip, username, true);
}

export function recordFailedTotpAttempt(ip: string, username: string, userId: string): void {
  recordFailedLogin(totpUserKey(userId), MAX_TOTP_ATTEMPTS);
  recordFailedLoginAttempt(ip, username);
}

export function clearTotpAttemptsFor(ip: string, username: string, userId: string): void {
  clearLoginAttempts(totpUserKey(userId));
  clearLoginAttemptsFor(ip, username);
}

// --- Password asked again while signed in --------------------------------------
// A stolen session must not be enough to guess the password behind it.
export function passwordCheckKey(userId: string): string {
  return `password-change:${userId}`;
}

// --- QR code pairing -----------------------------------------------------------
export function pairingIpKey(ip: string): string {
  return `pair-ip:${addressKey(ip)}`;
}

// --- Generic per-key action limiter ------------------------------------------
// Sliding window of timestamps per key, e.g. "20 video reports per user per hour".

const actionLog = new Map<string, number[]>();

/** Records one action for `key`; false (nothing recorded) when `max` per `windowMs` is already reached. */
export function consumeRateLimit(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  const recent = (actionLog.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= max) {
    actionLog.set(key, recent);
    return false;
  }
  recent.push(now);
  actionLog.delete(key);
  if (actionLog.size >= MAX_TRACKED_KEYS) {
    const oldest = actionLog.keys().next().value;
    if (oldest !== undefined) actionLog.delete(oldest);
  }
  actionLog.set(key, recent);
  return true;
}

/** Forgets every login attempt and action (tests only). */
export function resetAllRateLimits(): void {
  resetAllLoginAttempts();
  actionLog.clear();
}
