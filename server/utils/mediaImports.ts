import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { createError } from 'h3';
import type Database from 'better-sqlite3';
import { getDb } from './db';
import { getDownloadsDirState, isDirWritable } from './downloadFolders';
import { isWipeInProgress } from './libraryWipe';
import { correctMedia, fileMedia, isInLibrary, mediaLink, removeMedia } from './mediaFiling';
import { askYoutubeAbout, identifyFile, searchCandidates, type Identified, type ImportExtra } from './mediaIdentify';
import { convertFile, extractCover, extractFrame, extractSubtitles, normalizeCover, planFile, probeFile } from './mediaProbe';
import { getMusicDownloadsDir } from './musicDownloader';
import { getPodcastDownloadsDir } from './podcastDownloader';
import { isShuttingDown } from './processTree';
import { safeFetch } from './safeUrl';
import { badRequest } from './validation';
import {
  AUDIO_FILE_EXTENSIONS, emptyImportMeta, fileExtension, IMPORT_COVER_MAX_BYTES, IMPORT_EXTENSIONS, IMPORT_KINDS, missingMeta,
  type ImportCandidate, type ImportItem, type ImportKind, type ImportMeta, type ImportStatus,
} from '../../shared/mediaImports';

/**
 * Files an administrator adds. Each is received in parts, looked at by the
 * robot (mediaIdentify.ts) and filed (mediaFiling.ts) at once when the robot is
 * sure; otherwise it waits for the administrator. Everything is kept in the
 * database, so a restart loses nothing: two lanes, one file at a time each,
 * take what waits. A long conversion never holds back the identification.
 */

interface ImportRow {
  id: string; kind: ImportKind; asked_kind: ImportKind | null; status: ImportStatus; file_name: string; size: number; received: number;
  work_dir: string; duration: number | null; meta: string | null; extra: string | null; candidates: string | null; source: ImportItem['source'];
  doubt: ImportItem['doubt']; has_cover: number; error: string | null; media_id: string | null; created_at: number; updated_at: number;
}

/** Unfinished uploads nobody came back to. */
const ABANDONED_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
/** Done ones leave the list by themselves. */
const DONE_KEPT_MS = 30 * 24 * 60 * 60 * 1000;
const LIST_MAX = 500;
const FREE_SPACE_KEPT = 1024 ** 3;
const progress = new Map<string, number>();

const notFound = (): never => { throw createError({ statusCode: 404, statusMessage: 'Import not found.' }); };
const conflict = (message: string): never => { throw createError({ statusCode: 409, statusMessage: message }); };

function getRow(db: Database.Database, id: unknown): ImportRow {
  return (db.prepare('SELECT * FROM media_imports WHERE id = ?').get(String(id ?? '')) as ImportRow | undefined) ?? notFound();
}

function update(db: Database.Database, id: string, changes: Partial<Omit<ImportRow, 'id'>>): void {
  const entries = Object.entries({ ...changes, updated_at: Date.now() });
  db.prepare(`UPDATE media_imports SET ${entries.map(([key]) => `${key} = ?`).join(', ')} WHERE id = ?`).run(...entries.map(([, v]) => v), id);
}

const readMeta = (row: ImportRow): ImportMeta => ({ ...emptyImportMeta(), ...(row.meta ? JSON.parse(row.meta) : {}) });
const readExtra = (row: ImportRow): ImportExtra => (row.extra ? JSON.parse(row.extra) : {});
const readCandidates = (row: ImportRow): Identified['candidates'] => (row.candidates ? JSON.parse(row.candidates) : []);
const sourceFile = (row: ImportRow) => path.join(row.work_dir, `source.${fileExtension(row.file_name)}`);
const coverFile = (row: ImportRow) => path.join(row.work_dir, 'cover.jpg');
const frameFile = (row: ImportRow) => path.join(row.work_dir, 'frame.jpg');
/** has_cover: 1 is a real cover; this is only a frame, shown until the file is filed. */
const FRAME_ONLY = 2;

export function toItem(db: Database.Database, row: ImportRow): ImportItem {
  return {
    id: row.id, kind: row.kind, status: row.status, fileName: row.file_name, size: row.size, received: row.received, duration: row.duration,
    meta: readMeta(row), candidates: readCandidates(row).map(({ extra: _extra, ...c }): ImportCandidate => c), doubt: row.doubt, source: row.source,
    hasCover: row.has_cover > 0, progress: progress.get(row.id) ?? null, error: row.error,
    link: row.media_id ? mediaLink(db, row.kind, row.media_id) : null, createdAt: row.created_at,
  };
}

