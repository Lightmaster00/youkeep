// The downloader's log: the last lines are shown in Settings > Downloads.

export const latestLogs: string[] = [];

export function addLog(msg: string) {
  const timestamp = new Date().toISOString().slice(11, 19);
  const logLine = `[${timestamp}] ${msg}`;
  latestLogs.push(logLine);
  console.log(logLine);
  if (latestLogs.length > 250) {
    latestLogs.shift();
  }
}
