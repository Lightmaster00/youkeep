/**
 * What the mobile app may rely on. `API_VERSION` goes up when something it
 * uses changes or disappears; an addition only adds a name to API_FEATURES.
 * The app refuses a server older than it needs, and hides what is not listed.
 * Described in docs/MOBILE_API.md.
 */
export const API_VERSION = 1;
export const API_FEATURES = ['deviceLogin', 'devicePairing', 'tvLink', 'mediaLinks', 'tvLinkApp'] as const;

export const DEVICE_PLATFORMS = ['android', 'ios', 'android-tv', 'apple-tv', 'samsung-tv', 'lg-tv'] as const;
export type DevicePlatform = typeof DEVICE_PLATFORMS[number];

/** A connected phone, as the account page lists it. */
export interface ConnectedDevice {
  id: string;
  name: string;
  platform: DevicePlatform | null;
  createdAt: number;
  lastUsedAt: number | null;
}

/** The link in the QR code the site shows; the app reads both parts from it. */
export function pairingLink(server: string, code: string): string {
  return `youkeep://pair?server=${encodeURIComponent(server)}&code=${encodeURIComponent(code)}`;
}

/** Opens the mobile app on the question "connect this TV?" (the TV's QR code leads to /tv?code=, which offers it). */
export function tvAppLink(server: string, code: string): string {
  return `youkeep://tv?server=${encodeURIComponent(server)}&code=${encodeURIComponent(code)}`;
}

/** TVs show a short code; someone signed in types or scans it on the site's /tv page. */
export const TV_CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ23456789';

/** `bcdf-ghjk`, `BCDFGHJK` and `BCDF GHJK` are the same code. */
export function normalizeTvCode(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 20) return null;
  const code = value.toUpperCase().replace(/[\s-]/g, '');
  return code.length === 8 && [...code].every((c) => TV_CODE_ALPHABET.includes(c)) ? code : null;
}

export function formatTvCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/** What the account page shows for a platform. */
export function platformLabel(platform: DevicePlatform | null): string {
  switch (platform) {
    case 'ios': return 'iPhone';
    case 'android-tv': return 'Android TV';
    case 'apple-tv': return 'Apple TV';
    case 'samsung-tv': return 'Samsung TV';
    case 'lg-tv': return 'LG TV';
    default: return 'Android';
  }
}
