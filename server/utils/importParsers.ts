/**
 * Parsers for subscription files an admin drops in: a Google Takeout
 * `subscriptions.csv` (YouTube channels) and an OPML export (podcast feeds).
 * Pure functions; the preview endpoint turns their output into a list.
 */

export interface ParsedSubscription {
  kind: 'channel' | 'feed';
  name: string;
  url: string;
  /** The YouTube channel id from the CSV, used as an ingest hint. */
  channelId?: string;
}

/** A row that could not be read, with why (shown next to it in the preview). */
export interface ParsedProblem {
  line: number;
  reason: string;
}

export interface ParseResult {
  items: ParsedSubscription[];
  problems: ParsedProblem[];
}

/** Thrown for a file that cannot be used at all (bad OPML, empty CSV...). */
export class ImportFileError extends Error {}

const HTTP_URL = /^https?:\/\/\S+$/i;

// ---------------------------------------------------------------------------
// CSV (RFC 4180: quoted fields, "" escapes, embedded newlines)
// ---------------------------------------------------------------------------

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else { inQuotes = false; }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field === '') { inQuotes = true; continue; }
    if (ch === ',') { row.push(field); field = ''; continue; }
    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      // A completely empty line is not a row.
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
      continue;
    }
    field += ch;
  }
  if (field !== '' || row.length > 0) { row.push(field); if (row.length > 1 || row[0] !== '') rows.push(row); }
  return rows;
}

/**
 * Known header names for the three Takeout columns, in English and in the
 * languages Google Takeout exports use. An unknown header falls back to the
 * positional order Takeout uses: Channel Id, Channel Url, Channel Title.
 */
const TAKEOUT_HEADERS = {
  channelId: ['channel id', 'id de la chaîne', 'kanal-id', 'id del canal', 'id do canal', 'id della catena', 'チャンネル ＩＤ', 'チャンネルID', '频道 ID', '频道编号', 'идентификатор канала', 'ИДЕНТИФИКАТОР КАНАЛА'],
  channelUrl: ['channel url', 'url de la chaîne', 'kanal-url', 'url del canal', 'url do canal', 'url della catena', 'チャンネル URL', 'チャンネルＵＲＬ', '频道网址', 'URL канала'],
  channelTitle: ['channel title', 'titre de la chaîne', 'kanaltitel', 'título del canal', 'título do canal', 'titolo della catena', 'チャンネル名', '頻道名稱', 'название канала', 'НАЗВАНИЕ КАНАЛА'],
};

function findColumn(header: string[], names: string[]): number {
  // NFKC: the Japanese export writes "ＩＤ" in full width in some versions.
  const normalize = (value: string) => value.normalize('NFKC').trim().toLowerCase();
  const normalized = header.map(normalize);
  for (const name of names) {
    const index = normalized.indexOf(normalize(name));
    if (index >= 0) return index;
  }
  return -1;
}

/** Google Takeout `subscriptions.csv`: the YouTube channel subscriptions export. */
export function parseTakeoutSubscriptions(text: string): ParseResult {
  const rows = parseCsv(text);
  if (rows.length === 0) throw new ImportFileError('The file is empty.');
  const header = rows[0]!;
  // A header that is not recognised falls back to Takeout's own column order
  // (id, address, title), unless a recognised one already holds that place.
  const found = [TAKEOUT_HEADERS.channelId, TAKEOUT_HEADERS.channelUrl, TAKEOUT_HEADERS.channelTitle].map((names) => findColumn(header, names));
  const [idCol, urlCol, titleCol] = found.map((column, position) => (column >= 0 || found.includes(position) ? column : position)) as [number, number, number];

  const items: ParsedSubscription[] = [];
  const problems: ParsedProblem[] = [];
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i]!;
    const channelId = (idCol >= 0 ? (row[idCol] ?? '') : '').trim();
    const url = (urlCol >= 0 ? (row[urlCol] ?? '') : '').trim();
    const title = (titleCol >= 0 ? (row[titleCol] ?? '') : '').trim();
    if (!HTTP_URL.test(url)) {
      problems.push({ line: i + 1, reason: url === '' ? 'no channel address' : 'the channel address is not an http(s) URL' });
      continue;
    }
    items.push({ kind: 'channel', name: title || channelId || url, url, ...(channelId ? { channelId } : {}) });
  }
  return { items, problems };
}

// ---------------------------------------------------------------------------
// OPML (podcast feeds)
// ---------------------------------------------------------------------------

/**
 * Extracts every `<outline>` carrying an `xmlUrl` — the feed entries of an
 * OPML 1 or 2 export (AntennaPod, Pocket Casts, ...). Outlines without an
 * xmlUrl are folders and are skipped. DTDs and external entities are refused:
 * nothing here resolves them, and a file declaring one is not an OPML export.
 */
export function parseOpml(text: string): ParseResult {
  if (/<!DOCTYPE/i.test(text) || /<!ENTITY/i.test(text)) {
    throw new ImportFileError('This file declares a DTD or external entities, which are not accepted.');
  }
  const items: ParsedSubscription[] = [];
  const problems: ParsedProblem[] = [];
  const outlineRe = /<outline\b([^>]*)>/gi;
  let match: RegExpExecArray | null;
  while ((match = outlineRe.exec(text)) !== null) {
    const attrs = match[1] ?? '';
    const xmlUrl = attr(attrs, 'xmlUrl') ?? attr(attrs, 'xmlURL') ?? attr(attrs, 'rssUrl');
    if (!xmlUrl) continue; // a folder or a category
    const url = decodeXmlEntities(xmlUrl.trim());
    if (!HTTP_URL.test(url)) {
      problems.push({ line: text.slice(0, match.index).split('\n').length, reason: 'the feed address is not an http(s) URL' });
      continue;
    }
    const name = decodeXmlEntities((attr(attrs, 'text') ?? attr(attrs, 'title') ?? '').trim()) || url;
    items.push({ kind: 'feed', name, url });
  }
  if (items.length === 0 && problems.length === 0) {
    throw new ImportFileError('No feed found in this OPML file.');
  }
  return { items, problems };
}

/** One XML attribute value (single or double quotes), or null. */
function attr(attrs: string, name: string): string | null {
  const re = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i');
  const m = re.exec(attrs);
  if (!m) return null;
  return m[2] ?? m[3] ?? '';
}

/** The five XML predefined entities plus numeric ones (&#65;, &#x41;). */
export function decodeXmlEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeFromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => safeFromCodePoint(Number(dec)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function safeFromCodePoint(code: number): string {
  if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return '';
  try { return String.fromCodePoint(code); } catch { return ''; }
}

/** Picks the right parser for a file's content. */
export function parseSubscriptionFile(source: string, text: string): ParseResult {
  if (source === 'opml') return parseOpml(text);
  if (source === 'takeout') return parseTakeoutSubscriptions(text);
  // Auto-detect: an XML declaration or an <opml> root means OPML.
  if (/^\s*(<\?xml|<opml[\s>])/i.test(text)) return parseOpml(text);
  return parseTakeoutSubscriptions(text);
}
