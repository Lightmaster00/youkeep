/**
 * What the mobile app may rely on. `API_VERSION` goes up when something it
 * uses changes or disappears; an addition only adds a name to API_FEATURES.
 * The app refuses a server older than it needs, and hides what is not listed.
 * Described in docs/MOBILE_API.md.
 */
export const API_VERSION = 1;
export const API_FEATURES = ['deviceLogin', 'devicePairing'] as const;

export const DEVICE_PLATFORMS = ['android', 'ios'] as const;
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
