import path from 'path';
import { decodeChildOutput, killProcessTree, spawnInGroup, trackChild } from './processTree';
import { buildSpawnEnv, runProcessAsync } from './ytdlp';
import { UNREADABLE_FILE, type ImportKind } from '../../shared/mediaImports';

// What is inside a file an administrator adds, and how to make browsers play it.

// A playlist disguised as a video could make ffmpeg read other files or the
// network: only real containers are opened, from the disk.
export const SAFE_INPUT = ['-protocol_whitelist', 'file,pipe', '-format_whitelist', 'mov,matroska,webm,avi,mpegts,mpeg,asf,flv,mp3,aac,flac,ogg,wav,aiff'];
const PROBE_TIMEOUT_MS = 60_000;
const CONVERT_TIMEOUT_MS = 24 * 60 * 60 * 1000;

export interface ProbedFile {
  duration: number | null;
  video: { codec: string; width: number; height: number } | null;
  audio: { codec: string } | null;
  /** The place of the embedded picture among the video streams, or null. */
  coverIndex: number | null;
  /** Text subtitles, by position among the subtitle streams. */
  subtitles: Array<{ index: number; lang: string }>;
  /** Lower-case names; the container's tags win over those of a stream. */
  tags: Record<string, string>;
}

const TEXT_SUBTITLES = new Set(['subrip', 'ass', 'ssa', 'mov_text', 'webvtt', 'text']);

/** 'fre' and 'fra' are French: the players know languages by their two letters. */
const BIBLIOGRAPHIC: Record<string, string> = { fre: 'fr', ger: 'de', dut: 'nl', gre: 'el', chi: 'zh', cze: 'cs', rum: 'ro', slo: 'sk', per: 'fa', alb: 'sq', arm: 'hy', ice: 'is', mac: 'mk', may: 'ms', geo: 'ka', bur: 'my', wel: 'cy', baq: 'eu' };

function subtitleLanguage(tag: unknown): string {
  const lang = String(tag ?? '').toLowerCase().replace(/[^a-z-]/g, '').slice(0, 12);
  if (!lang) return 'und';
  try { return BIBLIOGRAPHIC[lang] ?? Intl.getCanonicalLocales(lang)[0] ?? lang; } catch { return lang; }
}

export function readProbe(raw: any): ProbedFile {
  const streams: any[] = Array.isArray(raw?.streams) ? raw.streams : [];
  const pictures = streams.filter((s) => s.codec_type === 'video');
  const cover = pictures.findIndex((s) => s.disposition?.attached_pic);
  const moving = pictures.find((s) => !s.disposition?.attached_pic);
  const audio = streams.find((s) => s.codec_type === 'audio');
  const tags: Record<string, string> = {};
  for (const source of [audio?.tags, moving?.tags, raw?.format?.tags]) {
    for (const [key, value] of Object.entries(source ?? {})) {
      const text = String(value ?? '').replace(/\u0000/g, '').trim();
      if (text) tags[key.toLowerCase()] = text;
    }
  }
  const duration = Number(raw?.format?.duration ?? moving?.duration ?? audio?.duration);
  // A filmed-upright phone video is stored lying down with a rotation.
  const turned = (moving?.side_data_list ?? []).some((d: any) => Math.abs(Number(d?.rotation)) % 180 === 90);
  const subtitles = streams.filter((s) => s.codec_type === 'subtitle')
    .map((s, index) => ({ index, lang: subtitleLanguage(s.tags?.language), codec: s.codec_name }))
    .filter((s) => TEXT_SUBTITLES.has(s.codec))
    .map(({ index, lang }) => ({ index, lang }));
  return {
    duration: Number.isFinite(duration) && duration > 0 ? duration : null,
    video: moving ? {
      codec: String(moving.codec_name ?? ''),
      width: Number(turned ? moving.height : moving.width) || 0,
      height: Number(turned ? moving.width : moving.height) || 0,
    } : null,
    audio: audio ? { codec: String(audio.codec_name ?? '') } : null,
    coverIndex: cover >= 0 ? cover : null,
    subtitles,
    tags,
  };
}

/** Throws when the file is not a readable video or audio file. */
export async function probeFile(file: string): Promise<ProbedFile> {
  const res = await runProcessAsync('ffprobe', [
    '-v', 'error', ...SAFE_INPUT, '-show_format', '-show_streams', '-of', 'json', '-i', file,
  ], buildSpawnEnv(), 20 * 1024 * 1024, PROBE_TIMEOUT_MS);
  let raw: unknown = null;
  try { raw = JSON.parse(res.stdout); } catch { /* told below */ }
  const probe = readProbe(raw);
  if (res.status !== 0 || (!probe.video && !probe.audio)) throw new Error(UNREADABLE_FILE);
  return probe;
}

export interface FilePlan {
  ext: string;
  /** The ffmpeg output options, or null when the file is kept exactly as it is. */
  args: string[] | null;
}

const WEB_VIDEO = new Set(['h264', 'hevc', 'vp8', 'vp9', 'av1']);
const MP4_AUDIO = new Set(['aac', 'mp3', 'opus', 'flac']);
const WEBM_VIDEO = new Set(['vp8', 'vp9', 'av1']);
const WEBM_AUDIO = new Set(['opus', 'vorbis']);
const LOSSLESS = /^(?:alac|pcm_|ape|wmalossless|tta)/;

