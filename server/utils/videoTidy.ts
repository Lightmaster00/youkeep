import fs from 'fs';
import path from 'path';
import type Database from 'better-sqlite3';
import { buildVideoPaths, candidateVideoDirs, channelBaseDirs, channelReadBaseDir, channelWriteBaseDir, folderIdOf, idFromVideoFolder, isContained, isValidMediaId, isNewLayoutUrl, isPartialDownloadName, storedUrlSegments } from './videoPaths';
import { activeProcesses } from './downloadState';
import { addLog } from './downloadLog';
import { sanitizeFolderName } from './downloadFolders';
import { isWipeInProgress } from './libraryWipe';

// "Tidy library files": moves legacy video files (flat <channel>/<id>.*) into
// one folder per video, and repairs doubled channel folders. Planning never
// touches the disk; see runTidy below for the move itself.

export interface PlannerFs {
  existsSync(p: string): boolean;
  statSync(p: string): { size: number; isDirectory(): boolean };
  readdirSync(p: string): string[];
  accessSync(p: string, mode?: number): void;
}

export const nodePlannerFs: PlannerFs = {
  existsSync: (p) => fs.existsSync(p),
  statSync: (p) => fs.statSync(p),
  readdirSync: (p) => fs.readdirSync(p),
  accessSync: (p, mode) => fs.accessSync(p, mode),
};

export interface TidyMove { from: string; to: string; size: number | null }

export interface TidyPlanItem {
  id: string;
  title: string;
  channelId: string;
  channelTitle: string;
  /** 'partial': flat partial files of an unfinished legacy download (no database change). */
  kind: 'legacy' | 'duplicate' | 'partial';
  fromDir: string;
  toDir: string;
  moves: TidyMove[];
  /** Folders removed after a successful move, only if empty (deepest first). */
  cleanupDirs: string[];
  oldVideoUrl: string;
  oldThumbUrl: string | null;
  newVideoUrl: string;
  newThumbUrl: string | null;
}

export interface TidyChannelFix { channelId: string; from: string; to: string }

export interface TidyPreview {
  total: number;
  toMove: number;
  alreadyTidy: number;
  conflicts: number;
  missingFiles: number;
  notWritable: number;
  duplicateFolders: number;
  /** Unfinished downloads whose flat partial files will be moved into the video's folder (not counted in total/toMove). */
  unfinishedToMove: number;
  /** How many partial files those are. */
  unfinishedFiles: number;
  /** Channels whose save path ends with their own folder name but is NOT a doubled folder to repair. */
  channelNotes: { channelId: string; channel: string; note: string }[];
  /**
   * Videos that could not be checked (e.g. an unreadable folder, counted in
   * notWritable), and unfinished downloads whose partial files stay in place.
   */
  problems: { id: string; title: string; reason: string }[];
  samples: { id: string; title: string; from: string; to: string }[];
  channels: { channelId: string; channel: string; toMove: number }[];
}

export interface TidyPlan { preview: TidyPreview; items: TidyPlanItem[]; channelFixes: TidyChannelFix[] }

const SAMPLE_LIMIT = 10;
/** Suffix of the temporary copy made during a cross-device move: never planned or moved as a video file. */
const PARTIAL_SUFFIX = '.tidy-part';
/** Metadata files older downloads left next to a legacy video. */
const LEGACY_LEFTOVER_SUFFIXES = ['.info.json', '.description'];

interface TidyRow {
  id: string;
  title: string;
  channelId: string;
  videoUrl: string;
  thumbUrl: string | null;
  channelTitle: string | null;
  customPath: string | null;
}

/**
 * Per-plan memo over the injected fs: the plan never changes the disk, so each
 * folder is listed, each path probed and each folder's writability checked once.
 * A channel folder with thousands of legacy videos is read once, not once per video.
 */
class PlanFsCache implements PlannerFs {
  private readonly lists = new Map<string, string[] | Error>();
  private readonly exists = new Map<string, boolean>();
  private readonly stats = new Map<string, { size: number; isDirectory(): boolean } | Error>();
  private readonly access = new Map<string, Error | null>();
  private readonly writable = new Map<string, boolean>();
  private readonly subtitleIndexes = new Map<string, Map<string, string[]>>();
  private readonly partialIndexes = new Map<string, Map<string, string[]>>();

  constructor(private readonly inner: PlannerFs) {}

  existsSync(p: string): boolean {
    let hit = this.exists.get(p);
    if (hit === undefined) {
      hit = this.inner.existsSync(p);
      this.exists.set(p, hit);
    }
    return hit;
  }

  statSync(p: string): { size: number; isDirectory(): boolean } {
    let hit = this.stats.get(p);
    if (hit === undefined) {
      try {
        hit = this.inner.statSync(p);
      } catch (err) {
        hit = err instanceof Error ? err : new Error(String(err));
      }
      this.stats.set(p, hit);
    }
    if (hit instanceof Error) throw hit;
    return hit;
  }

  /** Sorted, so every plan is deterministic. Callers must not mutate the result. */
  readdirSync(p: string): string[] {
    let hit = this.lists.get(p);
    if (hit === undefined) {
      try {
        hit = [...this.inner.readdirSync(p)].sort();
      } catch (err) {
        hit = err instanceof Error ? err : new Error(String(err));
      }
      this.lists.set(p, hit);
    }
    if (hit instanceof Error) throw hit;
    return hit;
  }

  accessSync(p: string, mode?: number): void {
    const key = `${mode ?? ''}:${p}`;
    let hit = this.access.get(key);
    if (hit === undefined) {
      try {
        this.inner.accessSync(p, mode);
        hit = null;
      } catch (err) {
        hit = err instanceof Error ? err : new Error(String(err));
      }
      this.access.set(key, hit);
    }
    if (hit) throw hit;
  }

  isWritable(dir: string): boolean {
    let hit = this.writable.get(dir);
    if (hit === undefined) {
      hit = isWritable(this, dir);
      this.writable.set(dir, hit);
    }
    return hit;
  }

  /** Partial download files `<id>.*` (see isPartialDownloadName) of one video id in a folder, from one listing. */
  partialsFor(dir: string, id: string): string[] {
    let index = this.partialIndexes.get(dir);
    if (!index) {
      index = new Map();
      let entries: string[] = [];
      try {
        entries = this.existsSync(dir) ? this.readdirSync(dir) : [];
      } catch {
        entries = [];
      }
      for (const entry of entries) {
        for (let i = entry.indexOf('.'); i > 0; i = entry.indexOf('.', i + 1)) {
          const key = entry.slice(0, i);
          const list = index.get(key) ?? [];
          list.push(entry);
          index.set(key, list);
        }
      }
      this.partialIndexes.set(dir, index);
    }
    return (index.get(id) ?? []).filter((entry) => isPartialDownloadName(id, entry));
  }

