// Reads and writes the sizes, speeds and times of yt-dlp's progress lines.

export function parseSizeStringToBytes(sizeVal: string, sizeUnit: string): number | null {
  const val = parseFloat(sizeVal);
  if (isNaN(val)) return null;
  const unit = sizeUnit.toLowerCase();
  if (unit.includes('g')) return val * 1024 * 1024 * 1024;
  if (unit.includes('m')) return val * 1024 * 1024;
  if (unit.includes('k')) return val * 1024;
  return val;
}

function parseETAToSeconds(etaStr: string): number | null {
  const parts = etaStr.split(':').map(p => parseInt(p, 10));
  if (parts.some(isNaN)) return null;
  if (parts.length === 3) {
    return parts[0]! * 3600 + parts[1]! * 60 + parts[2]!;
  }
  if (parts.length === 2) {
    return parts[0]! * 60 + parts[1]!;
  }
  return null;
}

export function parseSpeedStringToBytes(speedStr: string): number | null {
  const match = speedStr.match(/^\s*([0-9.]+)\s*([a-zA-Z/]+)/);
  if (!match) return null;
  const val = parseFloat(match[1]!);
  const unit = match[2]!.toLowerCase();
  if (unit.includes('g')) return val * 1024 * 1024 * 1024;
  if (unit.includes('m')) return val * 1024 * 1024;
  if (unit.includes('k')) return val * 1024;
  return val;
}

export function formatBytesToSpeed(bytesPerSec: number): string {
  if (bytesPerSec >= 1024 * 1024 * 1024) {
    return (bytesPerSec / (1024 * 1024 * 1024)).toFixed(1) + ' GB/s';
  }
  if (bytesPerSec >= 1024 * 1024) {
    return (bytesPerSec / (1024 * 1024)).toFixed(1) + ' MB/s';
  }
  if (bytesPerSec >= 1024) {
    return (bytesPerSec / 1024).toFixed(0) + ' KB/s';
  }
  return bytesPerSec.toFixed(0) + ' B/s';
}

export function formatSecondsToETA(seconds: number): string {
  if (seconds === Infinity || isNaN(seconds) || seconds < 0) return '--:--';
  if (seconds > 3600) {
    const hrs = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);
    return `${hrs}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}
