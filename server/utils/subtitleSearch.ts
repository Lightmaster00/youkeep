// Finding the moment something is said.
import fs from 'fs';
import type Database from 'better-sqlite3';
import { getDownloadsDir } from './downloadFolders';
import { FTS_MAX_QUERY_CHARS, FTS_MAX_TOKENS } from './ftsQuery';
import { foldWords, parseVtt, type SubtitleLine } from './subtitleText';
import { videoVisibilitySql, type VideoViewer } from './videoAccess';
import { listSubtitleFiles, resolveStoredPath } from './videoPaths';

/** Letters a search needs: shorter ones match nearly every passage. */
export const SUBTITLE_MIN_QUERY_CHARS = 3;
/** The last word may still be being typed; a short beginning expands to too much of the index. */
const MIN_PREFIX_CHARS = 4;
/** Matching passages examined at most: bounds a search for a very common word. */
const MAX_PASSAGES = 20_000;
const MAX_MOMENTS = 3;
const MAX_PASSAGES_PER_VIDEO = 30;
const SAME_MOMENT_S = 5;
const EXCERPT_BEFORE = 6;
const EXCERPT_AFTER = 12;

export interface ExcerptPart { text: string; match: boolean }
export interface SubtitleMoment { start: number; excerpt: ExcerptPart[] }
export interface SubtitleHit { videoId: string; lang: string; moments: SubtitleMoment[] }

interface PassageRow { video_id: string; lang: string; start_s: number; end_s: number }

export function subtitleTerms(raw: unknown): string[] {
  const text = [...String(raw ?? '')].slice(0, FTS_MAX_QUERY_CHARS).join('');
  const terms = foldWords(text).map((w) => w.word).slice(0, FTS_MAX_TOKENS);
  return terms.join('').length >= SUBTITLE_MIN_QUERY_CHARS ? terms : [];
}

const isPrefix = (term: string) => [...term].length >= MIN_PREFIX_CHARS;

/** The words one after the other, then (several words) anywhere in the same passage. */
export function subtitleMatchQueries(terms: string[]): string[] {
  if (terms.length === 0) return [];
  const star = isPrefix(terms.at(-1)!) ? '*' : '';
  const phrase = `"${terms.join(' ')}"${star}`;
  if (terms.length === 1) return [phrase];
  return [phrase, terms.map((t, i) => `"${t}"${i === terms.length - 1 ? star : ''}`).join(' AND ')];
}

/**
 * Where `terms` are said between two times: the exact phrase when it is
 * there, else the shortest stretch holding every word. Null when the file no
 * longer says it.
 */
export function locateMoment(lines: SubtitleLine[], terms: string[], from: number, to: number): SubtitleMoment | null {
  let text = '';
  const words: { word: string; from: number; to: number; start: number }[] = [];
  for (const line of lines) {
    if (line.start < from || line.start > to) continue;
    if (text) text += ' ';
    const offset = text.length;
    for (const w of foldWords(line.text)) words.push({ word: w.word, from: offset + w.from, to: offset + w.to, start: line.start });
    text += line.text;
  }
  const last = terms.length - 1;
  const matches = (word: string, i: number) => (i === last && isPrefix(terms[i]!) ? word.startsWith(terms[i]!) : word === terms[i]);

  let range: [number, number] | null = null;
  let matched: number[] = [];
  for (let i = 0; i + last < words.length && !range; i++) {
    if (terms.every((_, k) => matches(words[i + k]!.word, k))) {
      range = [i, i + last];
      matched = terms.map((_, k) => i + k);
    }
  }
  if (!range) {
    for (let i = 0; i < words.length; i++) {
      const found = new Map<number, number>();
      for (let j = i; j < words.length && found.size < terms.length; j++) {
        if (range && j - i >= range[1] - range[0]) break;
        terms.forEach((_, k) => { if (!found.has(k) && matches(words[j]!.word, k)) found.set(k, j); });
        if (j === i && found.size === 0) break;
        if (found.size === terms.length) {
          range = [i, j];
          matched = [...new Set(found.values())];
        }
      }
    }
  }
  if (!range) return null;

  const first = Math.max(0, range[0] - EXCERPT_BEFORE);
  const end = Math.min(words.length - 1, range[1] + EXCERPT_AFTER);
  const excerpt: ExcerptPart[] = [];
  const add = (part: string, match: boolean) => { if (part) excerpt.push({ text: part, match }); };
  let cursor = first === 0 ? 0 : words[first]!.from;
  for (const i of matched.sort((a, b) => a - b)) {
    add(text.slice(cursor, words[i]!.from), false);
    add(text.slice(words[i]!.from, words[i]!.to), true);
    cursor = words[i]!.to;
  }
  add(text.slice(cursor, end === words.length - 1 ? text.length : words[end]!.to), false);
  return { start: words[range[0]]!.start, excerpt };
}