  /**
   * Subtitle files of a legacy channel folder for one video id, from an index
   * built from a single listing. `<id>.vtt` and `<id>.<anything>.vtt` belong to
   * `<id>`: every prefix of a `.vtt` entry ending just before a dot is a
   * candidate id, which keeps look-alikes apart (`v10.fr.vtt` is never `v1`'s).
   */
  subtitlesFor(dir: string, id: string): string[] {
    let index = this.subtitleIndexes.get(dir);
    if (!index) {
      index = new Map();
      const entries = this.existsSync(dir) ? this.readdirSync(dir) : [];
      for (const entry of entries) {
        if (!entry.endsWith('.vtt')) continue;
        const lastDot = entry.length - '.vtt'.length;
        for (let i = entry.indexOf('.'); i > 0 && i <= lastDot; i = entry.indexOf('.', i + 1)) {
          const key = entry.slice(0, i);
          const list = index.get(key) ?? [];
          list.push(entry);
          index.set(key, list);
        }
      }
      this.subtitleIndexes.set(dir, index);
    }
    return index.get(id) ?? [];
  }
}

// A channel folder name that is empty or a dot segment would point at (or above)
// the base folder: such a video is reported as a conflict, never moved.
function isUnsafeFolderSegment(name: string): boolean {
  return !name || name === '.' || name === '..' || /[\\/\u0000-\u001f\u007f]/.test(name);
}

type Classified =
  | { status: 'tidy' }
  | { status: 'missing' }
  | { status: 'conflict' }
  | { status: 'notWritable' }
  | { status: 'move'; item: TidyPlanItem };

function sizeOf(fsx: PlannerFs, p: string): number | null {
  try {
    const stat = fsx.statSync(p);
    return stat.isDirectory() ? null : stat.size;
  } catch {
    return null;
  }
}