/** What to store: the original whenever browsers play it, a copy in another container when that is enough, else a conversion. */
export function planFile(kind: ImportKind, probe: ProbedFile, ext: string): FilePlan {
  if (kind === 'video') {
    if (!probe.video) return planAudio(probe, ext, ['m4a']);
    const { codec } = probe.video;
    const audio = probe.audio?.codec ?? null;
    if (ext === 'webm' && WEBM_VIDEO.has(codec) && (!audio || WEBM_AUDIO.has(audio))) return { ext, args: null };
    const keepVideo = WEB_VIDEO.has(codec);
    const keepAudio = !audio || MP4_AUDIO.has(audio);
    if (ext === 'mp4' && keepVideo && keepAudio) return { ext, args: null };
    return {
      ext: 'mp4',
      args: [
        '-map', '0:v:0', '-map', '0:a?', '-sn', '-dn', '-map_chapters', '-1',
        ...(keepVideo ? ['-c:v', 'copy', ...(codec === 'hevc' ? ['-tag:v', 'hvc1'] : [])] : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p']),
        ...(keepAudio ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k']),
        '-movflags', '+faststart',
      ],
    };
  }
  return planAudio(probe, ext, kind === 'podcast' ? ['m4a', 'm4b', 'mp3', 'flac', 'ogg', 'oga', 'opus', 'weba', 'wav'] : ['m4a', 'mp3', 'flac', 'ogg', 'opus', 'wav']);
}

function planAudio(probe: ProbedFile, ext: string, kept: string[]): FilePlan {
  const codec = probe.audio?.codec ?? '';
  const home: Record<string, string[]> = {
    aac: ['m4a', 'm4b'], mp3: ['mp3'], flac: ['flac'], vorbis: ['ogg', 'oga'], opus: ['opus', 'ogg', 'oga', 'weba'],
    pcm_s16le: ['wav'], pcm_s24le: ['wav'],
  };
  if (!probe.video && home[codec]?.includes(ext) && kept.includes(ext)) return { ext, args: null };
  const only = ['-map', '0:a:0', '-vn', '-sn', '-dn'];
  const into: Record<string, string> = { aac: 'm4a', mp3: 'mp3', flac: 'flac', vorbis: 'ogg', opus: 'opus' };
  const target = into[codec];
  if (target && kept.includes(target)) return { ext: target, args: [...only, '-c:a', 'copy', ...(target === 'm4a' ? ['-movflags', '+faststart'] : [])] };
  if (LOSSLESS.test(codec) && kept.includes('flac')) return { ext: 'flac', args: [...only, '-c:a', 'flac'] };
  return { ext: 'm4a', args: [...only, '-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart'] };
}

/** Runs ffmpeg on one file and tells how far it is (0-100). */
export function convertFile(input: string, output: string, args: string[], duration: number | null, onProgress: (percent: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = decodeChildOutput(trackChild(spawnInGroup('ffmpeg', [
      '-v', 'error', '-nostdin', '-y', ...SAFE_INPUT, '-i', input, ...args, '-progress', 'pipe:1', output,
    ], { env: buildSpawnEnv() })));
    let errors = '';
    const timer = setTimeout(() => killProcessTree(child), CONVERT_TIMEOUT_MS);
    child.stdout?.on('data', (text) => {
      const at = [...String(text).matchAll(/out_time_us=(\d+)/g)].pop();
      if (at && duration) onProgress(Math.min(99, Math.floor(Number(at[1]) / 10_000 / duration)));
    });
    child.stderr?.on('data', (text) => { errors = (errors + text).slice(-2000); });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`The file could not be converted: ${errors.trim().split('\n').pop() || `ffmpeg stopped (${code})`}`));
    });
  });
}

async function runFfmpeg(args: string[]): Promise<boolean> {
  try {
    return (await runProcessAsync('ffmpeg', ['-v', 'error', '-nostdin', '-y', ...args], buildSpawnEnv(), undefined, 5 * 60_000)).status === 0;
  } catch {
    return false;
  }
}

const COVER_SIZE = ['-frames:v', '1', '-vf', "scale='min(1280,iw)':-2", '-q:v', '3'];

/** The picture inside a file, as a JPEG. */
export function extractCover(file: string, coverIndex: number, output: string): Promise<boolean> {
  return runFfmpeg([...SAFE_INPUT, '-i', file, '-map', `0:v:${coverIndex}`, ...COVER_SIZE, output]);
}

/** A frame of a video, a tenth of the way in. */
export function extractFrame(file: string, duration: number | null, output: string): Promise<boolean> {
  return runFfmpeg([...SAFE_INPUT, '-ss', String(Math.min(60, (duration ?? 0) / 10)), '-i', file, '-map', '0:v:0', ...COVER_SIZE, output]);
}

/** A picture given by someone, as a JPEG; false when it is not one. */
export function normalizeCover(file: string, output: string): Promise<boolean> {
  return runFfmpeg(['-protocol_whitelist', 'file,pipe', '-format_whitelist', 'jpeg_pipe,png_pipe,webp_pipe,gif,image2', '-i', file, ...COVER_SIZE, output]);
}

/** The text subtitles of a video, written next to it as `<base>.<lang>.vtt`. */
export async function extractSubtitles(file: string, probe: ProbedFile, dir: string, baseName: string): Promise<void> {
  const taken = new Set<string>();
  for (const { index, lang } of probe.subtitles.slice(0, 12)) {
    const name = taken.has(lang) ? `${lang}-${index}` : lang;
    taken.add(name);
    await runFfmpeg([...SAFE_INPUT, '-i', file, '-map', `0:s:${index}`, '-c:s', 'webvtt', path.join(dir, `${baseName}.${name}.vtt`)]);
  }
}
