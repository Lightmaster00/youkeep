import { cleanTrackTitle, defaultItunesClient, keySimilarity, normaliseKey, pickBestCandidate, RequestThrottle } from './albumMatch';
import { extractInfoFields, type VideoInfoFields } from './videoInfo';
import { buildSpawnEnv, getYtdlPath, runProcessAsync } from './ytdlp';
import type { ProbedFile } from './mediaProbe';
import { emptyImportMeta, fileExtension, missingMeta, VIDEO_FILE_EXTENSIONS, type ImportCandidate, type ImportDoubt, type ImportItem, type ImportKind, type ImportMeta } from '../../shared/mediaImports';

/**
 * Finds out what a file is: its own tags first, then its name, then YouTube
 * (videos) or Apple's catalogue (songs, podcasts). An online answer is only
 * trusted when the title AND the length agree; anything weaker is offered to
 * the administrator instead of being filed.
 */

/** What the form does not show but the library keeps. */
export interface ImportExtra {
  youtubeId?: string;
  channelId?: string;
  /** The owner `channelId` stands for: another owner typed in the form is another channel. */
  channelTitle?: string;
  info?: VideoInfoFields;
  coverUrl?: string;
  collectionId?: string;
  albumType?: string;
}

export interface Identified {
  kind: ImportKind;
  meta: ImportMeta;
  extra: ImportExtra;
  candidates: Array<ImportCandidate & { extra: ImportExtra }>;
  source: ImportItem['source'];
  doubt: ImportDoubt;
}

const YOUTUBE_TIMEOUT_MS = 90_000;
const throttle = new RequestThrottle(3_000);
const parseJson = (text: string) => { try { return JSON.parse(text); } catch { return null; } };

/** Every online question; tests answer them. */
export const identifyDeps = {
  async youtubeVideo(id: string): Promise<any | null> {
    const res = await runProcessAsync(await getYtdlPath(), ['--skip-download', '--dump-json', '--no-playlist', '--no-warnings', '--', `https://www.youtube.com/watch?v=${id}`], buildSpawnEnv(), 20 * 1024 * 1024, YOUTUBE_TIMEOUT_MS);
    return res.status === 0 ? parseJson(res.stdout) : null;
  },
  async youtubeSearch(text: string): Promise<any[]> {
    const res = await runProcessAsync(await getYtdlPath(), ['--flat-playlist', '--dump-json', '--no-warnings', '--', `ytsearch6:${text}`], buildSpawnEnv(), 20 * 1024 * 1024, YOUTUBE_TIMEOUT_MS);
    return res.stdout.split('\n').map(parseJson).filter(Boolean);
  },
  async songs(text: string): Promise<any[]> {
    await throttle.wait();
    return defaultItunesClient.search(text);
  },
  async episodes(text: string): Promise<any[]> {
    await throttle.wait();
    const data = await (globalThis as any).$fetch('https://itunes.apple.com/search', { params: { term: text, media: 'podcast', entity: 'podcastEpisode', limit: 15 }, parseResponse: parseJson, timeout: 10_000, retry: 0 });
    return Array.isArray(data?.results) ? data.results : [];
  },
};

// ---------------------------------------------------------------------------
// The file's name
// ---------------------------------------------------------------------------

