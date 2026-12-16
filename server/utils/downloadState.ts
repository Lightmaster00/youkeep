// What the video downloader is doing right now: running processes, worker flags, scheduled job.
import { Cron } from 'croner';

// Define global-backed state to survive development HMR module hot reloads
const _g = globalThis as any;
const G_CRON = Symbol.for('YouKeep.activeCronJob');
const G_PROCESSING = Symbol.for('YouKeep.isProcessing');
const G_SHOULD_RUN = Symbol.for('YouKeep.workerShouldRun');
const G_PROCESSES = Symbol.for('YouKeep.activeProcesses');
const G_ACTIVE_DOWNLOAD_COUNT = Symbol.for('YouKeep.activeDownloadCount');
const G_KEEP_FILES_ON_EXIT = Symbol.for('YouKeep.keepFilesOnExit');
const G_COMMENT_PROCESSES = Symbol.for('YouKeep.activeCommentProcesses');

if (!(G_CRON in _g)) _g[G_CRON] = null;
if (!(G_PROCESSING in _g)) _g[G_PROCESSING] = false;
if (!(G_SHOULD_RUN in _g)) _g[G_SHOULD_RUN] = false;
if (!(G_PROCESSES in _g)) _g[G_PROCESSES] = new Map<string, any>();
if (!(G_ACTIVE_DOWNLOAD_COUNT in _g)) _g[G_ACTIVE_DOWNLOAD_COUNT] = 0;
if (!(G_KEEP_FILES_ON_EXIT in _g)) _g[G_KEEP_FILES_ON_EXIT] = new Set<string>();
if (!(G_COMMENT_PROCESSES in _g)) _g[G_COMMENT_PROCESSES] = new Map<string, any>();

export function getActiveCronJob(): Cron | null { return _g[G_CRON]; }
export function setActiveCronJob(val: Cron | null) { _g[G_CRON] = val; }

export function getIsProcessing(): boolean { return _g[G_PROCESSING]; }
export function setIsProcessing(val: boolean) { _g[G_PROCESSING] = val; }

export function getWorkerShouldRun(): boolean { return _g[G_SHOULD_RUN]; }
export function setWorkerShouldRun(val: boolean) { _g[G_SHOULD_RUN] = val; }

export const activeProcesses: Map<string, any> = _g[G_PROCESSES];
/** The parallel comment extraction of each running video download. */
export const activeCommentProcesses: Map<string, any> = _g[G_COMMENT_PROCESSES];
// Videos whose yt-dlp process was killed by a pause (cancelDownload with
// keepProgressAndFiles): their partial files must survive the process exit.
export const keepFilesOnExit: Set<string> = _g[G_KEEP_FILES_ON_EXIT];

export function getActiveDownloadCount(): number { return _g[G_ACTIVE_DOWNLOAD_COUNT]; }
export function incrementActiveDownloadCount() { _g[G_ACTIVE_DOWNLOAD_COUNT]++; }
export function decrementActiveDownloadCount() { _g[G_ACTIVE_DOWNLOAD_COUNT] = Math.max(0, _g[G_ACTIVE_DOWNLOAD_COUNT] - 1); }

let workerWakeResolver: (() => void) | null = null;

export function sleepOrWakeable(ms: number) {
  return new Promise<void>(resolve => {
    let timeoutId: any = null;
    const cleanResolve = () => {
      if (timeoutId) clearTimeout(timeoutId);
      workerWakeResolver = null;
      resolve();
    };
    workerWakeResolver = cleanResolve;
    timeoutId = setTimeout(cleanResolve, ms);
  });
}

export function wakeWorker() {
  if (workerWakeResolver) {
    workerWakeResolver();
  }
}
