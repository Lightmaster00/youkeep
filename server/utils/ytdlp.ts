// The managed yt-dlp binary (install, checksum, update) and how yt-dlp and ffmpeg are run.
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import https from 'https';
import crypto from 'crypto';
import { getDataDir } from './dataDir';
import { notifyYtdlpBroken } from './notifications';
import { decodeChildOutput, trackChild, spawnInGroup, killProcessTree } from './processTree';
import { addLog } from './downloadLog';
import { isBotCheck, pauseAllowanceMs, withYtdlpOptions } from './ytdlpOptions';

// Builds a process env with common Homebrew/local bin dirs prepended to PATH,
// so spawned binaries (yt-dlp, ffmpeg) are found regardless of the parent
// process's environment (e.g. when started from a GUI app or minimal shell).
export function buildSpawnEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  env.PATH = `/opt/homebrew/bin:/usr/local/bin:${env.PATH || ''}`;
  return env;
}

// Where the managed yt-dlp binary lives. Created only when yt-dlp is needed
// (getYtdlPath), never as a side effect of importing this module.
function getBinDir(): string {
  return path.join(getDataDir(), 'bin');
}

const YTDL_RELEASE_BASE = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download';
/** Checksums published next to every yt-dlp release asset. */
export const YTDL_SUMS_URL = `${YTDL_RELEASE_BASE}/SHA2-256SUMS`;

/** GET over https (at most 5 redirects) before `deadline` (ms epoch); calls `onBody` with a 200 response. */
function httpsGetWithin(url: string, deadline: number, onBody: (response: import('http').IncomingMessage, done: (err?: Error) => void) => void, redirectsLeft = 5): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      reject(new Error(`Timed out downloading yt-dlp after ${YTDL_UPDATE_TIMEOUT_MS / 1000} s`));
      return;
    }
    if (!url.startsWith('https://')) {
      reject(new Error('yt-dlp is only downloaded over https.'));
      return;
    }
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err); else resolve();
    };
    const req = https.get(url, { headers: { 'User-Agent': 'YouKeep-Archiver' } }, (response) => {
      const status = response.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status)) {
        response.resume();
        const location = response.headers.location;
        if (!location || redirectsLeft <= 0) {
          finish(new Error('Too many redirects while downloading yt-dlp'));
          return;
        }
        settled = true;
        clearTimeout(timer);
        httpsGetWithin(new URL(location, url).toString(), deadline, onBody, redirectsLeft - 1).then(resolve, reject);
      } else if (status === 200) {
        onBody(response, finish);
      } else {
        response.resume();
        finish(new Error(`Server responded with status code: ${status}`));
      }
    });
    const timer = setTimeout(() => {
      req.destroy(new Error(`Timed out downloading yt-dlp after ${YTDL_UPDATE_TIMEOUT_MS / 1000} s`));
    }, remaining);
    req.on('error', (err) => finish(err));
  });
}

/** How the yt-dlp release is fetched; tests replace both (no network). */
export const ytdlInstallDeps = {
  /** Writes the body of `url` to `dest`. */
  fetchFile(url: string, dest: string, deadline: number): Promise<void> {
    return httpsGetWithin(url, deadline, (response, done) => {
      const file = fs.createWriteStream(dest);
      file.on('error', (err) => { response.destroy(); done(err); });
      response.on('error', (err) => { file.destroy(); done(err); });
      file.on('finish', () => file.close(() => done()));
      response.pipe(file);
    });
  },
  /** The body of `url` as text (at most 1 MiB). */
  async fetchText(url: string, deadline: number): Promise<string> {
    let text = '';
    await httpsGetWithin(url, deadline, (response, done) => {
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => {
        text += chunk;
        if (text.length > 1024 * 1024) response.destroy(new Error('The checksum file is too large.'));
      });
      response.on('error', (err) => done(err));
      response.on('end', () => done());
    });
    return text;
  },
};

