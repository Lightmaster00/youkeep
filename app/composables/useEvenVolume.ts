import { onMounted, ref, watch, type Ref } from 'vue';
import { useDisplayPrefs } from './useDisplayPrefs';

const PATHS = { video: '/api/videos', music: '/api/music/tracks', podcast: '/api/podcasts/episodes' } as const;

/**
 * How much to lower what is playing (1 = as it is) so that everything plays at
 * about the same volume. Until the answer for a new item arrives the previous
 * one stays, so that the volume does not jump up in between.
 */
export function useEvenVolume(kind: keyof typeof PATHS, id: () => string | null | undefined, token?: () => string | undefined): Ref<number> {
  const { effective } = useDisplayPrefs();
  const gain = ref(1);
  let asked = 0;

  async function update() {
    const mine = ++asked;
    const current = id();
    if (!effective.value.evenVolume || !current) {
      gain.value = 1;
      return;
    }
    let gainDb = 0;
    try {
      const share = token?.();
      const answer = await $fetch<{ gainDb?: number }>(`${PATHS[kind]}/${encodeURIComponent(current)}/loudness`, share ? { query: { token: share } } : {});
      gainDb = Math.min(0, Number(answer?.gainDb) || 0);
    } catch {
      // Not measured, or not reachable: played as it is.
    }
    if (mine === asked) gain.value = 10 ** (gainDb / 20);
  }

  onMounted(() => { watch([id, () => effective.value.evenVolume], update, { immediate: true }); });
  return gain;
}
