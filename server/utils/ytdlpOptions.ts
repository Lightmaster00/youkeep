// How yt-dlp reaches YouTube: cookies, proxy, speed limit and pauses, chosen by an admin.
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type Database from 'better-sqlite3';
import { getDataDir } from './dataDir';
import { getDb } from './db';

/**
 * Every yt-dlp run gets its own short-lived folder with a config file (and a
 * copy of the cookies), passed with --config-locations. That keeps a proxy
 * password out of the process list and of the logged command lines, and gives
 * runs at the same time their own cookie jar: yt-dlp rewrites the jar it is
 * given when it exits. With nothing set, the arguments are left untouched.
 */

export const YTDLP_OPTION_KEYS = {
  proxy: 'ytdlp_proxy',
  limitRate: 'ytdlp_limit_rate',
  sleepInterval: 'ytdlp_sleep_interval',
  sleepRequests: 'ytdlp_sleep_requests',
} as const;

export const MAX_SLEEP_INTERVAL_S = 300;
export const MAX_SLEEP_REQUESTS_S = 5;
const PROXY_PROTOCOLS = new Set(['http:', 'https:', 'socks4:', 'socks4a:', 'socks5:', 'socks5h:']);
const PASSWORD_MASK = '••••';

export interface YtdlpOptions {
  /** Proxy URL, possibly with a password; '' for none. */
  proxy: string;
  /** yt-dlp's --limit-rate per download ("5M"), '' for none. */
  limitRate: string;
  /** Seconds to wait before each download. */
  sleepInterval: number;
  /** Seconds to wait between two requests while reading a page. */
  sleepRequests: number;
}

export function getYtdlpOptions(db: Database.Database): YtdlpOptions {
  const keys = Object.values(YTDLP_OPTION_KEYS);
  const rows = db.prepare(`SELECT key, value FROM settings WHERE key IN (${keys.map(() => '?').join(',')})`).all(...keys) as { key: string; value: string }[];
  const value = (key: string) => rows.find((r) => r.key === key)?.value ?? '';
  const seconds = (key: string, max: number) => Math.min(max, Math.max(0, Number(value(key)) || 0));
  return {
    proxy: value(YTDLP_OPTION_KEYS.proxy),
    limitRate: value(YTDLP_OPTION_KEYS.limitRate),
    sleepInterval: seconds(YTDLP_OPTION_KEYS.sleepInterval, MAX_SLEEP_INTERVAL_S),
    sleepRequests: seconds(YTDLP_OPTION_KEYS.sleepRequests, MAX_SLEEP_REQUESTS_S),
  };
}

export function setYtdlpOptions(db: Database.Database, changes: Partial<YtdlpOptions>): YtdlpOptions {
  const write = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  db.transaction(() => {
    for (const name of Object.keys(YTDLP_OPTION_KEYS) as (keyof YtdlpOptions)[]) {
      if (changes[name] !== undefined) write.run(YTDLP_OPTION_KEYS[name], String(changes[name]));
    }
  })();
  return getYtdlpOptions(db);
}

