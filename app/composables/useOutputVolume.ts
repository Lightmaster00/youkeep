import { watch, type Ref } from 'vue';
import { useSleepTimer } from './useSleepTimer';

/**
 * What an element really plays at: the volume the user chose, lowered to even
 * out a loud item (`gain`) and by the sleep timer's last seconds. The slider keeps showing the user's volume.
 * iPhones ignore an element's volume (the buttons decide): nothing is lowered there.
 */
export function useOutputVolume(el: Ref<HTMLMediaElement | null>, userVolume: Ref<number>, gain: Ref<number>) {
  const { fade } = useSleepTimer();

  const factor = () => fade.value * gain.value;

  function apply() {
    if (el.value) el.value.volume = Math.min(1, Math.max(0, userVolume.value * factor()));
  }

  /** On `volumechange`: something else than this composable moved the volume (a browser extension, the system). */
  function readBack() {
    if (!el.value || factor() <= 0) return;
    const expected = Math.min(1, Math.max(0, userVolume.value * factor()));
    if (Math.abs(el.value.volume - expected) > 0.01) userVolume.value = Math.min(1, el.value.volume / factor());
  }

  watch([el, userVolume, gain, fade], apply, { immediate: true, flush: 'sync' });
  return { readBack };
}