export function listImports(db: Database.Database): ImportItem[] {
  return (db.prepare('SELECT * FROM media_imports ORDER BY created_at DESC, id LIMIT ?').all(LIST_MAX) as ImportRow[]).map((row) => toItem(db, row));
}
export const getImport = (db: Database.Database, id: unknown): ImportItem => toItem(db, getRow(db, id));

// ---------------------------------------------------------------------------
// Receiving
// ---------------------------------------------------------------------------

/** The folder a file is received in: on the disk it will be filed on, so that filing is a rename. */
function receivingBase(fileName: string): string {
  if (AUDIO_FILE_EXTENSIONS.includes(fileExtension(fileName))) return getMusicDownloadsDir();
  const { dir, blockedReason } = getDownloadsDirState();
  if (blockedReason) throw createError({ statusCode: 503, statusMessage: blockedReason });
  return dir;
}

export async function createImport(db: Database.Database, body: Record<string, unknown>): Promise<ImportItem> {
  const fileName = typeof body.fileName === 'string' ? path.basename(body.fileName.replace(/\\/g, '/')).normalize('NFC').trim() : '';
  const size = Number(body.size);
  const asked = body.kind === undefined || body.kind === null || body.kind === '' ? null : body.kind as ImportKind;
  if (!fileName || fileName.length > 400) badRequest('fileName is required.');
  if (!IMPORT_EXTENSIONS.includes(fileExtension(fileName))) badRequest('This kind of file cannot be added.');
  if (!Number.isSafeInteger(size) || size <= 0) badRequest('size must be a positive integer.');
  if (asked && !IMPORT_KINDS.includes(asked)) badRequest('Unknown kind.');

  const base = receivingBase(fileName);
  // Room for the file and its converted copy.
  const disk = await fs.promises.statfs(base).catch(() => null);
  if (disk && disk.bavail * disk.bsize < size * 2 + FREE_SPACE_KEPT) throw createError({ statusCode: 507, statusMessage: 'Not enough free disk space for this file.' });

  const id = crypto.randomUUID();
  const workDir = path.join(base, '.youkeep-imports', id);
  await fs.promises.mkdir(workDir, { recursive: true });
  const now = Date.now();
  const audio = AUDIO_FILE_EXTENSIONS.includes(fileExtension(fileName));
  db.prepare(`
    INSERT INTO media_imports (id, kind, asked_kind, status, file_name, size, work_dir, created_at, updated_at) VALUES (?, ?, ?, 'uploading', ?, ?, ?, ?, ?)
  `).run(id, asked ?? (audio ? 'music' : 'video'), asked, fileName, size, workDir, now, now);
  return getImport(db, id);
}

const receiving = new Set<string>();

/**
 * Adds one part at `offset`. A part that does not start where the file stops
 * is refused with the right place, and the browser goes on from there.
 */
export async function receivePart(db: Database.Database, id: unknown, offset: number, parts: AsyncIterable<Buffer>, length: number): Promise<ImportItem> {
  const row = getRow(db, id);
  if (row.status !== 'uploading') conflict('This file has already been received.');
  if (receiving.has(row.id)) conflict('Another part of this file is being received.');
  if (offset !== row.received) throw createError({ statusCode: 409, statusMessage: 'Wrong offset.', data: { received: row.received } });
  if (length <= 0 || offset + length > row.size) badRequest('This part goes past the end of the file.');
  receiving.add(row.id);
  try {
    const file = await fs.promises.open(sourceFile(row), offset === 0 ? 'w' : 'r+');
    let at = offset;
    try {
      for await (const part of parts) {
        if (at + part.length > offset + length) badRequest('This part is longer than announced.');
        await file.write(part, 0, part.length, at);
        at += part.length;
      }
    } finally {
      await file.close();
    }
    if (at !== offset + length) badRequest('This part was cut.');
    update(db, row.id, at === row.size ? { received: at, status: 'analysing' } : { received: at });
  } finally {
    receiving.delete(row.id);
  }
  wakeImports();
  return getImport(db, row.id);
}

// ---------------------------------------------------------------------------
// The administrator's answers
// ---------------------------------------------------------------------------

const TEXT_LIMITS = { title: 500, owner: 200, album: 300, genre: 60, description: 20_000 } as const;

