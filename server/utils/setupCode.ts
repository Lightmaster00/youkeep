import crypto from 'node:crypto';
import { safeEqual } from './auth';

/**
 * A fresh install has no account yet, and whoever creates the first one owns
 * it. From the internet, that takes a code only the server's log shows; from
 * the local network, nothing.
 */
let code: string | null = null;

export function getSetupCode(): string {
  if (!code) {
    code = crypto.randomBytes(5).toString('hex').toUpperCase();
    console.log(`YouKeep: setup code, asked when the first account is created from outside the local network: ${code}`);
  }
  return code;
}

export function isSetupCode(value: unknown): boolean {
  return typeof value === 'string' && safeEqual(value.replace(/[\s-]/g, '').toUpperCase(), getSetupCode());
}
