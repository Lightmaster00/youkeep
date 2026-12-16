import { onBeforeUnmount, watch, type Ref } from 'vue';
import {
  claimMediaSession, isMediaSessionFree, releaseMediaSession, updateMediaSession,
  type MediaActions, type MediaSessionInfo, type MediaSessionOwner,
} from '~/utils/mediaSession';

/**
 * Shows a mini player on the lock screen and wires the system's buttons to it.
 * It takes the session when it plays, not when a track is merely loaded (one
 * is restored, paused, on every page load), and keeps it while paused so it
 * can be resumed from there.
 */
export function usePlayerMediaSession(who: MediaSessionOwner, player: {
  /** What is loaded, with an id that changes with it; null when nothing is. */
  current: () => (MediaSessionInfo & { id: string }) | null;
  isPlaying: Ref<boolean>;
  currentTime: Ref<number>;
  duration: () => number;
  rate?: Ref<number>;
  actions: MediaActions;
}) {
  function claim() {
    const info = player.current();
    if (!info) return;
    claimMediaSession(who, info, player.actions);
    sync();
  }

  function sync() {
    updateMediaSession(who, {
      playing: player.isPlaying.value, position: player.currentTime.value, duration: player.duration(), rate: player.rate?.value,
    });
  }

  /** On every time update: another player that closed may have left the session empty. */
  function keep() {
    if (player.isPlaying.value && isMediaSessionFree()) claim();
  }

  watch(() => [player.current()?.id, player.isPlaying.value] as const, ([id, playing]) => {
    if (!id) releaseMediaSession(who);
    else if (playing) claim();
    else sync();
  });
  if (player.rate) watch(player.rate, sync);
  onBeforeUnmount(() => releaseMediaSession(who));

  return { syncMediaSession: sync, keepMediaSession: keep };
}