/** What a form sends, checked; fields it leaves out keep their value. */
export function readMetaBody(body: Record<string, unknown>, before: ImportMeta): ImportMeta {
  const meta = { ...before };
  for (const [key, max] of Object.entries(TEXT_LIMITS) as [keyof typeof TEXT_LIMITS, number][]) {
    if (body[key] === undefined) continue;
    if (typeof body[key] !== 'string' || (body[key] as string).length > max) badRequest(`${key} must be a text of at most ${max} characters.`);
    meta[key] = key === 'description' ? (body[key] as string) : (body[key] as string).replace(/\s+/g, ' ').trim();
  }
  if (body.date !== undefined) {
    const date = body.date;
    const valid = typeof date === 'string' && (date === '' || (/^\d{4}(-\d{2}(-\d{2})?)?$/.test(date) && Number(date.slice(0, 4)) >= 1000 && !Number.isNaN(Date.parse(date))
      && (date.length < 10 || new Date(date).toISOString().startsWith(date))));
    if (!valid) badRequest('date must be YYYY, YYYY-MM or YYYY-MM-DD.');
    meta.date = date as string;
  }
  for (const key of ['trackNumber', 'season', 'episode'] as const) {
    if (body[key] === undefined) continue;
    const value = body[key] === null || body[key] === '' ? null : Number(body[key]);
    if (value !== null && (!Number.isInteger(value) || value < 0 || value > 99_999)) badRequest(`${key} must be a whole number.`);
    meta[key] = value;
  }
  if (body.isShort !== undefined) {
    if (typeof body.isShort !== 'boolean') badRequest('isShort must be true or false.');
    meta.isShort = body.isShort as boolean;
  }
  return meta;
}

/** The form of a file: corrections, and `file: true` to put it in the library. A filed one is corrected at once. */
export async function answerImport(db: Database.Database, id: unknown, body: Record<string, unknown>): Promise<ImportItem> {
  const row = getRow(db, id);
  if (!['needs_info', 'done', 'failed'].includes(row.status)) conflict('This file is still being worked on.');
  const before = readMeta(row);
  const meta = readMetaBody(body, before);
  const extra = readExtra(row);
  // Another song or album than the one found in the catalogue: its cover is not this one's.
  if (row.kind === 'music' && (meta.album !== before.album || meta.owner !== before.owner)) {
    delete extra.collectionId;
    delete extra.coverUrl;
    delete extra.albumType;
  }
  const filing = body.file === true;
  if ((filing || row.status === 'done') && missingMeta(meta).length) badRequest('A title and a name are required.');

  if (row.status === 'done') {
    if (!row.media_id || !(await correctMedia(db, row.kind, row.media_id, meta, extra))) conflict('This media is no longer in the library.');
    update(db, row.id, { meta: JSON.stringify(meta), extra: JSON.stringify(extra), source: 'manual' });
    return getImport(db, row.id);
  }

  const kind = body.kind === undefined ? row.kind : body.kind as ImportKind;
  if (!IMPORT_KINDS.includes(kind)) badRequest('Unknown kind.');
  const source = JSON.stringify(meta) === JSON.stringify(before) ? row.source : 'manual';
  update(db, row.id, { kind, meta: JSON.stringify(meta), extra: JSON.stringify(extra), source, ...(filing ? { status: 'filing', error: null } : {}) });
  if (filing) wakeImports();
  return getImport(db, row.id);
}

/** The form is filled from one of the results offered. */
export async function chooseCandidate(db: Database.Database, id: unknown, candidateId: unknown): Promise<ImportItem> {
  const row = getRow(db, id);
  if (!['needs_info', 'failed'].includes(row.status)) conflict('This file is not waiting for an answer.');
  const choice = readCandidates(row).find((c) => c.id === candidateId) ?? notFound();
  let meta: ImportMeta = { ...readMeta(row), title: choice.title, owner: choice.owner, album: choice.album || readMeta(row).album, date: choice.date || readMeta(row).date };
  let extra = choice.extra;
  if (choice.source === 'youtube') {
    const known = await askYoutubeAbout(choice.id, meta);
    if (known) ({ meta, extra } = known);
  }
  // The row may have changed while YouTube was asked.
  if (getRow(db, row.id).status !== row.status) conflict('This file is not waiting for an answer.');
  update(db, row.id, { meta: JSON.stringify(meta), extra: JSON.stringify(extra), source: choice.source, doubt: isInLibrary(db, row.kind, meta, row.duration, extra.youtubeId) ? 'duplicate' : null });
  return getImport(db, row.id);
}

export async function searchAgain(db: Database.Database, id: unknown, text: string): Promise<ImportItem> {
  const row = getRow(db, id);
  if (!['needs_info', 'failed'].includes(row.status)) conflict('This file is not waiting for an answer.');
  const found = await searchCandidates(row.kind, text);
  update(db, row.id, { candidates: JSON.stringify(found) });
  return getImport(db, row.id);
}