/** The SHA-256 the sums file lists for `fileName`, or null. */
function expectedSha256(sums: string, fileName: string): string | null {
  for (const line of sums.split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{64})\s+\*?(\S+)\s*$/.exec(line.trim());
    if (m && m[2] === fileName) return m[1]!.toLowerCase();
  }
  return null;
}

function sha256OfFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (d) => hash.update(d)).on('error', reject).on('end', () => resolve(hash.digest('hex')));
  });
}

// One install at a time: concurrent first callers share it.
let ytdlInstall: Promise<string> | null = null;

function managedYtdlpPath(): string {
  return path.join(getBinDir(), process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
}

/**
 * Starts yt-dlp with the admin's cookies, proxy, speed limit and pauses
 * (ytdlpOptions.ts), in its own process group and reachable by shutdown.
 * Every yt-dlp process goes through here.
 */
export function spawnYtdlp(ytdlpPath: string, args: string[], env: NodeJS.ProcessEnv): ReturnType<typeof spawnInGroup> {
  const run = withYtdlpOptions(args);
  let child: ReturnType<typeof spawnInGroup>;
  try {
    child = decodeChildOutput(trackChild(spawnInGroup(ytdlpPath, run.args, { env })));
  } catch (err) {
    run.cleanup();
    throw err;
  }
  child.once('close', run.cleanup);
  child.once('error', run.cleanup);
  let reported = false;
  child.stderr?.on('data', (data) => {
    if (reported || !isBotCheck(data.toString())) return;
    reported = true;
    addLog('YouTube refuses this server until it signs in. Add or renew the cookies in Settings > Downloads > Advanced > YouTube access.');
    notifyYtdlpBroken('YouTube asks this server to sign in. Add or renew the cookies in Settings > Downloads > Advanced.');
  });
  return child;
}

/**
 * Gets the path of the locally managed yt-dlp executable, downloading it if
 * it doesn't exist: the release asset is written to a temporary file, its
 * SHA-256 is checked against the release's SHA2-256SUMS, and only then is it
 * renamed into place (refused, and nothing installed, on a mismatch).
 */
export async function getYtdlPath(): Promise<string> {
  const ytdlPath = managedYtdlpPath();
  if (fs.existsSync(ytdlPath) && fs.statSync(ytdlPath).size > 0) {
    return ytdlPath;
  }
  if (!ytdlInstall) {
    ytdlInstall = installYtdl(ytdlPath, path.basename(ytdlPath)).finally(() => { ytdlInstall = null; });
  }
  return ytdlInstall;
}

async function installYtdl(ytdlPath: string, filename: string): Promise<string> {
  const binDir = path.dirname(ytdlPath);
  fs.mkdirSync(binDir, { recursive: true });
  // Remove an incomplete/0-byte file if there is one.
  if (fs.existsSync(ytdlPath)) fs.unlinkSync(ytdlPath);

  console.log(`yt-dlp not found or corrupted. Downloading to ${ytdlPath}...`);
  const deadline = Date.now() + YTDL_UPDATE_TIMEOUT_MS;
  const tmpPath = path.join(binDir, `.${filename}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  try {
    const [, sums] = await Promise.all([
      ytdlInstallDeps.fetchFile(`${YTDL_RELEASE_BASE}/${filename}`, tmpPath, deadline),
      ytdlInstallDeps.fetchText(YTDL_SUMS_URL, deadline),
    ]);
    const expected = expectedSha256(sums, filename);
    if (!expected) throw new Error(`The yt-dlp release checksums list no ${filename}: checksum cannot be verified, not installing it.`);
    const actual = await sha256OfFile(tmpPath);
    if (actual !== expected) throw new Error(`The downloaded yt-dlp does not match the release checksum (expected ${expected}, got ${actual}): not installing it.`);
    if (process.platform !== 'win32') fs.chmodSync(tmpPath, 0o755);
    fs.renameSync(tmpPath, ytdlPath); // atomic on the same file system
  } catch (err) {
    try { fs.rmSync(tmpPath, { force: true }); } catch {}
    console.error('yt-dlp download failed:', (err as Error)?.message ?? err);
    throw err;
  }

  console.log('yt-dlp downloaded and verified.');
  return ytdlPath;
}

/**
 * Updates the yt-dlp binary to the latest version.
 */
export async function updateYtdl(): Promise<string> {
  const ytdlPath = await getYtdlPath();
  addLog('Checking for yt-dlp updates...');
  
  // Make sure ffmpeg is in path
  const env = buildSpawnEnv();

  try {
    const res = await runProcessAsync(ytdlPath, ['-U'], env, undefined, YTDL_UPDATE_TIMEOUT_MS);
    const output = res.stdout || res.stderr || '';
    addLog(`yt-dlp update result: ${output.trim()}`);
    return output;
  } catch (err: any) {
    addLog(`yt-dlp update failed: ${err.message || err}`);
    notifyYtdlpBroken(`The update check failed: ${err.message || err}`);
    throw err;
  }
}

/**
 * Checks if ffmpeg is available in the current PATH.
 */
export function isFfmpegAvailable(): boolean {
  const env = buildSpawnEnv();
  try {
    const res = spawnSync('ffmpeg', ['-version'], { env, timeout: 10_000 });
    return res.status === 0;
  } catch (e) {
    return false;
  }
}

/** Limit for a yt-dlp/ffmpeg call that sets none (a whole-channel listing can be long, never endless). */
export const DEFAULT_PROCESS_TIMEOUT_MS = 30 * 60 * 1000;
/** `yt-dlp -U` and the managed binary download. */
export const YTDL_UPDATE_TIMEOUT_MS = 120_000;
/** One video's metadata/comments refresh, or one playlist listing. */
export const YTDL_METADATA_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Executes a process asynchronously and returns stdout, stderr, and exit status.
 * The child runs in its own process group (see processTree.ts): a timeout or an
 * output over `maxBuffer` kills it together with everything it started, and
 * shutdown can reach it. Every call has a time limit (DEFAULT_PROCESS_TIMEOUT_MS
 * when none is given).
 */
export function runProcessAsync(
  commandPath: string,
  args: string[],
  env: any,
  maxBuffer: number = 1024 * 1024 * 50,
  timeoutMs: number = DEFAULT_PROCESS_TIMEOUT_MS
): Promise<{ stdout: string; stderr: string; status: number | null }> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      fn();
    };
    try {
      const isYtdlp = path.resolve(commandPath) === managedYtdlpPath();
      const child = isYtdlp
        ? spawnYtdlp(commandPath, args, env)
        : decodeChildOutput(trackChild(spawnInGroup(commandPath, args, { env })));
      let stdout = '';
      let stderr = '';

      const limit = (timeoutMs && timeoutMs > 0 ? timeoutMs : DEFAULT_PROCESS_TIMEOUT_MS) + (isYtdlp ? pauseAllowanceMs() : 0);
      timer = setTimeout(() => {
        killProcessTree(child);
        finish(() => reject(new Error(`Timed out after ${Math.round(limit / 1000)} s`)));
      }, limit);

      child.stdout?.on('data', (data) => {
        stdout += data.toString();
        if (stdout.length > maxBuffer) {
          killProcessTree(child);
          finish(() => reject(new Error('Stdout buffer limit exceeded')));
        }
      });

      child.stderr?.on('data', (data) => {
        stderr += data.toString();
        if (stderr.length > maxBuffer) {
          killProcessTree(child);
          finish(() => reject(new Error('Stderr buffer limit exceeded')));
        }
      });

      child.on('error', (err) => finish(() => reject(err)));
      child.on('close', (code) => finish(() => resolve({ stdout, stderr, status: code })));
    } catch (err) {
      finish(() => reject(err));
    }
  });
}
