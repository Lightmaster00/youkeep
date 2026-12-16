import { defineEventHandler } from 'h3';
import { requireAdmin } from '../../../utils/auth';
import { isFfmpegAvailable } from '../../../utils/downloader';
import { DOWNLOAD_QUALITIES, FALLBACK_DOWNLOAD_QUALITY, isValidDownloadQuality } from '../../../utils/downloadQuality';

/** The global default download quality for channels without their own choice. */
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const db = getDb();
  const row = db.prepare("SELECT value FROM settings WHERE key = 'default_download_quality'").get() as { value?: string } | undefined;
  return {
    quality: isValidDownloadQuality(row?.value) ? row!.value : FALLBACK_DOWNLOAD_QUALITY,
    qualities: DOWNLOAD_QUALITIES,
    // Audio-only needs ffmpeg; the UI greys the option out with this reason.
    ffmpegAvailable: isFfmpegAvailable(),
  };
});