const YOUTUBE_ID = /\[([A-Za-z0-9_-]{11})\]/;
const YOUTUBE_LINK = /(?:youtube\.com\/(?:watch\?(?:[^\s#]*&)?v=|shorts\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/;
const SEASON_EPISODE = /\bS(\d{1,3})[ ._-]*E(\d{1,4})\b|\b(\d{1,2})x(\d{2,3})\b/i;
const EPISODE_ONLY = /(?:^|[\s(])(?:#|ep(?:isode|\.)?\s*|\p{L}pisode\s*)(\d{1,4})\b/iu;
const RELEASE_WORDS = /[\s._-]*[([]?\b(?:480|720|1080|1440|2160)[pi]\b[\s\S]*$/i;
const NAMELESS = /^(?:(?:track|piste|title|titre|untitled|sans titre|unknown|audio|video|vid|img|dsc|mvi|pxl|whatsapp \w+|screen ?recording|enregistrement|new recording)[\s_-]*\d*|[\d\s._-]*)$/iu;

export interface FileNameClues {
  youtubeId: string | null;
  date: string;
  season: number | null;
  episode: number | null;
  trackNumber: number | null;
  /** The name cut at its " - ", clean of everything above. */
  parts: string[];
}

function validDate(y: string, m: string, d: string): string {
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  return date.getUTCMonth() === Number(m) - 1 && date.getUTCDate() === Number(d) && Number(y) >= 1900 ? `${y}-${m}-${d}` : '';
}

export function readFileName(fileName: string): FileNameClues {
  let name = fileName.slice(0, -(fileExtension(fileName).length + 1)).normalize('NFC');
  const youtubeId = name.match(YOUTUBE_ID)?.[1] ?? null;
  if (youtubeId) name = name.replace(YOUTUBE_ID, ' ');
  if (!/\s/.test(name.trim())) name = name.replace(/_/g, ' ');
  if (!/\s/.test(name.trim()) && (name.match(/\./g)?.length ?? 0) > 1) name = name.replace(/\./g, ' ');
  let date = '';
  name = name.replace(/(?<!\d)((?:19|20)\d{2})[-. _]?(\d{2})[-. _]?(\d{2})(?!\d)/, (all, y, m, d) => {
    date = validDate(y, m, d);
    return date ? ' ' : all;
  });
  name = name.replace(RELEASE_WORDS, '');
  const both = name.match(SEASON_EPISODE);
  let season = both ? Number(both[1] ?? both[3]) : null;
  let episode = both ? Number(both[2] ?? both[4]) : null;
  if (both) name = name.replace(SEASON_EPISODE, ' - ');
  else episode = Number(name.match(EPISODE_ONLY)?.[1] ?? NaN) || null;
  let trackNumber: number | null = null;
  // "03 - Title", "3. Title" and "03 Title", but not "50 Cent".
  name = name.replace(/^\s*(?:\d{1,2}-)?(?:(\d{1,3})(?:\s*[.)]\s+|\s+-\s+)|(0\d)\s+(?=\p{L}))/u, (_all, a, b) => { trackNumber = Number(a ?? b) || null; return ''; });
  const parts = name.split(/\s+[-–—]\s+/).map((p) => p.replace(/\s+/g, ' ').replace(/^[\s\-–—_.]+|[\s\-–—_]+$/g, '').trim()).filter(Boolean);
  const middle = parts.findIndex((p, i) => i > 0 && /^\d{1,3}$/.test(p));
  if (middle > 0) trackNumber = Number(parts.splice(middle, 1)[0]) || trackNumber;
  return { youtubeId, date, season, episode, trackNumber, parts: parts.filter((p) => !NAMELESS.test(p)) };
}

// ---------------------------------------------------------------------------
// The file's tags
// ---------------------------------------------------------------------------

const number = (value: string | undefined, max = 9999): number | null => {
  const n = Number.parseInt(String(value ?? ''), 10);
  return Number.isInteger(n) && n > 0 && n <= max ? n : null;
};

/** '2019', '2019-05-02', '20190502' or an ISO instant, as far as it is known. */
export function readDate(value: unknown): string {
  const text = String(value ?? '').trim();
  const full = text.match(/^(\d{4})[-/.]?(\d{2})[-/.]?(\d{2})(?!\d)/);
  if (full) return validDate(full[1]!, full[2]!, full[3]!) || full[1]!;
  const month = text.match(/^(\d{4})-(\d{2})$/);
  if (month && Number(month[2]) >= 1 && Number(month[2]) <= 12) return text;
  const year = text.match(/^(\d{4})\b/)?.[1];
  return year && Number(year) >= 1900 && Number(year) <= 2100 ? year : '';
}

export function readTags(kind: ImportKind, tags: Record<string, string>): ImportMeta {
  const meta = emptyImportMeta();
  const title = tags.title ?? '';
  meta.title = NAMELESS.test(title) ? '' : title;
  const albumArtist = /^various(?: artists)?$/i.test(tags.album_artist ?? '') ? '' : tags.album_artist;
  const artist = (albumArtist || tags.artist || '').split(/\s*;\s*|\s+(?:feat|ft)\.?\s+/i)[0]!.trim();
  const genre = (tags.genre ?? '').split(/\s*[;/]\s*/)[0]!;
  meta.date = readDate(tags.date ?? tags.year ?? tags.originaldate);
  meta.description = (tags.description ?? tags.synopsis ?? tags.longdesc ?? (kind === 'podcast' ? tags.comment : '') ?? '').slice(0, 20_000);
  if (kind === 'podcast') {
    meta.owner = tags.show || tags.podcast || tags.album || artist;
    meta.season = number(tags.season_number);
    meta.episode = number(tags.episode_sort ?? tags.episode_id ?? tags.track);
  } else if (kind === 'video') {
    meta.owner = tags.show || artist;
  } else {
    meta.owner = artist;
    meta.album = tags.album ?? '';
    meta.trackNumber = number(tags.track, 999);
    meta.genre = genre.length <= 60 ? genre : '';
  }
  if (/^unknown/i.test(meta.owner)) meta.owner = '';
  return meta;
}

/** What a file most likely is when the administrator did not say; `sure` is false when only its length tells. */
export function guessKind(probe: ProbedFile, fileName: string, clues: FileNameClues): { kind: ImportKind; sure: boolean } {
  if (probe.video) return { kind: 'video', sure: true };
  const { tags } = probe;
  if (tags.podcast || tags.show || /podcast/i.test(tags.genre ?? '') || fileExtension(fileName) === 'm4b') return { kind: 'podcast', sure: true };
  if (clues.season !== null && clues.episode !== null) return { kind: 'podcast', sure: true };
  if ((probe.duration ?? 0) > 25 * 60) return { kind: 'podcast', sure: false };
  return { kind: 'music', sure: true };
}

// ---------------------------------------------------------------------------
// Online
// ---------------------------------------------------------------------------

const near = (a: number | null, b: number | null, tolerance: number) => a !== null && b !== null && Math.abs(a - b) <= tolerance;
const alike = (a: string, b: string) => keySimilarity(normaliseKey(a), normaliseKey(b));

function fromYoutube(info: any, meta: ImportMeta): { meta: ImportMeta; extra: ImportExtra } {
  const fields = extractInfoFields(info);
  const owner = String(info.channel || info.uploader || '').trim();
  return {
    meta: { ...meta, title: String(info.title ?? meta.title), owner: owner || meta.owner, date: readDate(fields.uploadDate) || meta.date, description: fields.description ?? meta.description },
    extra: {
      youtubeId: String(info.id),
      channelId: /^UC[A-Za-z0-9_-]{22}$/.test(String(info.channel_id)) ? info.channel_id : undefined,
      channelTitle: owner || undefined,
      info: fields,
      coverUrl: `https://i.ytimg.com/vi/${info.id}/maxresdefault.jpg`,
    },
  };
}

/** All YouTube says about a video, over what was known; null when it is not there. */
export async function askYoutubeAbout(id: string, meta: ImportMeta): Promise<{ meta: ImportMeta; extra: ImportExtra } | null> {
  const info = await identifyDeps.youtubeVideo(id).catch(() => null);
  return info?.id ? fromYoutube(info, meta) : null;
}

async function identifyVideo(meta: ImportMeta, clues: FileNameClues, probe: ProbedFile, fromTags: boolean): Promise<Omit<Identified, 'kind'>> {
  const linked = [probe.tags.purl, probe.tags.comment, probe.tags.description].map((t) => t?.match(YOUTUBE_LINK)?.[1]).find(Boolean);
  const id = clues.youtubeId ?? linked;
  if (id) {
    const known = await askYoutubeAbout(id, meta);
    if (known) return { ...known, candidates: [], source: 'youtube', doubt: null };
    // Gone from YouTube: the link of the file's own tags still tells which video it is.
    if (linked && !missingMeta(meta).length) return { meta, extra: { youtubeId: linked }, candidates: [], source: 'tags', doubt: null };
  }
  if (fromTags && !missingMeta(meta).length) return { meta, extra: {}, candidates: [], source: 'tags', doubt: null };
  if (!meta.title) return { meta, extra: {}, candidates: [], source: null, doubt: null };

  const results = await identifyDeps.youtubeSearch([meta.owner, meta.title].filter(Boolean).join(' ')).catch(() => []);
  const found = results.filter((r) => typeof r.id === 'string' && /^[A-Za-z0-9_-]{11}$/.test(r.id) && r.title);
  const same = found.find((r) => near(probe.duration, Number(r.duration) || null, 2) && alike(r.title, meta.title) >= 0.85);
  if (same) {
    const known = await askYoutubeAbout(same.id, meta);
    if (known) return { ...known, candidates: [], source: 'youtube', doubt: null };
  }
  const candidates = found
    .filter((r) => near(probe.duration, Number(r.duration) || null, 10) || alike(r.title, meta.title) >= 0.6)
    .slice(0, 5)
    .map((r) => ({ id: r.id, source: 'youtube' as const, title: String(r.title), owner: String(r.channel ?? r.uploader ?? ''), album: '', date: readDate(r.upload_date), duration: Number(r.duration) || null, extra: { youtubeId: r.id } }));
  return { meta, extra: {}, candidates, source: null, doubt: missingMeta(meta).length ? null : 'guessed' };
}

function songCandidate(raw: any): (ImportCandidate & { extra: ImportExtra; raw: any }) | null {
  if (!raw?.trackName || !raw?.artistName || raw.kind !== 'song') return null;
  const single = /\s+-\s+(?:single|ep)$/i;
  const album = String(raw.collectionName ?? '');
  return {
    id: String(raw.trackId), source: 'itunes', title: String(raw.trackName), owner: String(raw.artistName),
    album: album.replace(single, ''), date: readDate(raw.releaseDate), duration: Number(raw.trackTimeMillis) / 1000 || null,
    extra: {
      coverUrl: typeof raw.artworkUrl100 === 'string' ? raw.artworkUrl100.replace('100x100bb', '600x600bb') : undefined,
      collectionId: raw.collectionId ? String(raw.collectionId) : undefined,
      albumType: album.match(/\s+-\s+(single|ep)$/i)?.[1]?.toLowerCase() ?? 'album',
    },
    raw,
  };
}

async function identifyMusic(meta: ImportMeta, clues: FileNameClues, probe: ProbedFile, fromTags: boolean): Promise<Omit<Identified, 'kind'>> {
  const sure = fromTags && !missingMeta(meta).length;
  if (!meta.title) return { meta, extra: {}, candidates: [], source: null, doubt: null };
  // Everything is in the file already: nothing to ask.
  if (sure && meta.album && probe.coverIndex !== null) return { meta, extra: {}, candidates: [], source: 'tags', doubt: null };

  const title = cleanTrackTitle(meta.title, meta.owner);
  const results = await identifyDeps.songs(`${meta.owner} ${title}`.trim()).catch(() => []);
  const songs = results.map(songCandidate).filter((s) => s !== null);
  const isIt = (s: { title: string; owner: string; duration: number | null }, o = meta.owner, n = title) =>
    alike(cleanTrackTitle(s.title, s.owner), n) >= 0.9 && !!o && (alike(s.owner, o) >= 0.85 || normaliseKey(s.owner).includes(normaliseKey(o))) && near(s.duration, probe.duration, 5);
  // "Title - Artist" file names exist too.
  const swapped = !fromTags && clues.parts.length === 2 && !songs.some((s) => isIt(s));
  const matching = songs.filter((s) => isIt(s) || (swapped && isIt(s, clues.parts[1], clues.parts[0])));
  if (matching.length) {
    const original = pickBestCandidate(matching.map((s) => s.raw), matching[0]!.owner, cleanTrackTitle(matching[0]!.title, matching[0]!.owner));
    const song = matching.find((s) => s.extra.collectionId === original?.collectionId) ?? matching[0]!;
    const sameAlbum = !meta.album || alike(meta.album, song.album) >= 0.6;
    return {
      // What the file says of itself wins; the catalogue fills the gaps.
      meta: {
        ...meta,
        title: fromTags ? meta.title : song.title,
        owner: fromTags ? meta.owner : song.owner,
        album: meta.album || original?.collectionName || song.album,
        date: meta.date || (original?.releaseYear ? String(original.releaseYear) : song.date),
        trackNumber: meta.trackNumber ?? (sameAlbum ? original?.trackNumber ?? null : null),
        genre: meta.genre || original?.genre || '',
      },
      extra: sameAlbum ? { ...song.extra, albumType: original?.albumType ?? song.extra.albumType } : {},
      candidates: [], source: fromTags ? 'tags' : 'itunes', doubt: null,
    };
  }
  if (sure) return { meta, extra: {}, candidates: [], source: 'tags', doubt: null };
  const candidates = songs.slice(0, 5).map(({ raw: _raw, ...candidate }) => candidate);
  return { meta, extra: {}, candidates, source: null, doubt: missingMeta(meta).length ? null : 'guessed' };
}

async function identifyPodcast(meta: ImportMeta, probe: ProbedFile, fromTags: boolean): Promise<Omit<Identified, 'kind'>> {
  const sure = fromTags && !missingMeta(meta).length;
  if (!meta.title || (sure && probe.coverIndex !== null)) return { meta, extra: {}, candidates: [], source: sure ? 'tags' : null, doubt: null };
  const results = await identifyDeps.episodes(`${meta.owner} ${meta.title}`.trim()).catch(() => []);
  const episodes = results.filter((r) => r?.trackName && r?.collectionName).map((r) => ({
    id: String(r.trackId), source: 'itunes' as const, title: String(r.trackName), owner: String(r.collectionName), album: '',
    date: readDate(r.releaseDate), duration: Number(r.trackTimeMillis) / 1000 || null, description: String(r.description ?? ''),
    extra: { coverUrl: typeof r.artworkUrl600 === 'string' ? r.artworkUrl600 : undefined } as ImportExtra,
  }));
  // Inserted adverts change an episode's length a little.
  const same = episodes.find((e) => alike(e.title, meta.title) >= 0.85 && (!meta.owner || alike(e.owner, meta.owner) >= 0.8) && near(e.duration, probe.duration, 120));
  if (same) {
    return {
      meta: { ...meta, title: fromTags ? meta.title : same.title, owner: fromTags && meta.owner ? meta.owner : same.owner, date: meta.date || same.date, description: meta.description || same.description },
      extra: same.extra, candidates: [], source: fromTags ? 'tags' : 'itunes', doubt: null,
    };
  }
  if (sure) return { meta, extra: {}, candidates: [], source: 'tags', doubt: null };
  return { meta, extra: {}, candidates: episodes.slice(0, 5).map(({ description: _description, ...e }) => e), source: null, doubt: missingMeta(meta).length ? null : 'guessed' };
}

/** The whole work on one file. `asked` is the kind the administrator chose, if any. */
export async function identifyFile(fileName: string, probe: ProbedFile, asked: ImportKind | null): Promise<Identified> {
  const clues = readFileName(fileName);
  const guess = asked ? { kind: asked, sure: true } : guessKind(probe, fileName, clues);
  const { kind } = guess;
  const meta = readTags(kind, probe.tags);
  const fromTags = missingMeta(meta).length === 0;

  const { parts } = clues;
  if (!meta.title) {
    meta.title = kind === 'video' ? parts.join(' - ') : parts[parts.length - 1] ?? '';
  }
  if (!meta.owner && kind !== 'video' && parts.length > 1) meta.owner = parts[0]!;
  if (kind === 'music' && !meta.album && !fromTags && parts.length > 2) meta.album = parts[1]!;
  if (kind === 'music') meta.trackNumber ??= clues.trackNumber;
  if (kind === 'podcast') {
    meta.season ??= clues.season;
    meta.episode ??= clues.episode;
  }
  meta.date ||= clues.date;
  if (kind === 'video') meta.isShort = !!probe.video && probe.video.height > probe.video.width && (probe.duration ?? 999) <= 180;

  const found = kind === 'video' ? await identifyVideo(meta, clues, probe, fromTags)
    : kind === 'music' ? await identifyMusic(meta, clues, probe, fromTags)
      : await identifyPodcast(meta, probe, fromTags);
  return { kind, ...found, doubt: found.doubt ?? (guess.sure || missingMeta(found.meta).length ? null : 'guessed') };
}

/** Another search, with words of the administrator. */
export async function searchCandidates(kind: ImportKind, text: string): Promise<Identified['candidates']> {
  if (kind === 'video') {
    return (await identifyDeps.youtubeSearch(text)).filter((r) => typeof r.id === 'string' && /^[A-Za-z0-9_-]{11}$/.test(r.id) && r.title)
      .map((r) => ({ id: r.id, source: 'youtube' as const, title: String(r.title), owner: String(r.channel ?? r.uploader ?? ''), album: '', date: readDate(r.upload_date), duration: Number(r.duration) || null, extra: { youtubeId: r.id } }));
  }
  if (kind === 'music') return (await identifyDeps.songs(text)).map(songCandidate).filter((s) => s !== null).slice(0, 8).map(({ raw: _raw, ...s }) => s);
  return (await identifyDeps.episodes(text)).filter((r) => r?.trackName && r?.collectionName).slice(0, 8).map((r) => ({
    id: String(r.trackId), source: 'itunes' as const, title: String(r.trackName), owner: String(r.collectionName), album: '',
    date: readDate(r.releaseDate), duration: Number(r.trackTimeMillis) / 1000 || null, extra: { coverUrl: typeof r.artworkUrl600 === 'string' ? r.artworkUrl600 : undefined },
  }));
}

export const isVideoFileName = (name: string) => VIDEO_FILE_EXTENSIONS.includes(fileExtension(name));
