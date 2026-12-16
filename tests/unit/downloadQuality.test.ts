import { describe, it, expect } from 'vitest';
import { buildFormatArgs, isValidDownloadQuality, resolveDownloadQuality, DOWNLOAD_QUALITIES } from '../../server/utils/downloadQuality';
import { createTestDb } from '../helpers/testDb';

describe('buildFormatArgs', () => {
  it('keeps the historical selector for "best", with and without ffmpeg', () => {
    expect(buildFormatArgs('best', true)).toEqual({ args: ['-f', 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best'], audioOnly: false });
    expect(buildFormatArgs('best', false)).toEqual({ args: ['-f', 'best[ext=mp4]/best'], audioOnly: false });
  });

  it.each(['2160', '1440', '1080', '720', '480', '360'])('caps the height at %s with ffmpeg and ends with an uncapped /best fallback', (q) => {
    const { args, audioOnly } = buildFormatArgs(q, true);
    expect(audioOnly).toBe(false);
    expect(args[0]).toBe('-f');
    expect(args[1]).toBe(`bestvideo[height<=${q}][ext=mp4]+bestaudio[ext=m4a]/best[height<=${q}][ext=mp4]/best[height<=${q}]/best`);
  });

  it.each(['2160', '1440', '1080', '720', '480', '360'])('falls back to a progressive format under %s without ffmpeg', (q) => {
    const { args, audioOnly } = buildFormatArgs(q, false);
    expect(audioOnly).toBe(false);
    expect(args[1]).toBe(`best[height<=${q}][ext=mp4]/best[height<=${q}]/best`);
  });

  it('caps the width of a short: it is vertical, so 720p is 720 wide', () => {
    expect(buildFormatArgs('720', true, true).args[1]).toBe('bestvideo[width<=720][ext=mp4]+bestaudio[ext=m4a]/best[width<=720][ext=mp4]/best[width<=720]/best');
    expect(buildFormatArgs('720', false, true).args[1]).toBe('best[width<=720][ext=mp4]/best[width<=720]/best');
  });

  it('builds the audio-only selector with the m4a conversion flags', () => {
    expect(buildFormatArgs('audio', true)).toEqual({ args: ['-f', 'bestaudio[ext=m4a]/bestaudio/best', '-x', '--audio-format', 'm4a'], audioOnly: true });
  });

  it('refuses audio-only without ffmpeg (the caller falls back to the default)', () => {
    expect(() => buildFormatArgs('audio', false)).toThrow(/ffmpeg/);
  });

  it('refuses anything outside the known list', () => {
    for (const bad of ['4k', '0', '-720', '1080p', '', 'BEST', 'video']) {
      expect(() => buildFormatArgs(bad, true), bad).toThrow();
      expect(isValidDownloadQuality(bad), bad).toBe(false);
    }
    for (const q of DOWNLOAD_QUALITIES) expect(isValidDownloadQuality(q)).toBe(true);
  });
});

describe('resolveDownloadQuality', () => {
  it('prefers the channel choice, then the global setting, then "best"', () => {
    const db = createTestDb();
    db.prepare("INSERT INTO channels (id, title, created_at) VALUES ('c1', 'Chan', 0)").run();
    db.prepare("INSERT INTO channels (id, title, download_quality, created_at) VALUES ('c2', 'Chan', '720', 0)").run();

    expect(resolveDownloadQuality(db, 'c1')).toBe('best'); // no choice anywhere
    expect(resolveDownloadQuality(db, 'c2')).toBe('720'); // channel wins
    db.prepare("INSERT INTO settings (key, value) VALUES ('default_download_quality', '480')").run();
    expect(resolveDownloadQuality(db, 'c1')).toBe('480'); // global default applies
    expect(resolveDownloadQuality(db, 'c2')).toBe('720'); // still overridden by the channel
    db.prepare("UPDATE channels SET download_quality = 'nonsense' WHERE id = 'c2'").run();
    expect(resolveDownloadQuality(db, 'c2')).toBe('480'); // an invalid stored value is ignored
  });

  it('falls back to "best" when the settings table has no entry', () => {
    const db = createTestDb();
    expect(resolveDownloadQuality(db, null)).toBe('best');
    expect(resolveDownloadQuality(db, undefined)).toBe('best');
  });
});
