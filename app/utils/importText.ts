import { missingMeta, UNREADABLE_FILE, type ImportItem } from '#shared/mediaImports';

/** 3:05 or 1:02:03; '' when the length is unknown. */
export function formatDuration(seconds: number | null): string {
  if (!seconds) return '';
  const s = Math.round(seconds);
  const two = (n: number) => String(n).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
}

/** Why a file waits for the administrator. */
export function importReason(item: ImportItem, t: (key: string, params?: Record<string, unknown>) => string): string {
  if (item.status === 'failed') return item.error === UNREADABLE_FILE ? t('admin.addMediaUnreadable') : item.error ?? '';
  if (item.doubt === 'duplicate') return t('admin.addMediaDuplicate');
  const missing = missingMeta(item.meta);
  if (missing.length) return t('admin.addMediaMissing', { fields: missing.map((f) => (f === 'title' ? t('admin.mediaTitle') : t(`admin.importOwner.${item.kind}`))).join(', ') });
  return item.doubt === 'guessed' ? t('admin.addMediaGuessed') : '';
}
