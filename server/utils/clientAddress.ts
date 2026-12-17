import { isIP, isIPv6 } from 'node:net';
import { getHeader, type H3Event } from 'h3';
import { classifyAddress } from './safeUrl';
import { getClientIp, trustedProxyHops } from './trustProxy';

/** `::ffff:192.0.2.1` (an IPv4 client on a dual-stack socket) as `192.0.2.1`; no zone id. */
export function plainAddress(ip: string): string {
  const bare = ip.trim().split('%')[0]!;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(bare);
  return mapped ? mapped[1]! : bare;
}

/**
 * The name limits are counted under. An IPv6 customer gets a /64 at least
 * (2^64 addresses), so the whole /64 counts as one client.
 */
export function addressKey(ip: string): string {
  const plain = plainAddress(ip);
  if (!isIPv6(plain)) return plain;
  const [head = '', tail] = plain.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

/** A proxy sits in front of YouKeep but TRUST_PROXY is not set: the visitor's address is unknown. */
export function isProxyUntrusted(event: H3Event): boolean {
  return trustedProxyHops() === 0 && getHeader(event, 'x-forwarded-for') !== undefined;
}

/**
 * Where a request comes from: the local network (loopback, LAN, VPN ranges),
 * the internet, or unknown. Behind a proxy nobody declared, every visitor has
 * the proxy's own LAN address: never taken for a local one.
 */
export function clientScope(event: H3Event): 'local' | 'public' | 'unknown' {
  if (isProxyUntrusted(event)) return 'public';
  const ip = plainAddress(getClientIp(event));
  if (!isIP(ip)) return 'unknown';
  if (classifyAddress(ip) === 'private') return 'local';
  return /^fe[89ab]/i.test(ip) && isIPv6(ip) ? 'local' : 'public'; // IPv6 link-local: same network
}