/**
 * Videos the viewer may see in which `raw` is said, the exact phrase first,
 * then the most recently archived, with up to three moments each.
 */
export async function searchSubtitles(db: Database.Database, viewer: VideoViewer | null, raw: unknown, limit: number): Promise<{ hits: SubtitleHit[]; hasMore: boolean }> {
  const terms = subtitleTerms(raw);
  const visible = videoVisibilitySql(viewer);
  const hiddenSql = viewer ? 'AND v.id NOT IN (SELECT video_id FROM user_hidden_videos WHERE user_id = ?)' : '';
  const byVideo = new Map<string, Map<string, PassageRow[]>>();
  let hasMore = false;

  for (const match of subtitleMatchQueries(terms)) {
    if (hasMore) break;
    const known = new Set(byVideo.keys());
    const rows = db.prepare(`
      SELECT p.video_id, p.lang, p.start_s, p.end_s
      FROM (SELECT rowid AS id FROM subtitles_fts WHERE subtitles_fts MATCH ? ORDER BY rowid DESC LIMIT ${MAX_PASSAGES}) f
      CROSS JOIN subtitle_passages p ON p.id = f.id
      CROSS JOIN videos v ON v.id = p.video_id
      CROSS JOIN channels c ON c.id = v.channel_id
      WHERE v.download_status = 'completed' AND ${visible.sql} ${hiddenSql}
    `).iterate(match, ...visible.params, ...(viewer ? [viewer.id] : [])) as IterableIterator<PassageRow>;
    for (const row of rows) {
      // Its exact phrase was found already.
      if (known.has(row.video_id)) continue;
      let languages = byVideo.get(row.video_id);
      if (!languages) {
        if (byVideo.size >= limit) {
          hasMore = true;
          break;
        }
        byVideo.set(row.video_id, languages = new Map());
      }
      const passages = languages.get(row.lang) ?? [];
      if (passages.length < MAX_PASSAGES_PER_VIDEO) passages.push(row);
      languages.set(row.lang, passages);
    }
  }

  const hits: SubtitleHit[] = [];
  for (const [videoId, languages] of byVideo) {
    // Several languages may say it (automatic translations): the one that does most.
    const [lang, passages] = [...languages].sort((a, b) => b[1].length - a[1].length)[0]!;
    const lines = await readLines(db, videoId, lang);
    const moments: SubtitleMoment[] = [];
    for (const p of passages.sort((a, b) => a.start_s - b.start_s)) {
      if (moments.length >= MAX_MOMENTS) break;
      const moment = locateMoment(lines, terms, p.start_s, p.end_s);
      if (moment && !moments.some((m) => Math.abs(m.start - moment.start) < SAME_MOMENT_S)) moments.push(moment);
    }
    if (moments.length > 0) hits.push({ videoId, lang, moments });
  }
  return { hits, hasMore };
}

async function readLines(db: Database.Database, videoId: string, lang: string): Promise<SubtitleLine[]> {
  try {
    const video = db.prepare('SELECT id, title, channel_id, local_video_path FROM videos WHERE id = ?').get(videoId) as any;
    if (!video) return [];
    const location = resolveStoredPath(db, video, { downloadsDir: getDownloadsDir() });
    const file = listSubtitleFiles(location).find((f) => f.code === lang);
    return file ? parseVtt(await fs.promises.readFile(`${location.dir}/${file.fileName}`, 'utf8')) : [];
  } catch {
    // Files moved or unreachable: the video is left out of the results.
    return [];
  }
}