/** A cover chosen by the administrator. */
export async function setCover(db: Database.Database, id: unknown, picture: Buffer): Promise<ImportItem> {
  const row = getRow(db, id);
  if (!['needs_info', 'failed'].includes(row.status)) conflict('This file is not waiting for an answer.');
  if (picture.length > IMPORT_COVER_MAX_BYTES) badRequest('This picture is too large.');
  const given = path.join(row.work_dir, 'cover.upload');
  await fs.promises.writeFile(given, picture);
  const ok = await normalizeCover(given, path.join(row.work_dir, 'cover.new.jpg'));
  await fs.promises.rm(given, { force: true });
  if (!ok) badRequest('This is not a readable picture.');
  await fs.promises.rename(path.join(row.work_dir, 'cover.new.jpg'), coverFile(row));
  update(db, row.id, { has_cover: 1 });
  return getImport(db, row.id);
}

export function importCover(db: Database.Database, id: unknown): string | null {
  const row = getRow(db, id);
  const picture = row.has_cover === FRAME_ONLY ? frameFile(row) : coverFile(row);
  return row.has_cover && fs.existsSync(picture) ? picture : null;
}

/** Looks at the file again from the start. */
export function retryImport(db: Database.Database, id: unknown): ImportItem {
  const row = getRow(db, id);
  if (!['needs_info', 'failed'].includes(row.status)) conflict('This file is not waiting for an answer.');
  update(db, row.id, { status: 'analysing', error: null });
  wakeImports();
  return getImport(db, row.id);
}

/** Takes a file off the list; `media` also takes what was filed out of the library. */
export async function removeImport(db: Database.Database, id: unknown, media: boolean): Promise<void> {
  const row = getRow(db, id);
  if (row.status === 'filing' || row.status === 'analysing') conflict('This file is still being worked on.');
  if (receiving.has(row.id)) conflict('Another part of this file is being received.');
  if (media && row.media_id) await removeMedia(db, row.kind, row.media_id);
  db.prepare('DELETE FROM media_imports WHERE id = ?').run(row.id);
  await removeWorkDir(row);
}

async function removeWorkDir(row: ImportRow): Promise<void> {
  // Only ever a folder made by createImport.
  if (path.basename(row.work_dir) !== row.id || path.basename(path.dirname(row.work_dir)) !== '.youkeep-imports') return;
  await fs.promises.rm(row.work_dir, { recursive: true, force: true }).catch((err) => console.error(`[imports] ${row.work_dir} could not be removed:`, err));
  await fs.promises.rmdir(path.dirname(row.work_dir)).catch(() => {});
}

/** Names the library already has, for the form to complete. */
export function suggestOwners(db: Database.Database, kind: ImportKind): string[] {
  const sql = { video: 'SELECT title AS name FROM channels', music: 'SELECT name FROM music_artists', podcast: 'SELECT title AS name FROM podcast_shows' }[kind];
  return (db.prepare(`${sql} ORDER BY name COLLATE NOCASE LIMIT 2000`).all() as Array<{ name: string }>).map((r) => r.name);
}

// ---------------------------------------------------------------------------
// The robot
// ---------------------------------------------------------------------------

/** Swapped in tests. */
export const importDeps = {
  async fetchPicture(url: string): Promise<Buffer | null> {
    const res = await safeFetch(url, { allowPrivate: false, signal: AbortSignal.timeout(20_000) });
    if (!res.ok || !(res.headers.get('content-type') ?? '').startsWith('image/')) return null;
    const data = Buffer.from(await res.arrayBuffer());
    return data.length > 0 && data.length <= IMPORT_COVER_MAX_BYTES ? data : null;
  },
};

async function analyse(db: Database.Database, row: ImportRow): Promise<void> {
  const file = sourceFile(row);
  const probe = await probeFile(file);
  const found = await identifyFile(row.file_name, probe, row.asked_kind);
  const hasCover = row.has_cover === 1 || (probe.coverIndex !== null && await extractCover(file, probe.coverIndex, coverFile(row)));
  const doubt = isInLibrary(db, found.kind, found.meta, probe.duration, found.extra.youtubeId) ? 'duplicate' : found.doubt;
  const ready = !doubt && missingMeta(found.meta).length === 0;
  // A frame tells the administrator which video this is.
  const hasFrame = !ready && !hasCover && !!probe.video && await extractFrame(file, probe.duration, frameFile(row));
  update(db, row.id, {
    kind: found.kind, duration: probe.duration, meta: JSON.stringify(found.meta), extra: JSON.stringify(found.extra), candidates: JSON.stringify(found.candidates),
    source: found.source, doubt, has_cover: hasCover ? 1 : hasFrame ? FRAME_ONLY : 0, error: null, status: ready ? 'filing' : 'needs_info',
  });
}

