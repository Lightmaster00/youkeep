// Pure module shared by the server and the app: timed lyrics in the LRC format.

export interface LyricLine { time: number; text: string }

/** The lines of an LRC text in order of time, or [] when none has a time. */
export function parseLrc(raw: string): LyricLine[] {
  const lines: LyricLine[] = [];
  let offset = 0;
  for (const row of raw.split(/\r?\n/)) {
    const shift = /^\s*\[offset:\s*([+-]?\d+)\s*\]/i.exec(row);
    if (shift) offset = Number(shift[1]) / 1000;
    const stamps = /^\s*((?:\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]\s*)+)(.*)$/.exec(row);
    if (!stamps) continue;
    // Word times ("<00:12.30>") are not used.
    const text = stamps[2]!.replace(/<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g, '').replace(/\s+/g, ' ').trim();
    for (const [, min, sec, part] of stamps[1]!.matchAll(/\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g)) {
      lines.push({ time: Number(min) * 60 + Number(sec) + (part ? Number(`0.${part}`) : 0), text });
    }
  }
  // A positive offset shows the lines earlier.
  return lines.map((l) => ({ ...l, time: Math.max(0, l.time - offset) })).sort((a, b) => a.time - b.time);
}

/** The line being sung at `time`, or -1 before the first one. */
export function activeLine(lines: readonly LyricLine[], time: number): number {
  let low = 0;
  let high = lines.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (lines[mid]!.time <= time) low = mid + 1;
    else high = mid;
  }
  return low - 1;
}
