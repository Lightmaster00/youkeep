import crypto from 'node:crypto';
import { getQuery, type H3Event } from 'h3';
import { getCsrfSecret, safeEqual, type UserSession } from './auth';
import { getUserFromDeviceTokenId } from './apiTokens';

/*
 * Signed media links, for players that cannot send the device's token: the
 * <video> of a TV web app (Samsung, LG), a cast receiver. A link opens one
 * file, for reading, for a few hours, as the device that asked for it, and
 * stops working as soon as that device is disconnected from the site.
 *
 *   /downloads/Benchlab/benchlab001.mp4?yk_media=<device token id>.<expiry>.<signature>
 */
export const MEDIA_LINK_TTL_MS = 6 * 60 * 60 * 1000;
export const MEDIA_LINK_PARAM = 'yk_media';
const MAX_PATH = 500;

/** The file part of an address, the same however a player encodes it. */
export function mediaPathKey(path: string): string {
  const bare = path.split('?')[0]!.split('#')[0]!;
  try {
    return decodeURIComponent(bare);
  } catch {
    return bare;
  }
}

export function isMediaPath(path: string): boolean {
  return /^\/downloads(-music|-podcasts|-dearrow)?\//.test(path) && path.length <= MAX_PATH && !mediaPathKey(path).includes('..');
}

function signature(tokenId: string, expiresAt: number, path: string): string {
  return crypto.createHmac('sha256', getCsrfSecret()).update(`youkeep:media:${tokenId}:${expiresAt}:${mediaPathKey(path)}`).digest('base64url');
}

/** The link to a file for this device; the path's own query (?w=320) is kept. */
export function signMediaPath(deviceId: string, path: string, now = Date.now()): { url: string; expiresAt: number } {
  const expiresAt = now + MEDIA_LINK_TTL_MS;
  const value = `${deviceId}.${expiresAt}.${signature(deviceId, expiresAt, path)}`;
  return { url: `${path}${path.includes('?') ? '&' : '?'}${MEDIA_LINK_PARAM}=${value}`, expiresAt };
}

/** The account a signed link speaks for, when the request is a read of that very file. */
export function getUserFromMediaLink(event: H3Event, now = Date.now()): UserSession | null {
  const method = (event.method ?? event.node?.req?.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return null;
  const path = event.path ?? '';
  if (!isMediaPath(path)) return null;
  const raw = getQuery(event)[MEDIA_LINK_PARAM];
  if (typeof raw !== 'string' || raw.length > 200) return null;
  const [tokenId, expiry, sig] = raw.split('.');
  const expiresAt = Number(expiry);
  if (!tokenId || !sig || !Number.isFinite(expiresAt) || expiresAt <= now || expiresAt > now + MEDIA_LINK_TTL_MS + 60_000) return null;
  if (!safeEqual(sig, signature(tokenId, expiresAt, path))) return null;
  return getUserFromDeviceTokenId(tokenId);
}