/** The cover of a filed media: the chosen or embedded one, else the one found online, else (videos) a frame. */
async function findCover(row: ImportRow, extra: ImportExtra): Promise<string | null> {
  const cover = coverFile(row);
  if (row.has_cover === 1 && fs.existsSync(cover)) return cover;
  const fallback = extra.youtubeId && row.kind === 'video' ? `https://i.ytimg.com/vi/${extra.youtubeId}/hqdefault.jpg` : null;
  for (const url of [extra.coverUrl, fallback]) {
    if (!url) continue;
    const picture = await importDeps.fetchPicture(url).catch(() => null);
    if (!picture) continue;
    const given = path.join(row.work_dir, 'cover.upload');
    await fs.promises.writeFile(given, picture);
    if (await normalizeCover(given, cover)) return cover;
  }
  return row.kind === 'video' && await extractFrame(sourceFile(row), row.duration, cover) ? cover : null;
}

async function file(db: Database.Database, row: ImportRow): Promise<void> {
  const base = { video: () => getDownloadsDirState().dir, music: getMusicDownloadsDir, podcast: getPodcastDownloadsDir }[row.kind]();
  if (!isDirWritable(base)) throw new Error(`The folder ${base} is missing or not writable.`);
  const meta = readMeta(row);
  const extra = readExtra(row);
  const input = sourceFile(row);
  const probe = await probeFile(input);
  const ext = fileExtension(row.file_name);
  const plan = planFile(row.kind, probe, ext);
  const cover = await findCover(row, extra);
  let ready = input;
  if (plan.args) {
    ready = path.join(row.work_dir, `ready.${plan.ext}`);
    progress.set(row.id, 0);
    await convertFile(input, ready, plan.args, probe.duration, (percent) => progress.set(row.id, percent));
  }
  const mediaId = await fileMedia(db, row.kind, meta, extra, {
    file: ready, ext: plan.ext, cover, duration: probe.duration,
    subtitles: probe.subtitles.length ? (dir, baseName) => extractSubtitles(input, probe, dir, baseName) : undefined,
  });
  update(db, row.id, { status: 'done', media_id: mediaId, error: null, doubt: null, candidates: null });
  await removeWorkDir(row);
}

const lanes = new Map<ImportStatus, Promise<void>>();

function runLane(status: 'analysing' | 'filing', work: (db: Database.Database, row: ImportRow) => Promise<void>): void {
  if (lanes.has(status)) return;
  const lane = (async () => {
    while (!isShuttingDown()) {
      const db = getDb();
      if (!db.open) return;
      if (isWipeInProgress()) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        continue;
      }
      const row = db.prepare('SELECT * FROM media_imports WHERE status = ? ORDER BY updated_at, id LIMIT 1').get(status) as ImportRow | undefined;
      if (!row) return;
      try {
        await work(db, row);
      } catch (err: any) {
        // Stopped with the server: taken again at the next start.
        if (isShuttingDown() || !db.open) return;
        console.error(`[imports] ${row.file_name}:`, err);
        update(db, row.id, { status: 'failed', error: String(err?.message ?? err).slice(0, 500) });
      } finally {
        progress.delete(row.id);
      }
      if (status === 'analysing') wakeImports();
    }
  })().catch((err) => console.error('[imports] The robot stopped:', err)).finally(() => {
    lanes.delete(status);
  });
  lanes.set(status, lane);
}

/** Starts what waits; does nothing when the robot is already at it. */
export function wakeImports(): void {
  runLane('analysing', analyse);
  runLane('filing', file);
}

/** Resolves once nothing waits for the robot (tests). */
export async function whenImportsIdle(): Promise<void> {
  while (lanes.size > 0) await Promise.all(lanes.values());
}

/** At startup: what was interrupted goes on, what was abandoned goes away. */
export async function resumeImports(db: Database.Database = getDb(), now = Date.now()): Promise<void> {
  const old = db.prepare("SELECT * FROM media_imports WHERE (status = 'uploading' AND updated_at < ?) OR (status = 'done' AND updated_at < ?)")
    .all(now - ABANDONED_AFTER_MS, now - DONE_KEPT_MS) as ImportRow[];
  for (const row of old) {
    db.prepare('DELETE FROM media_imports WHERE id = ?').run(row.id);
    await removeWorkDir(row);
  }
  wakeImports();
}
