import crypto from 'node:crypto';
import { getCookie, setCookie, type H3Event } from 'h3';
import { getCsrfSecret, isSecureRequest, safeEqual } from './auth';

/**
 * Marks a browser that already signed in to an account. It opens nothing by
 * itself: while someone else is guessing that account's password, the lock on
 * new devices (see rateLimit.ts) leaves this one alone. Bound to the password,
 * so changing it makes every earlier mark worthless.
 */
export const DEVICE_COOKIE_NAME = 'youkeep_device';
const DEVICE_COOKIE_SECONDS = 365 * 24 * 60 * 60;

interface Account { id: string; password_hash: string }

function mark(user: Account): string {
  return crypto.createHmac('sha256', getCsrfSecret()).update(`youkeep:device:${user.id}:${user.password_hash}`).digest('base64url');
}

export function rememberDevice(event: H3Event, user: Account): void {
  setCookie(event, DEVICE_COOKIE_NAME, mark(user), {
    httpOnly: true, secure: isSecureRequest(event), sameSite: 'lax', maxAge: DEVICE_COOKIE_SECONDS, path: '/api/auth',
  });
}

export function isRememberedDevice(event: H3Event, user: Account | null | undefined): boolean {
  return !!user && safeEqual(getCookie(event, DEVICE_COOKIE_NAME), mark(user));
}
