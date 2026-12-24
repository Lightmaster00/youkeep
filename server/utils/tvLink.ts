import crypto from 'node:crypto';
import { TV_CODE_ALPHABET, formatTvCode, normalizeTvCode } from '../../shared/mobileApi';
import type { DeviceInfo } from './devices';

/*
 * Signing in a TV without typing a password with the remote (the "device
 * authorization" flow of RFC 8628, as YouTube or Netflix do it):
 *
 * 1. The TV asks for a link: it gets a short code to show (BCDF-GHJK) and a
 *    long secret to keep.
 * 2. Someone signed in with the YouKeep app on their phone scans the TV's QR
 *    code (or types the short code), sees the TV's name and says yes (or no).
 *    Only the mobile app can: the TV apps are free, the paid app connects them.
 * 3. The TV asks, every few seconds, with its secret; once approved it gets
 *    its own device token, like a phone.
 *
 * The short code alone gets nothing: it only names the link to approve. The
 * secret never leaves the TV. Ten minutes, one use, kept in memory only.
 */
export const TV_LINK_TTL_MS = 10 * 60 * 1000;
export const TV_POLL_SECONDS = 5;
const MAX_LINKS = 500;
const MAX_LINKS_PER_ADDRESS = 5;

interface TvLink {
  userCode: string;
  device: DeviceInfo;
  address: string;
  expiresAt: number;
  approvedBy?: string;
  denied?: boolean;
}

const links = new Map<string, TvLink>(); // by sha256 of the TV's secret
const hash = (secret: string) => crypto.createHash('sha256').update(secret).digest('hex');

function sweep(now: number) {
  for (const [key, link] of links) if (link.expiresAt <= now) links.delete(key);
}

function newUserCode(): string {
  for (;;) {
    const bytes = crypto.randomBytes(8);
    const code = [...bytes].map((b) => TV_CODE_ALPHABET[b % TV_CODE_ALPHABET.length]).join('');
    if (![...links.values()].some((l) => l.userCode === code)) return code;
  }
}

export type StartResult =
  | { ok: true; userCode: string; deviceCode: string; expiresAt: number; interval: number }
  | { ok: false; reason: 'busy' };

/** A new link for a TV; [address] is where the TV asks from (a few at a time each). */
export function startTvLink(device: DeviceInfo, address: string, now = Date.now()): StartResult {
  sweep(now);
  const fromHere = [...links.values()].filter((l) => l.address === address).length;
  if (links.size >= MAX_LINKS || fromHere >= MAX_LINKS_PER_ADDRESS) return { ok: false, reason: 'busy' };
  const deviceCode = crypto.randomBytes(32).toString('base64url');
  const userCode = newUserCode();
  const expiresAt = now + TV_LINK_TTL_MS;
  links.set(hash(deviceCode), { userCode, device, address, expiresAt });
  return { ok: true, userCode: formatTvCode(userCode), deviceCode, expiresAt, interval: TV_POLL_SECONDS };
}

function byUserCode(value: unknown, now: number): TvLink | undefined {
  const code = normalizeTvCode(value);
  if (!code) return undefined;
  sweep(now);
  return [...links.values()].find((l) => l.userCode === code && !l.approvedBy && !l.denied);
}

/** What the /tv page shows before the yes: which TV asks. */
export function describeTvLink(value: unknown, now = Date.now()): { device: DeviceInfo; expiresAt: number } | null {
  const link = byUserCode(value, now);
  return link ? { device: link.device, expiresAt: link.expiresAt } : null;
}

/** Yes (for this account) or no. False when the code is unknown, expired or already answered. */
export function answerTvLink(value: unknown, userId: string, approve: boolean, now = Date.now()): boolean {
  const link = byUserCode(value, now);
  if (!link) return false;
  if (approve) link.approvedBy = userId;
  else link.denied = true;
  return true;
}

export type PollResult =
  | { state: 'pending' }
  | { state: 'gone' }
  | { state: 'approved'; userId: string; device: DeviceInfo };

/** The TV's question. An approved link is used up by the answer that carries it. */
export function pollTvLink(deviceCode: unknown, now = Date.now()): PollResult {
  if (typeof deviceCode !== 'string' || deviceCode.length > 100) return { state: 'gone' };
  sweep(now);
  const key = hash(deviceCode);
  const link = links.get(key);
  if (!link || link.denied) {
    links.delete(key);
    return { state: 'gone' };
  }
  if (!link.approvedBy) return { state: 'pending' };
  links.delete(key);
  return { state: 'approved', userId: link.approvedBy, device: link.device };
}

/** For tests. */
export function clearTvLinks() {
  links.clear();
}
