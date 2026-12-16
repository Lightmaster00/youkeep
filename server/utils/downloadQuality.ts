/**
 * Per-channel download quality (and the global default).
 *
 * Each channel picks a maximum resolution or audio-only; a channel without a
 * choice falls back to the global `default_download_quality` setting, which
 * itself falls back to 'best'. The choice only applies to downloads that have
 * not started yet: changing it never re-downloads anything.
 */

export const DOWNLOAD_QUALITIES = ['best', '2160', '1440', '1080', '720', '480', '360', 'audio'] as const;
export type DownloadQuality = (typeof DOWNLOAD_QUALITIES)[number];

/** The global default when neither the channel nor the setting says otherwise. */
export const FALLBACK_DOWNLOAD_QUALITY: DownloadQuality = 'best';

export function isValidDownloadQuality(value: unknown): value is DownloadQuality {
  return typeof value === 'string' && (DOWNLOAD_QUALITIES as readonly string[]).includes(value);
}

/**
 * Builds the yt-dlp format arguments for a quality. Pure and exported so it
 * can be tested alone; `downloadVideoFile` is its only caller.
 *
 * - 'best' keeps the historical selector, unchanged.
 * - A height cap ends with an uncapped `/best`: a video that has no format
 *   under the cap still downloads instead of failing (rule 2 of the spec).
 * - A short is vertical: "720p" is its width, so that is the side capped.
 * - Audio-only takes the sound of a muxed format when there is no audio stream.
 * - Audio-only needs ffmpeg to mux/convert; without it this throws and the
 *   caller falls back to the default quality.
 */
export function buildFormatArgs(quality: string, ffmpegAvailable: boolean, isShort = false): { args: string[]; audioOnly: boolean } {
  if (quality === 'audio') {
    if (!ffmpegAvailable) throw new Error('Audio-only downloads require ffmpeg.');
    return { args: ['-f', 'bestaudio[ext=m4a]/bestaudio/best', '-x', '--audio-format', 'm4a'], audioOnly: true };
  }
  if (quality === 'best') {
    return ffmpegAvailable
      ? { args: ['-f', 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best'], audioOnly: false }
      : { args: ['-f', 'best[ext=mp4]/best'], audioOnly: false };
  }
  const height = Number(quality);
  if (!isValidDownloadQuality(quality) || !Number.isInteger(height) || height <= 0) {
    throw new Error(`Unknown download quality: ${JSON.stringify(String(quality)).slice(0, 40)}`);
  }
  const cap = `[${isShort ? 'width' : 'height'}<=${height}]`;
  // With ffmpeg the video+audio streams are merged; without it only a
  // progressive (muxed) format under the cap can be picked.
  return ffmpegAvailable
    ? { args: ['-f', `bestvideo${cap}[ext=mp4]+bestaudio[ext=m4a]/best${cap}[ext=mp4]/best${cap}/best`], audioOnly: false }
    : { args: ['-f', `best${cap}[ext=mp4]/best${cap}/best`], audioOnly: false };
}

/**
 * The quality a channel downloads at: its own choice, else the global
 * `default_download_quality` setting, else 'best'. An invalid stored value is
 * ignored (it can only come from an older build) and falls through.
 */
export function resolveDownloadQuality(db: { prepare(sql: string): { get(...params: unknown[]): any } }, channelId: string | null | undefined): DownloadQuality {
  if (channelId) {
    const row = db.prepare('SELECT download_quality FROM channels WHERE id = ?').get(channelId) as { download_quality?: string | null } | undefined;
    if (isValidDownloadQuality(row?.download_quality)) return row.download_quality;
  }
  try {
    const setting = db.prepare("SELECT value FROM settings WHERE key = 'default_download_quality'").get() as { value?: string } | undefined;
    if (isValidDownloadQuality(setting?.value)) return setting.value;
  } catch {
    // A test database without the settings table: fall through to the default.
  }
  return FALLBACK_DOWNLOAD_QUALITY;
}