function isWritable(fsx: PlannerFs, dir: string): boolean {
  let probe = dir;
  while (!fsx.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) return false;
    probe = parent;
  }
  try {
    fsx.accessSync(probe, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** The target folder may only hold this video's own files (from an earlier, interrupted run). */
function targetHasForeignContent(fsx: PlannerFs, dir: string, baseName: string): boolean {
  if (!fsx.existsSync(dir)) return false;
  try {
    if (!fsx.statSync(dir).isDirectory()) return true;
  } catch {
    return true;
  }
  return fsx.readdirSync(dir).some((entry) => !entry.startsWith(`${baseName}.`));
}

function isDoubled(customPath: string | null, baseDir: string, channelFolder: string): boolean {
  return !!(customPath && customPath.trim()) && path.basename(baseDir) === channelFolder;
}

/**
 * Why a channel whose save path `<custom>` ends with its own folder name is NOT a
 * genuine doubled folder (`<custom>/<Chan>/...`) that may be repaired, or null
 * when it is one. Repairing moves its videos into `<custom>` itself and makes
 * `<custom>` the channel folder (deleted as a whole with the channel), so it
 * must belong to this channel alone:
 * - no other channel's base or channel folder, nor the default downloads
 *   folder, is `<custom>` or inside it;
 * - `<custom>` holds nothing but the nested `<Chan>` folder and this channel's
 *   own `[<id>]` video folders;
 * - this channel's files really are there (nested folder or already moved).
 */
export function doubledRepairBlocker(db: Database.Database, channelId: string, customPath: string, downloadsDir: string, fsx: PlannerFs): string | null {
  const custom = path.resolve(customPath);
  const folder = path.basename(custom);
  const overlaps = (p: string) => p === custom || isContained(custom, p);
  if (overlaps(path.resolve(downloadsDir))) return 'the default downloads folder is inside it';
  const others = db.prepare('SELECT id, title, custom_save_path FROM channels WHERE id != ?').all(channelId) as
    { id: string; title: string | null; custom_save_path: string | null }[];
  for (const other of others) {
    const base = path.resolve(channelReadBaseDir(other.custom_save_path, downloadsDir));
    if (overlaps(base) || overlaps(path.resolve(base, sanitizeFolderName(other.title || other.id)))) {
      return 'it is shared with other channels';
    }
  }
  const ids = (db.prepare('SELECT id FROM videos WHERE channel_id = ?').all(channelId) as { id: string }[]).map((r) => r.id);
  const folderIds = new Set(ids.map(folderIdOf));
  const rawIds = new Set(ids);
  const isOwnVideoFolder = (entry: string) => {
    const id = idFromVideoFolder(entry);
    return id !== null && folderIds.has(id);
  };
  let entries: string[];
  try {
    entries = fsx.readdirSync(custom);
  } catch {
    return 'it cannot be read';
  }
  if (entries.some((entry) => entry !== folder && !isOwnVideoFolder(entry))) return 'it holds other files or folders';
  if (entries.some(isOwnVideoFolder)) return null;
  if (!entries.includes(folder)) return 'none of its files are there';
  let nested: string[];
  try {
    nested = fsx.readdirSync(path.join(custom, folder));
  } catch {
    return 'it cannot be read';
  }
  const evidence = nested.some((entry) => rawIds.has(entry.slice(0, Math.max(0, entry.indexOf('.')))) || isOwnVideoFolder(entry));
  return evidence ? null : 'none of its files are there';
}

/**
 * The base folder holding a video's stored file, looked up like every reader
 * does (channelBaseDirs: where the downloader writes first), or the channel's
 * save folder when the file is in none of them.
 */
function storedFileBase(row: TidyRow, downloadsDir: string, fsx: PlannerFs, channelFolder: string): string {
  const bases = channelBaseDirs(row.customPath, downloadsDir);
  const stored = isNewLayoutUrl(row.videoUrl, row.id) ? storedUrlSegments(row.videoUrl) : null;
  const holdsFile = (base: string) => stored
    ? candidateVideoDirs(base, stored[0], stored[1]).some((dir) => fsx.existsSync(path.join(dir, stored[2])))
    : fsx.existsSync(path.join(base, channelFolder, path.posix.basename(row.videoUrl)));
  return bases.find(holdsFile) ?? path.resolve(channelReadBaseDir(row.customPath, downloadsDir));
}

function classify(row: TidyRow, downloadsDir: string, fsx: PlanFsCache, repairable: boolean): Classified {
  const channelFolder = sanitizeFolderName(row.channelTitle || row.channelId);
  const baseDir = storedFileBase(row, downloadsDir, fsx, channelFolder);
  // Only the save folder itself can be a doubled folder to repair, never the default folder.
  if (baseDir !== path.resolve(channelReadBaseDir(row.customPath, downloadsDir))) repairable = false;
  const common = { id: row.id, title: row.title, channelId: row.channelId, channelTitle: row.channelTitle || row.channelId, oldVideoUrl: row.videoUrl, oldThumbUrl: row.thumbUrl };

  if (isNewLayoutUrl(row.videoUrl, row.id)) {
    const [channelSegment, videoFolder, fileName] = storedUrlSegments(row.videoUrl)!;
    if (!repairable || !isDoubled(row.customPath, baseDir, channelSegment)) return { status: 'tidy' };
    const finalDir = path.join(baseDir, videoFolder);
    if (fsx.existsSync(path.join(finalDir, fileName))) return { status: 'tidy' };
    const nestedDir = path.join(baseDir, channelSegment, videoFolder);
    if (!fsx.existsSync(path.join(nestedDir, fileName))) return { status: 'missing' };
    if (targetHasForeignContent(fsx, finalDir, videoFolder)) return { status: 'conflict' };
    if (!fsx.isWritable(nestedDir) || !fsx.isWritable(finalDir)) return { status: 'notWritable' };
    // The video file first (it is what the preview samples show), then the rest by name.
    const moves = fsx.readdirSync(nestedDir)
      .filter((entry) => entry.startsWith(`${videoFolder}.`) && !entry.endsWith(PARTIAL_SUFFIX))
      .sort((a, b) => Number(b === fileName) - Number(a === fileName))
      .map((entry) => ({ from: path.join(nestedDir, entry), to: path.join(finalDir, entry), size: sizeOf(fsx, path.join(nestedDir, entry)) }));
    // Never overwrite a different file already at the final place.
    if (moves.some((m) => fsx.existsSync(m.to) && sizeOf(fsx, m.to) !== m.size)) return { status: 'conflict' };
    return {
      status: 'move',
      item: {
        ...common,
        kind: 'duplicate',
        fromDir: nestedDir,
        toDir: finalDir,
        moves,
        cleanupDirs: [nestedDir, path.join(baseDir, channelSegment)],
        newVideoUrl: row.videoUrl,
        newThumbUrl: row.thumbUrl,
      },
    };
  }

  const fileName = path.posix.basename(row.videoUrl);
  if (!fileName.startsWith(`${row.id}.`)) return { status: 'conflict' };
  if (isUnsafeFolderSegment(channelFolder)) return { status: 'conflict' };
  const srcDir = path.join(baseDir, channelFolder);
  const doubled = repairable && isDoubled(row.customPath, baseDir, channelFolder);
  const target = buildVideoPaths({ baseDir: doubled ? path.dirname(baseDir) : baseDir, channelFolder, title: row.title, id: row.id });
  const moves: TidyMove[] = [];
  // Set when a destination file already exists with a different size: never overwrite it.
  let clash = false;
  const addMove = (sourceName: string): boolean => {
    const from = path.join(srcDir, sourceName);
    const to = path.join(target.dir, `${target.baseName}${sourceName.slice(row.id.length)}`);
    const fromSize = sizeOf(fsx, from);
    const toSize = sizeOf(fsx, to);
    if (fromSize !== null && fsx.existsSync(to) && toSize !== fromSize) clash = true;
    const size = fromSize ?? toSize;
    if (size === null) return false;
    moves.push({ from, to, size });
    return true;
  };

  if (!addMove(fileName)) return { status: 'missing' };
  const thumbName = row.thumbUrl ? path.posix.basename(row.thumbUrl) : '';
  // A thumbnail not named after the id is not one of this video's own files:
  // it is left where it is and its URL kept as is.
  let newThumbUrl: string | null = thumbName.startsWith(`${row.id}.`) ? null : row.thumbUrl;
  if (thumbName.startsWith(`${row.id}.`) && addMove(thumbName)) {
    newThumbUrl = target.thumbUrlFor(thumbName.slice(row.id.length + 1));
  }
  for (const entry of fsx.subtitlesFor(srcDir, row.id)) addMove(entry);
  // Leftovers of older downloads (new downloads ingest and delete the .info.json):
  // they go with the video, renamed like its other files, under the same rules.
  for (const leftover of LEGACY_LEFTOVER_SUFFIXES) addMove(`${row.id}${leftover}`);
  if (clash || targetHasForeignContent(fsx, target.dir, target.baseName)) return { status: 'conflict' };
  if (!fsx.isWritable(srcDir) || !fsx.isWritable(target.dir)) return { status: 'notWritable' };

  return {
    status: 'move',
    item: {
      ...common,
      kind: doubled ? 'duplicate' : 'legacy',
      fromDir: srcDir,
      toDir: target.dir,
      moves,
      // A normal channel folder now holds the new video folders: never empty.
      cleanupDirs: doubled ? [srcDir] : [],
      newVideoUrl: target.videoUrlFor(fileName.slice(row.id.length + 1)),
      newThumbUrl,
    },
  };
}

interface UnfinishedRow { id: string; title: string; channelId: string; channelTitle: string | null; customPath: string | null }

type ClassifiedPartial = { status: 'none' } | { status: 'problem'; reason: string } | { status: 'move'; item: TidyPlanItem };

/** Name of a folder for this id in `channelDir` (like findExistingVideoDir, through the planner fs), or undefined. */
function existingVideoFolder(fsx: PlanFsCache, channelDir: string, id: string): string | undefined {
  let entries: string[];
  try {
    entries = fsx.existsSync(channelDir) ? fsx.readdirSync(channelDir) : [];
  } catch {
    return undefined;
  }
  const wanted = folderIdOf(id);
  const matches = entries.filter((entry) => {
    if (idFromVideoFolder(entry) !== wanted) return false;
    try { return fsx.statSync(path.join(channelDir, entry)).isDirectory(); } catch { return false; }
  });
  const withOwnFiles = matches.find((name) => {
    try { return fsx.readdirSync(path.join(channelDir, name)).some((f) => f.startsWith(`${name}.`)); } catch { return false; }
  });
  return withOwnFiles ?? matches[0];
}

/**
 * An unfinished download started before one folder per video left flat
 * partial files `<id>.*.part|.ytdl` / `<id>.f<format>.<ext>` in the channel
 * folder (or in the nested folder of a doubled one). They are moved into the
 * folder the downloader now resumes in, renamed `<Title> [<id>].<rest>`, so
 * yt-dlp picks them up. Never overwrites; same move rules as other files.
 */
function classifyPartial(row: UnfinishedRow, downloadsDir: string, fsx: PlanFsCache): ClassifiedPartial {
  const channelFolder = sanitizeFolderName(row.channelTitle || row.channelId);
  if (isUnsafeFolderSegment(channelFolder)) return { status: 'none' };
  let srcDir: string | null = null;
  let names: string[] = [];
  let inNestedFolder = false;
  search: for (const base of channelBaseDirs(row.customPath, downloadsDir)) {
    for (const candidate of [path.join(base, channelFolder), path.join(base, channelFolder, channelFolder)]) {
      const found = fsx.partialsFor(candidate, row.id);
      if (found.length > 0) {
        srcDir = candidate;
        names = found;
        inNestedFolder = candidate !== path.join(base, channelFolder);
        break search;
      }
    }
  }
  if (!srcDir) return { status: 'none' };

  // Where the downloader resumes: its write base, the folder already there for this id, else one named from the title.
  const writeBase = path.resolve(channelWriteBaseDir(row.customPath, downloadsDir));
  const folderName = existingVideoFolder(fsx, path.join(writeBase, channelFolder), row.id);
  const target = buildVideoPaths({ baseDir: writeBase, channelFolder, title: row.title, id: row.id, folderName });
  if (!isContained(writeBase, target.dir)) return { status: 'none' };
  const moves: TidyMove[] = [];
  for (const name of names) {
    const from = path.join(srcDir, name);
    const to = path.join(target.dir, `${target.baseName}${name.slice(row.id.length)}`);
    const size = sizeOf(fsx, from);
    if (fsx.existsSync(to) && sizeOf(fsx, to) !== size) {
      return { status: 'problem', reason: `Its unfinished download's partial files were left in place: a different ${path.basename(to)} is already in ${target.dir}.` };
    }
    moves.push({ from, to, size });
  }
  if (targetHasForeignContent(fsx, target.dir, target.baseName)) {
    return { status: 'problem', reason: `Its unfinished download's partial files were left in place: ${target.dir} holds other files.` };
  }
  if (!fsx.isWritable(srcDir) || !fsx.isWritable(target.dir)) {
    return { status: 'problem', reason: 'Its unfinished download\'s partial files were left in place: YouKeep cannot write to their folder.' };
  }
  return {
    status: 'move',
    item: {
      id: row.id,
      title: row.title,
      channelId: row.channelId,
      channelTitle: row.channelTitle || row.channelId,
      kind: 'partial',
      fromDir: srcDir,
      toDir: target.dir,
      moves,
      // The nested folder of a repaired doubled channel goes once empty; a channel folder stays.
      cleanupDirs: inNestedFolder ? [srcDir] : [],
      oldVideoUrl: '',
      oldThumbUrl: null,
      newVideoUrl: '',
      newThumbUrl: null,
    },
  };
}

/**
 * The planner as a generator that pauses after each video, so the runner (and
 * any route) can plan a big library without blocking the event loop.
 */
function* planTidySteps(db: Database.Database, opts: { downloadsDir: string; fs?: PlannerFs }): Generator<void, TidyPlan, void> {
  const fsx = new PlanFsCache(opts.fs ?? nodePlannerFs);
  const rows = db.prepare(`
    SELECT v.id AS id, v.title AS title, v.channel_id AS channelId,
           v.local_video_path AS videoUrl, v.local_thumbnail_path AS thumbUrl,
           c.title AS channelTitle, c.custom_save_path AS customPath
    FROM videos v JOIN channels c ON c.id = v.channel_id
    WHERE v.download_status = 'completed' AND v.local_video_path IS NOT NULL AND v.local_video_path != ''
    ORDER BY v.channel_id, v.id
  `).all() as TidyRow[];

  const preview: TidyPreview = {
    total: rows.length, toMove: 0, alreadyTidy: 0, conflicts: 0, missingFiles: 0, notWritable: 0, duplicateFolders: 0, unfinishedToMove: 0, unfinishedFiles: 0,
    channelNotes: [], problems: [], samples: [], channels: [],
  };
  const items: TidyPlanItem[] = [];
  const perChannel = new Map<string, { channelId: string; channel: string; toMove: number }>();
  const fixes = new Map<string, TidyChannelFix>();
  // Per channel: may its doubled-looking folder be repaired? (computed once)
  const repairableByChannel = new Map<string, boolean>();

  for (const row of rows) {
    const baseDir = path.resolve(channelReadBaseDir(row.customPath, opts.downloadsDir));
    let repairable = repairableByChannel.get(row.channelId);
    if (repairable === undefined) {
      repairable = false;
      if (row.customPath && isDoubled(row.customPath, baseDir, sanitizeFolderName(row.channelTitle || row.channelId))) {
        const blocker = doubledRepairBlocker(db, row.channelId, row.customPath, opts.downloadsDir, fsx);
        repairable = blocker === null;
        if (repairable) fixes.set(row.channelId, { channelId: row.channelId, from: row.customPath, to: path.dirname(baseDir) });
        else preview.channelNotes.push({ channelId: row.channelId, channel: row.channelTitle || row.channelId, note: `Its folder ${baseDir} is left as is: ${blocker}.` });
      }
      repairableByChannel.set(row.channelId, repairable);
    }

    let result: Classified;
    try {
      result = classify(row, opts.downloadsDir, fsx, repairable);
    } catch (err: any) {
      // One unreadable folder must not fail the whole preview or run.
      result = { status: 'notWritable' };
      if (preview.problems.length < SAMPLE_LIMIT * 2) {
        preview.problems.push({ id: row.id, title: row.title, reason: `Its folder could not be read (${err?.code || err?.message || String(err)}).` });
      }
    }
    if (result.status === 'tidy') preview.alreadyTidy++;
    else if (result.status === 'missing') preview.missingFiles++;
    else if (result.status === 'conflict') preview.conflicts++;
    else if (result.status === 'notWritable') preview.notWritable++;
    else {
      const item = result.item;
      items.push(item);
      preview.toMove++;
      const entry = perChannel.get(item.channelId) ?? { channelId: item.channelId, channel: item.channelTitle, toMove: 0 };
      entry.toMove++;
      perChannel.set(item.channelId, entry);
      if (preview.samples.length < SAMPLE_LIMIT && item.moves[0]) {
        preview.samples.push({ id: item.id, title: item.title, from: item.moves[0].from, to: item.moves[0].to });
      }
    }
    yield;
  }

  // Unfinished downloads (never 'downloading': a running download owns its files).
  const unfinished = db.prepare(`
    SELECT v.id AS id, v.title AS title, v.channel_id AS channelId, c.title AS channelTitle, c.custom_save_path AS customPath
    FROM videos v JOIN channels c ON c.id = v.channel_id
    WHERE v.download_status NOT IN ('completed', 'downloading') AND (v.local_video_path IS NULL OR v.local_video_path = '')
    ORDER BY v.channel_id, v.id
  `).all() as UnfinishedRow[];
  for (const row of unfinished) {
    let result: ClassifiedPartial;
    try {
      result = classifyPartial(row, opts.downloadsDir, fsx);
    } catch (err: any) {
      result = { status: 'problem', reason: `Its unfinished download's folder could not be read (${err?.code || err?.message || String(err)}).` };
    }
    if (result.status === 'problem') {
      if (preview.problems.length < SAMPLE_LIMIT * 2) preview.problems.push({ id: row.id, title: row.title, reason: result.reason });
    } else if (result.status === 'move') {
      items.push(result.item);
      preview.unfinishedToMove++;
      preview.unfinishedFiles += result.item.moves.length;
      if (preview.samples.length < SAMPLE_LIMIT && result.item.moves[0]) {
        preview.samples.push({ id: row.id, title: row.title, from: result.item.moves[0].from, to: result.item.moves[0].to });
      }
    }
    yield;
  }

  preview.duplicateFolders = fixes.size;
  preview.channels = [...perChannel.values()];
  return { preview, items, channelFixes: [...fixes.values()] };
}

/** Synchronous plan (tests, small libraries). Same result as planTidyAsync. */
export function planTidy(db: Database.Database, opts: { downloadsDir: string; fs?: PlannerFs }): TidyPlan {
  const steps = planTidySteps(db, opts);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Same plan as planTidy, but yields to the event loop every `everyRows` videos so
 * a slow (network/FUSE) share does not freeze the server while it is probed.
 */
export async function planTidyAsync(db: Database.Database, opts: { downloadsDir: string; fs?: PlannerFs; everyRows?: number }): Promise<TidyPlan> {
  const every = Math.max(1, opts.everyRows ?? 10);
  const steps = planTidySteps(db, opts);
  let step = steps.next();
  for (let n = 1; !step.done; n++) {
    if (n % every === 0) await yieldToEventLoop();
    step = steps.next();
  }
  return step.value;
}

// ---------------------------------------------------------------------------
// Runner: moves the planned files, verifies them, then updates the database.
// ---------------------------------------------------------------------------

export type TidyState = 'idle' | 'running' | 'done' | 'failed' | 'cancelled';

export interface TidyStatus {
  state: TidyState;
  processed: number;
  total: number;
  moved: number;
  skipped: number;
  errors: number;
  lastError: string | null;
  errorDetails: { id: string; title: string; message: string }[];
  channelsFixed: number;
  /** Doubled channel folders planned for repair but not repaired by this run, with why. */
  channelProblems: { channelId: string; channel: string; message: string }[];
  /** What to do next, when the run did not finish everything. */
  nextStep: string | null;
}

export interface RunnerFs {
  rename(from: string, to: string): Promise<void>;
  copyFile(from: string, to: string): Promise<void>;
  unlink(p: string): Promise<void>;
  stat(p: string): Promise<{ size: number; isDirectory(): boolean }>;
  mkdir(p: string, opts: { recursive: true }): Promise<unknown>;
  rmdir(p: string): Promise<void>;
  /** Flushes a copied file to disk. Defaults to an fsync through Node. */
  fsyncFile?(p: string): Promise<void>;
  /** Byte-for-byte comparison of two files. Defaults to a streaming compare through Node. */
  sameContent?(a: string, b: string): Promise<boolean>;
  /** Stat without following symlinks. Defaults to Node's lstat. */
  lstat?(p: string): Promise<LinkStat>;
  /** Flushes a folder's entries (a rename into it) to disk. Defaults to an fsync through Node. */
  fsyncDir?(p: string): Promise<void>;
}

export interface LinkStat {
  size: number;
  dev: number;
  ino: number;
  isFile(): boolean;
  isSymbolicLink(): boolean;
}

export interface TidyRunDeps {
  db: Database.Database;
  downloadsDir: string;
  plannerFs?: PlannerFs;
  fsp?: RunnerFs;
  batchSize?: number;
  batchPauseMs?: number;
  isVideoBusy?: (id: string) => boolean;
}

const ERROR_DETAILS_LIMIT = 50;
const COMPARE_CHUNK = 1024 * 1024;

// globalThis-backed, like libraryWipe.ts, so the state survives Nitro dev reloads.
const G_TIDY_STATUS = Symbol.for('YouKeep.videoTidyStatus');
const G_TIDY_CANCEL = Symbol.for('YouKeep.videoTidyCancel');
const _g = globalThis as any;

function idleStatus(): TidyStatus {
  return { state: 'idle', processed: 0, total: 0, moved: 0, skipped: 0, errors: 0, lastError: null, errorDetails: [], channelsFixed: 0, channelProblems: [], nextStep: null };
}
if (!_g[G_TIDY_STATUS]) _g[G_TIDY_STATUS] = idleStatus();
if (_g[G_TIDY_CANCEL] === undefined) _g[G_TIDY_CANCEL] = false;

export function getTidyStatus(): TidyStatus {
  const status = _g[G_TIDY_STATUS] as TidyStatus;
  return { ...status, errorDetails: [...status.errorDetails], channelProblems: [...status.channelProblems] };
}

export function isTidyRunning(): boolean {
  return (_g[G_TIDY_STATUS] as TidyStatus).state === 'running';
}

const G_TIDY_PREVIEW = Symbol.for('YouKeep.videoTidyPreview');

/**
 * The preview, single-flight: a second request while one is being computed
 * gets the same answer instead of probing the whole library again.
 */
export function previewTidy(db: Database.Database, opts: { downloadsDir: string; fs?: PlannerFs }): Promise<TidyPreview> {
  const inflight = _g[G_TIDY_PREVIEW] as Promise<TidyPreview> | null | undefined;
  if (inflight) return inflight;
  const pending = planTidyAsync(db, opts)
    .then((plan) => plan.preview)
    .finally(() => { _g[G_TIDY_PREVIEW] = null; });
  _g[G_TIDY_PREVIEW] = pending;
  return pending;
}

/** Asks the running tidy to stop after the current video. */
export function cancelTidyRun(): boolean {
  if (!isTidyRunning()) return false;
  _g[G_TIDY_CANCEL] = true;
  return true;
}

async function nodeFsyncFile(p: string): Promise<void> {
  const handle = await fs.promises.open(p, 'r+');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

// Folders cannot be opened or fsynced on every platform/filesystem: that is not an error.
const DIR_FSYNC_UNSUPPORTED = new Set(['EISDIR', 'EINVAL', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM', 'EACCES', 'EBADF']);

async function nodeFsyncDir(p: string): Promise<void> {
  const handle = await fs.promises.open(p, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Flushes a folder's entries; a filesystem that cannot fsync folders is not an error. */
async function syncDir(fsp: RunnerFs, p: string): Promise<void> {
  try {
    await (fsp.fsyncDir ?? nodeFsyncDir)(p);
  } catch (err: any) {
    if (!DIR_FSYNC_UNSUPPORTED.has(err?.code)) throw err;
  }
}

async function nodeSameContent(a: string, b: string): Promise<boolean> {
  const opened = await Promise.allSettled([fs.promises.open(a, 'r'), fs.promises.open(b, 'r')]);
  const handles = opened.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
  try {
    const failed = opened.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed) throw failed.reason;
    const [ha, hb] = handles as [fs.promises.FileHandle, fs.promises.FileHandle];
    const ba = Buffer.alloc(COMPARE_CHUNK);
    const bb = Buffer.alloc(COMPARE_CHUNK);
    for (;;) {
      const [ra, rb] = await Promise.all([ha.read(ba, 0, COMPARE_CHUNK, null), hb.read(bb, 0, COMPARE_CHUNK, null)]);
      if (ra.bytesRead !== rb.bytesRead) return false;
      if (ra.bytesRead === 0) return true;
      if (!ba.subarray(0, ra.bytesRead).equals(bb.subarray(0, rb.bytesRead))) return false;
    }
  } finally {
    await Promise.allSettled(handles.map((h) => h.close()));
  }
}

const nodeRunnerFs: RunnerFs = {
  rename: (from, to) => fs.promises.rename(from, to),
  copyFile: (from, to) => fs.promises.copyFile(from, to),
  unlink: (p) => fs.promises.unlink(p),
  stat: (p) => fs.promises.stat(p),
  mkdir: (p, opts) => fs.promises.mkdir(p, opts),
  rmdir: (p) => fs.promises.rmdir(p),
  fsyncFile: nodeFsyncFile,
  sameContent: nodeSameContent,
  lstat: (p) => fs.promises.lstat(p),
  fsyncDir: nodeFsyncDir,
};

async function lstatOrNull(fsp: RunnerFs, p: string): Promise<LinkStat | null> {
  try {
    return await (fsp.lstat ? fsp.lstat(p) : fs.promises.lstat(p));
  } catch (err: any) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return null;
    throw err;
  }
}

async function statOrNull(fsp: RunnerFs, p: string): Promise<{ size: number; isDirectory(): boolean } | null> {
  try {
    return await fsp.stat(p);
  } catch {
    return null;
  }
}

function conflictError(to: string): Error {
  return new Error(`A different file already exists at ${to}; both files were left in place.`);
}

/**
 * Moves one file without ever deleting the source before an identical copy is
 * verified at the destination, and without ever overwriting a different file.
 * - Source gone, destination present: already moved by an earlier, interrupted run.
 * - Destination present: same size AND same bytes -> earlier complete copy, the
 *   source is removed; anything else is a conflict and both files are kept.
 * - Same filesystem: rename. Across devices (EXDEV): copy to `<to>.tidy-part`,
 *   flush, check the size, rename into place, check again, then remove the source.
 */
export async function moveFileVerified(fsp: RunnerFs, from: string, to: string): Promise<void> {
  // lstat: symlinks, folders and devices are never followed, moved or deleted.
  const source = await lstatOrNull(fsp, from);
  const existing = await lstatOrNull(fsp, to);
  if (source && !source.isFile()) {
    throw new Error(`${source.isSymbolicLink() ? 'Source is a symlink' : 'Source is not a regular file'}, left untouched: ${from}`);
  }
  if (existing && !existing.isFile()) {
    throw new Error(`${existing.isSymbolicLink() ? 'Destination is a symlink' : 'Destination is not a regular file'}; both paths were left in place: ${to}`);
  }
  if (!source) {
    if (existing) return; // already moved by an earlier, interrupted run
    throw new Error(`Source file is missing: ${from}`);
  }
  if (existing) {
    if (existing.dev === source.dev && existing.ino === source.ino) {
      throw new Error(`${to} and ${from} are the same file (a link); both paths were left in place.`);
    }
    const same = existing.size === source.size
      && await (fsp.sameContent ?? nodeSameContent)(from, to).catch(() => false);
    if (!same) throw conflictError(to);
    await fsp.unlink(from);
    return;
  }
  try {
    await fsp.rename(from, to);
    return;
  } catch (err: any) {
    if (err?.code !== 'EXDEV') throw err;
  }

  const partial = `${to}${PARTIAL_SUFFIX}`;
  // Stale partial copies are cleared by tidyOne before the video starts; never guess here.
  if (await lstatOrNull(fsp, partial)) throw new Error(`A leftover temporary copy is in the way: ${partial}`);
  try {
    await fsp.copyFile(from, partial);
    await (fsp.fsyncFile ?? nodeFsyncFile)(partial);
    const copied = await statOrNull(fsp, partial);
    if (!copied || copied.size !== source.size) throw new Error(`The copy of ${from} could not be verified.`);
    if (await lstatOrNull(fsp, to)) throw conflictError(to);
    await fsp.rename(partial, to);
  } catch (err) {
    try { await fsp.unlink(partial); } catch {}
    throw err;
  }
  try {
    // The rename must be durable before the source on the other filesystem goes away.
    await syncDir(fsp, path.dirname(to));
    const placed = await lstatOrNull(fsp, to);
    if (!placed || !placed.isFile() || placed.size !== source.size) throw new Error(`The copy of ${from} could not be verified.`);
  } catch (err) {
    // `to` is the copy this call just made and the source is intact: remove the copy.
    try { await fsp.unlink(to); } catch {}
    throw err;
  }
  await fsp.unlink(from);
}

/**
 * Removes `<to>.tidy-part` leftovers of an interrupted cross-device move, only in
 * the folder this video is about to be written to, and only when the matching
 * source is still there (so the partial copy is never the only copy).
 */
async function clearStalePartials(fsp: RunnerFs, item: TidyPlanItem): Promise<void> {
  for (const move of item.moves) {
    const partial = `${move.to}${PARTIAL_SUFFIX}`;
    const stale = await lstatOrNull(fsp, partial);
    if (!stale || !stale.isFile()) continue;
    const source = await lstatOrNull(fsp, move.from);
    if (source && source.isFile()) await fsp.unlink(partial);
  }
}

type ItemOutcome = { result: 'moved' } | { result: 'skipped' } | { result: 'error'; message: string };

/** An unfinished download whose partial files may be moved: not completed, not downloading, no stored file. */
function isIdleUnfinished(db: Database.Database, id: string, isBusy: (id: string) => boolean): boolean {
  const row = db.prepare('SELECT download_status AS status, local_video_path AS url FROM videos WHERE id = ?').get(id) as
    { status: string; url: string | null } | undefined;
  return !!row && row.status !== 'completed' && row.status !== 'downloading' && !row.url && !isBusy(id);
}

/**
 * True when every path an item moves, creates or removes is what its plan
 * says: a plain video id, each source directly in `fromDir`, each destination
 * directly in `toDir` (no `..` or separator smuggled in through a name).
 */
export function isTidyItemContained(item: TidyPlanItem): boolean {
  if (!isValidMediaId(item.id)) return false;
  const fromDir = path.resolve(item.fromDir);
  const toDir = path.resolve(item.toDir);
  return item.moves.every((move) => path.dirname(path.resolve(move.from)) === fromDir && path.dirname(path.resolve(move.to)) === toDir
    && isContained(fromDir, move.from) && isContained(toDir, move.to))
    && item.cleanupDirs.every((dir) => dir === item.fromDir || isContained(dir, item.fromDir));
}

async function tidyOne(db: Database.Database, item: TidyPlanItem, fsp: RunnerFs, isBusy: (id: string) => boolean): Promise<ItemOutcome> {
  if (!isTidyItemContained(item)) {
    return { result: 'error', message: `Video ${JSON.stringify(item.id).slice(0, 80)}: its files were left in place (a file name or id would leave its folder).` };
  }
  const partial = item.kind === 'partial';
  if (partial) {
    if (!isIdleUnfinished(db, item.id, isBusy)) return { result: 'skipped' };
  } else {
    const row = db.prepare('SELECT download_status AS status, local_video_path AS url FROM videos WHERE id = ?').get(item.id) as
      { status: string; url: string | null } | undefined;
    if (!row || row.status !== 'completed' || row.url !== item.oldVideoUrl || isBusy(item.id)) return { result: 'skipped' };
  }

  const createdDir = !(await statOrNull(fsp, item.toDir));
  const done: TidyMove[] = [];
  try {
    if (createdDir) {
      await fsp.mkdir(item.toDir, { recursive: true });
      // Make the new folder's entry durable before any source can be removed into it.
      await syncDir(fsp, path.dirname(item.toDir));
    }
    else await clearStalePartials(fsp, item);
    for (const move of item.moves) {
      // A download that starts meanwhile owns the files: stop here, and do not move
      // back the ones already in the folder it resumes from.
      if (partial && !isIdleUnfinished(db, item.id, isBusy)) return { result: 'skipped' };
      await moveFileVerified(fsp, move.from, move.to);
      done.push(move);
    }
    for (const move of item.moves) {
      const stat = await statOrNull(fsp, move.to);
      if (!stat || (move.size !== null && stat.size !== move.size)) throw new Error(`Moved file could not be verified: ${move.to}`);
    }
    if (!partial) db.transaction(() => {
      const result = db.prepare('UPDATE videos SET local_video_path = ?, local_thumbnail_path = ? WHERE id = ? AND local_video_path = ?')
        .run(item.newVideoUrl, item.newThumbUrl, item.id, item.oldVideoUrl);
      if (result.changes !== 1) throw new Error('The video changed while its files were being moved.');
    })();
  } catch (err: any) {
    const notRestored: string[] = [];
    for (const move of [...done].reverse()) {
      try {
        await moveFileVerified(fsp, move.to, move.from);
      } catch {
        notRestored.push(`${move.to} -> ${move.from}`);
      }
    }
    if (createdDir) {
      try { await fsp.rmdir(item.toDir); } catch {} // only succeeds on an empty folder
    }
    const message = err?.message || String(err);
    return { result: 'error', message: notRestored.length ? `${message} Could not move back: ${notRestored.join('; ')}` : message };
  }

  for (const dir of item.cleanupDirs) {
    try { await fsp.rmdir(dir); } catch {} // only succeeds on an empty folder
  }
  return { result: 'moved' };
}

type FixRow = { id: string; status: string; url: string | null };

/** DB-side readiness: nothing downloading, every stored path new-layout under this channel folder. */
function channelRowsReady(rows: FixRow[], channelFolder: string): boolean {
  return rows.every((r) => {
    if (r.status === 'downloading') return false;
    if (!r.url) return true;
    if (!isNewLayoutUrl(r.url, r.id)) return false;
    return storedUrlSegments(r.url)![0] === channelFolder;
  });
}

/**
 * Corrects a doubled custom save path once every video of the channel sits at
 * its final place. The disk probes yield to the event loop; the decision itself
 * is taken in one transaction that re-reads the rows (unchanged since the
 * probes) and compare-and-sets the old custom_save_path.
 */
async function applyChannelFix(db: Database.Database, fix: TidyChannelFix, fsx: PlannerFs, downloadsDir: string, isBusy: (id: string) => boolean): Promise<string | null> {
  const base = path.resolve(fix.from);
  const channelFolder = path.basename(base);
  const readRows = () => db.prepare('SELECT id, download_status AS status, local_video_path AS url FROM videos WHERE channel_id = ? ORDER BY id')
    .all(fix.channelId) as FixRow[];
  const rows = readRows();
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    if (r.url && isNewLayoutUrl(r.url, r.id)) {
      const [, videoFolder, fileName] = storedUrlSegments(r.url)!;
      if (!fsx.existsSync(path.join(base, videoFolder, fileName))) return 'a video is not in its final folder yet';
    }
    if ((i + 1) % 25 === 0) await yieldToEventLoop();
  }
  const problem = db.transaction((): string | null => {
    const now = readRows();
    const unchanged = now.length === rows.length && now.every((r, i) => r.id === rows[i]!.id && r.url === rows[i]!.url);
    if (!unchanged) return 'its videos changed during the run';
    if (!channelRowsReady(now, channelFolder)) return 'some of its videos are still in the old layout (see the problems above) or downloading';
    // Still this channel's folder alone (nothing shared or foreign appeared since the plan)?
    const blocker = doubledRepairBlocker(db, fix.channelId, fix.from, downloadsDir, fsx);
    if (blocker !== null) return `its folder can no longer be repaired: ${blocker}`;
    const changed = db.prepare('UPDATE channels SET custom_save_path = ? WHERE id = ? AND custom_save_path = ?').run(fix.to, fix.channelId, fix.from).changes === 1;
    return changed ? null : 'its save folder was changed meanwhile';
  })();
  // Same tick as the save path change: no download can start in between.
  if (problem === null) moveUnfinishedVideoFolders(db, fix, isBusy);
  return problem;
}

/**
 * After a doubled save path `<P>/<Chan>` was corrected to `<P>`, the channel
 * folder is `<P>/<Chan>` and the downloader looks for a video's folder there.
 * Video folders still in the old nested `<P>/<Chan>/<Chan>` hold partial files
 * of paused or interrupted downloads (completed videos were all moved before
 * the fix): move each one up, so resuming reuses its partial files and a cancel
 * removes them, instead of leaving them orphaned. Synchronous on purpose; never
 * overwrites a folder already there; a folder of a video being downloaded is
 * left alone. Then the nested folder is removed if it is empty.
 */
function moveUnfinishedVideoFolders(db: Database.Database, fix: TidyChannelFix, isBusy: (id: string) => boolean): void {
  const channelDir = path.resolve(fix.from);
  const nested = path.join(channelDir, path.basename(channelDir));
  const ids = new Map((db.prepare('SELECT id FROM videos WHERE channel_id = ?').all(fix.channelId) as { id: string }[])
    .map((r) => [folderIdOf(r.id), r.id] as const));
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(nested, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const folderId = entry.isDirectory() ? idFromVideoFolder(entry.name) : null;
    const id = folderId === null ? undefined : ids.get(folderId);
    if (id === undefined || isBusy(id)) continue;
    const from = path.join(nested, entry.name);
    const to = path.join(channelDir, entry.name);
    if (fs.existsSync(to)) {
      addLog(`Tidy library files: ${from} was left in place: ${to} already exists.`);
      continue;
    }
    try {
      fs.renameSync(from, to);
    } catch (err: any) {
      addLog(`Tidy library files: ${from} could not be moved to ${to}: ${err?.message || String(err)}`);
    }
  }
  try { fs.rmdirSync(nested); } catch {} // only succeeds on an empty folder
}

/** What the admin should do after a run that did not finish everything (null when nothing is left). */
function nextStepFor(status: TidyStatus): string | null {
  const steps: string[] = [];
  if (status.state === 'cancelled') steps.push('Tidying was cancelled: run it again to move the remaining videos.');
  if (status.state === 'failed') steps.push('Tidying stopped because of an error: check the server log, then run it again (videos already moved stay moved).');
  if (status.errors > 0) steps.push(`${status.errors} video(s) were left in place: fix the problems listed above, then run tidying again.`);
  if (status.channelProblems.length > 0 && status.state !== 'cancelled') {
    steps.push(`${status.channelProblems.length} channel(s) could not be repaired yet: run tidying again after fixing the problems listed above.`);
  }
  return steps.length ? steps.join(' ') : null;
}

/** Runs one tidy pass. Callers wanting a background run use startTidyRun (one at a time). */
export async function runTidy(deps: TidyRunDeps): Promise<TidyStatus> {
  const status: TidyStatus = { ...idleStatus(), state: 'running' };
  _g[G_TIDY_STATUS] = status;
  _g[G_TIDY_CANCEL] = false;
  const plannerFs = deps.plannerFs ?? nodePlannerFs;
  const fsp = deps.fsp ?? nodeRunnerFs;
  const isBusy = deps.isVideoBusy ?? ((id: string) => activeProcesses.has(id));
  const batchSize = Math.max(1, deps.batchSize ?? 25);
  const batchPauseMs = deps.batchPauseMs ?? 50;

  try {
    // Always plan fresh: never trust an older preview.
    const plan = await planTidyAsync(deps.db, { downloadsDir: deps.downloadsDir, fs: plannerFs });
    status.total = plan.items.length;
    for (let i = 0; i < plan.items.length; i++) {
      if (_g[G_TIDY_CANCEL]) {
        status.state = 'cancelled';
        break;
      }
      const item = plan.items[i]!;
      const outcome = await tidyOne(deps.db, item, fsp, isBusy);
      status.processed++;
      if (outcome.result === 'moved') status.moved++;
      else if (outcome.result === 'skipped') status.skipped++;
      else {
        status.errors++;
        status.lastError = outcome.message;
        if (status.errorDetails.length < ERROR_DETAILS_LIMIT) status.errorDetails.push({ id: item.id, title: item.title, message: outcome.message });
        addLog(`Tidy library files: "${item.title}" (${item.id}) was left in place: ${outcome.message}`);
      }
      // Moves are async, but planning/DB work is sync: yield every item, pause every batch.
      await new Promise((resolve) => ((i + 1) % batchSize === 0 ? setTimeout(resolve, batchPauseMs) : setImmediate(resolve)));
    }
    if (status.state === 'running') {
      for (const fix of plan.channelFixes) {
        const problem = await applyChannelFix(deps.db, fix, plannerFs, deps.downloadsDir, isBusy);
        if (problem === null) status.channelsFixed++;
        else {
          const channel = deps.db.prepare('SELECT title FROM channels WHERE id = ?').get(fix.channelId) as { title: string | null } | undefined;
          status.channelProblems.push({ channelId: fix.channelId, channel: channel?.title || fix.channelId, message: `Its doubled folder was not repaired: ${problem}.` });
        }
      }
      status.state = 'done';
    } else if (plan.channelFixes.length) {
      for (const fix of plan.channelFixes) {
        const channel = deps.db.prepare('SELECT title FROM channels WHERE id = ?').get(fix.channelId) as { title: string | null } | undefined;
        status.channelProblems.push({ channelId: fix.channelId, channel: channel?.title || fix.channelId, message: 'Its doubled folder was not repaired: the run was cancelled.' });
      }
    }
  } catch (err: any) {
    status.state = 'failed';
    status.lastError = err?.message || String(err);
  } finally {
    status.nextStep = nextStepFor(status);
    _g[G_TIDY_CANCEL] = false;
  }
  return getTidyStatus();
}

/** Starts a background run (one at a time, never during a library wipe). */
export function startTidyRun(deps: TidyRunDeps): { started: true } | { started: false; error: string } {
  if (isTidyRunning()) return { started: false, error: 'Tidying is already running.' };
  if (isWipeInProgress()) return { started: false, error: 'A library wipe is in progress. Try again when it has finished.' };
  _g[G_TIDY_STATUS] = { ...idleStatus(), state: 'running' };
  runTidy(deps).catch((err) => {
    _g[G_TIDY_STATUS] = { ...(_g[G_TIDY_STATUS] as TidyStatus), state: 'failed', lastError: err?.message || String(err) };
  });
  return { started: true };
}
