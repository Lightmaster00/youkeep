import type { LyricLine } from '#shared/lrc';

export interface SongLyrics { synced: LyricLine[] | null; plain: string | null; instrumental: boolean }

/** Whether lyrics are offered (asked once), and whether their panel is open. */
export function useLyrics() {
  const enabled = useState<boolean>('lyrics_enabled', () => false);
  const asked = useState<boolean>('lyrics_asked', () => false);
  const open = useState<boolean>('lyrics_open', () => false);

  async function ensureLoaded() {
    if (asked.value) return;
    asked.value = true;
    try {
      enabled.value = !!(await $fetch<{ enabled: boolean }>('/api/settings/lyrics'))?.enabled;
    } catch {
      asked.value = false;
    }
  }
  return { enabled, open, ensureLoaded };
}
