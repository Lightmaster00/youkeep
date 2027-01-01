// Media an administrator adds by hand: what the server and the settings page share.

export type ImportKind = 'video' | 'music' | 'podcast';
export const IMPORT_KINDS: readonly ImportKind[] = ['video', 'music', 'podcast'];

/** uploading → analysing → needs_info → filing → done; failed can be tried again. */
export type ImportStatus = 'uploading' | 'analysing' | 'needs_info' | 'filing' | 'done' | 'failed';

/** What is known about a file. `owner` is its channel, artist or show. */
export interface ImportMeta {
  title: string;
  owner: string;
  /** YYYY, YYYY-MM or YYYY-MM-DD; '' when unknown. */
  date: string;
  description: string;
  /** Music. */
  album: string;
  trackNumber: number | null;
  genre: string;
  /** Podcasts. */
  season: number | null;
  episode: number | null;
  /** Videos. */
  isShort: boolean;
}

/** The error of a file ffprobe cannot read. */
export const UNREADABLE_FILE = 'This is not a readable video or audio file.';

/** Without these a file cannot be filed: the administrator is asked for them. */
export const REQUIRED_META = ['title', 'owner'] as const;

/** A guess found online, to pick from. */
export interface ImportCandidate {
  id: string;
  source: 'youtube' | 'itunes';
  title: string;
  owner: string;
  album: string;
  date: string;
  duration: number | null;
}

/** Why a complete form still waits for the administrator. */
export type ImportDoubt = 'guessed' | 'duplicate' | null;

export interface ImportItem {
  id: string;
  kind: ImportKind;
  status: ImportStatus;
  fileName: string;
  size: number;
  received: number;
  duration: number | null;
  meta: ImportMeta;
  candidates: ImportCandidate[];
  doubt: ImportDoubt;
  /** Where the details come from: the file's own tags, YouTube, iTunes, or nowhere. */
  source: 'tags' | 'youtube' | 'itunes' | 'manual' | null;
  hasCover: boolean;
  /** 0-100 while a file is converted, else null. */
  progress: number | null;
  error: string | null;
  /** The page of the filed media. */
  link: string | null;
  createdAt: number;
}

export const VIDEO_FILE_EXTENSIONS = ['mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi', 'ts', 'm2ts', 'mts', 'mpg', 'mpeg', 'wmv', 'flv', '3gp'];
export const AUDIO_FILE_EXTENSIONS = ['mp3', 'm4a', 'm4b', 'aac', 'flac', 'ogg', 'oga', 'opus', 'weba', 'wav', 'aif', 'aiff', 'wma'];
export const IMPORT_EXTENSIONS: readonly string[] = [...VIDEO_FILE_EXTENSIONS, ...AUDIO_FILE_EXTENSIONS];

/** A file is sent in parts: reverse proxies often refuse requests over 100 MB, and a cut upload carries on. */
export const IMPORT_CHUNK_BYTES = 8 * 1024 * 1024;
export const IMPORT_COVER_MAX_BYTES = 8 * 1024 * 1024;

export function fileExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export function emptyImportMeta(): ImportMeta {
  return { title: '', owner: '', date: '', description: '', album: '', trackNumber: null, genre: '', season: null, episode: null, isShort: false };
}

export function missingMeta(meta: ImportMeta): Array<(typeof REQUIRED_META)[number]> {
  return REQUIRED_META.filter((key) => !meta[key].trim());
}

/** True for what was added by hand: YouTube and the podcast feeds know nothing of it. */
export function isLocalMediaId(id: unknown): boolean {
  return typeof id === 'string' && id.startsWith('local-');
}