/** Why `value` is not a usable proxy address, or null. */
export function proxyProblem(value: string): string | null {
  // Written between single quotes in the config file.
  if (/[\s'"\\\u0000-\u001f\u007f]/.test(value)) return 'The proxy address contains invalid characters.';
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'The proxy must be an address such as http://host:8080 or socks5://host:1080.';
  }
  if (!PROXY_PROTOCOLS.has(url.protocol) || !url.hostname) return 'The proxy must start with http://, https://, socks4:// or socks5://.';
  return null;
}

/** The proxy address without its password, for the settings form. */
export function maskProxy(proxy: string): string {
  return proxy.replace(/^([a-z0-9+.-]+:\/\/[^/@]*?):[^/]*@/i, `$1:${PASSWORD_MASK}@`);
}

export function isMaskedProxy(value: string): boolean {
  return value.includes(PASSWORD_MASK);
}

/** "5M", "500K" or "" (no limit); null when it is not a speed. */
export function normalizeLimitRate(value: string): string | null {
  const trimmed = value.trim().toUpperCase();
  if (!trimmed) return '';
  return /^\d{1,6}(\.\d{1,2})?[KMG]$/.test(trimmed) && parseFloat(trimmed) > 0 ? trimmed : null;
}

// ---------------------------------------------------------------------------
// Cookies
// ---------------------------------------------------------------------------

const COOKIE_HEADER = '# Netscape HTTP Cookie File';

function cookiesFile(): string {
  return path.join(getDataDir(), 'ytdlp-cookies.txt');
}

function isYoutubeDomain(domain: string): boolean {
  return /(^|\.)(youtube\.com|google\.com)$/i.test(domain);
}

/**
 * The YouTube and Google lines of a cookies.txt export (Netscape format).
 * Every other site's cookies are dropped: an export often holds the whole
 * browser, and yt-dlp has no use for them here.
 */
export function parseCookieFile(text: string): { lines: string[]; youtube: number } {
  const lines: string[] = [];
  let youtube = 0;
  for (const raw of text.replace(/^﻿/, '').split(/\r?\n/)) {
    const line = raw.replace(/^#HttpOnly_/, '');
    if (!line.trim() || line.startsWith('#')) continue;
    const fields = line.split('\t');
    if (fields.length !== 7 || !fields[5] || !/^(TRUE|FALSE)$/i.test(fields[1]!) || !/^-?\d*(\.\d+)?$/.test(fields[4]!)) continue;
    if (!isYoutubeDomain(fields[0]!)) continue;
    if (/(^|\.)youtube\.com$/i.test(fields[0]!)) youtube++;
    lines.push(raw);
  }
  return { lines, youtube };
}

/** Stores the cookies, readable by the server's user only. Throws nothing on bad input: returns the problem. */
export function saveCookies(text: string): string | null {
  const { lines, youtube } = parseCookieFile(text);
  if (youtube === 0) return 'No YouTube cookie found. Export them in the Netscape format (cookies.txt) while on youtube.com.';
  const file = cookiesFile();
  const tmp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(tmp, `${COOKIE_HEADER}\n\n${lines.join('\n')}\n`, { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
  return null;
}

export function deleteCookies(): void {
  fs.rmSync(cookiesFile(), { force: true });
}

/** Whether cookies are stored, and since when. Never their content. */
export function cookiesStatus(): { configured: boolean; savedAt: number | null } {
  try {
    return { configured: true, savedAt: Math.round(fs.statSync(cookiesFile()).mtimeMs) };
  } catch {
    return { configured: false, savedAt: null };
  }
}

// ---------------------------------------------------------------------------
// One run
// ---------------------------------------------------------------------------

function runsDir(): string {
  return path.join(getDataDir(), 'ytdlp-runs');
}

/** The lines of a run's config file. */
export function buildConfigLines(options: YtdlpOptions, cookiesPath: string | null): string[] {
  const lines: string[] = [];
  if (cookiesPath) lines.push(`--cookies '${cookiesPath.replace(/'/g, `'"'"'`)}'`);
  if (options.proxy) lines.push(`--proxy '${options.proxy}'`);
  if (options.limitRate) lines.push(`--limit-rate ${options.limitRate}`);
  if (options.sleepInterval > 0) lines.push(`--sleep-interval ${options.sleepInterval}`);
  if (options.sleepRequests > 0) lines.push(`--sleep-requests ${options.sleepRequests}`);
  return lines;
}

/**
 * `args` with the admin's options in front, so what a caller asks for wins.
 * `cleanup` removes the run's folder: call it once the process has ended.
 */
export function withYtdlpOptions(args: string[]): { args: string[]; cleanup: () => void } {
  const options = getYtdlpOptions(getDb());
  const hasCookies = cookiesStatus().configured;
  if (!hasCookies && buildConfigLines(options, null).length === 0) return { args, cleanup: () => {} };

  fs.mkdirSync(runsDir(), { recursive: true, mode: 0o700 });
  const dir = fs.mkdtempSync(path.join(runsDir(), 'run-'));
  const cleanup = () => {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  };
  try {
    let jar: string | null = null;
    if (hasCookies) {
      jar = path.join(dir, 'cookies.txt');
      fs.copyFileSync(cookiesFile(), jar);
      fs.chmodSync(jar, 0o600);
    }
    const config = path.join(dir, 'yt-dlp.conf');
    fs.writeFileSync(config, `${buildConfigLines(options, jar).join('\n')}\n`, { mode: 0o600 });
    return { args: ['--config-locations', config, ...args], cleanup };
  } catch (err) {
    cleanup();
    throw err;
  }
}

/** Run folders a killed server left behind (startup, before any yt-dlp run). */
export function sweepYtdlpRuns(): void {
  fs.rmSync(runsDir(), { recursive: true, force: true });
}

/** Extra time a short yt-dlp call needs when it pauses between its requests. */
export function pauseAllowanceMs(): number {
  return getYtdlpOptions(getDb()).sleepRequests * 20 * 1000;
}

/** How many comments fit in `budgetMs` when each page of 20 waits first. */
export function maxCommentsWithin(budgetMs: number, max: number): number {
  const { sleepRequests } = getYtdlpOptions(getDb());
  if (sleepRequests <= 0) return max;
  return Math.min(max, Math.max(20, Math.floor(budgetMs / 1000 / 2 / sleepRequests) * 20));
}

/** YouTube asking for a sign-in to prove the server is no bot. */
const BOT_CHECK_RE = /sign in to confirm you.{1,8}re not a bot/i;

export function isBotCheck(text: string): boolean {
  return BOT_CHECK_RE.test(text);
}

/** What the settings form shows. */
export function describeYtdlpSettings(db: Database.Database) {
  const options = getYtdlpOptions(db);
  return { ...options, proxy: maskProxy(options.proxy), cookies: cookiesStatus() };
}
