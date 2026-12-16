// Reads .vtt subtitles as plain timed lines, and cuts them into searchable passages.

export interface SubtitleLine {
  /** Seconds. */
  start: number;
  text: string;
}

export interface SubtitlePassage {
  start: number;
  /** Start of the last line the passage takes words from. */
  end: number;
  text: string;
}

const TIMING_RE = /^\s*(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})\s+-->/;
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ', lrm: '', rlm: '', '#39': "'" };

function plainText(line: string): string {
  return line
    .replace(/<[^>]*>/g, '')
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/&(amp|lt|gt|quot|nbsp|lrm|rlm|#39);/g, (_, name: string) => ENTITIES[name]!)
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The spoken lines of a .vtt file. YouTube's automatic captions scroll: every
 * line is written again in the next cues until it leaves the screen. A line
 * equal to the previous one is that repetition and is kept once.
 */
export function parseVtt(source: string): SubtitleLine[] {
  const lines: SubtitleLine[] = [];
  let start: number | null = null;
  for (const raw of source.split(/\r\n|\n|\r/)) {
    const timing = TIMING_RE.exec(raw);
    if (timing) {
      start = Number(timing[1] ?? 0) * 3600 + Number(timing[2]) * 60 + Number(timing[3]) + Number(timing[4]!.padEnd(3, '0')) / 1000;
      continue;
    }
    // An empty line ends a cue. A line holding only a space does not: the
    // automatic captions use one as a blank first row.
    if (raw === '') {
      start = null;
      continue;
    }
    if (start === null) continue; // header, NOTE, STYLE, cue numbers
    const text = plainText(raw);
    if (text && text !== lines.at(-1)?.text) lines.push({ start, text });
  }
  return lines;
}

/** Words as the index sees them: no accents, no case, split on everything else. */
export function foldWords(text: string): { word: string; from: number; to: number }[] {
  return [...text.matchAll(/[\p{L}\p{N}\p{M}]+/gu)]
    .map((m) => ({ word: m[0].normalize('NFD').replace(/\p{M}/gu, '').toLowerCase(), from: m.index, to: m.index + m[0].length }))
    .filter((w) => w.word);
}

const PASSAGE_WORDS = 40;
/** Words of the next passage repeated at the end: a phrase of up to 8 words never falls between two. */
export const PASSAGE_OVERLAP_WORDS = 8;

/** Passages of about 15 seconds of speech: words found together were said together. */
export function buildPassages(lines: SubtitleLine[]): SubtitlePassage[] {
  const words = lines.flatMap((line) => line.text.split(' ').map((word) => ({ word, start: line.start })));
  const passages: SubtitlePassage[] = [];
  for (let i = 0; i < words.length; i += PASSAGE_WORDS) {
    const part = words.slice(i, i + PASSAGE_WORDS + PASSAGE_OVERLAP_WORDS);
    passages.push({ start: part[0]!.start, end: part.at(-1)!.start, text: part.map((w) => w.word).join(' ') });
  }
  return passages;
}
