import { computed } from 'vue';

/**
 * Stops whatever is playing (video, music, podcast, Short) after a delay or at
 * the end of the current item. One timer for the whole page: it survives
 * moving between pages and players, and a reload (which stops playback) ends it.
 */
export const SLEEP_MINUTES = [15, 30, 45, 60, 90] as const;
/** The volume goes down over these last seconds. */
export const SLEEP_FADE_SECONDS = 10;

let ticker: ReturnType<typeof setInterval> | null = null;

export function useSleepTimer() {
  const endsAt = useState<number | null>('sleep_timer_ends_at', () => null);
  const minutes = useState<number | null>('sleep_timer_minutes', () => null);
  const atEnd = useState<boolean>('sleep_timer_at_end', () => false);
  const remaining = useState<number>('sleep_timer_remaining', () => 0);
  /** 1, then down to 0 in the last seconds: the players multiply their volume by it. */
  const fade = useState<number>('sleep_timer_fade', () => 1);

  /** When it last stopped everything, for what was about to start by itself. */
  const firedAt = useState<number>('sleep_timer_fired_at', () => 0);

  const active = computed(() => endsAt.value !== null || atEnd.value);
  const remainingMinutes = computed(() => (endsAt.value === null ? null : Math.max(1, Math.ceil(remaining.value / 60))));

  function stopTicking() {
    if (ticker) clearInterval(ticker);
    ticker = null;
    document.removeEventListener('timeupdate', tick, true);
  }

  function cancel() {
    endsAt.value = null;
    minutes.value = null;
    atEnd.value = false;
    remaining.value = 0;
    fade.value = 1;
    if (typeof document !== 'undefined') stopTicking();
  }

  function tick() {
    if (endsAt.value === null) return;
    const left = (endsAt.value - Date.now()) / 1000;
    if (left <= 0) {
      for (const el of document.querySelectorAll<HTMLMediaElement>('video, audio')) {
        if (!el.paused) el.pause();
      }
      firedAt.value = Date.now();
      cancel();
      return;
    }
    remaining.value = left;
    fade.value = Math.min(1, left / SLEEP_FADE_SECONDS);
  }

  function start(after: number) {
    cancel();
    minutes.value = after;
    endsAt.value = Date.now() + after * 60_000;
    tick();
    ticker = setInterval(tick, 500);
    // A hidden tab slows its timers down, but not the events of what it plays.
    document.addEventListener('timeupdate', tick, true);
  }

  function startAtEnd() {
    cancel();
    atEnd.value = true;
  }

  /** Called by a player when an item ends: true when it must not go on to the next one. */
  function stopsHere(): boolean {
    if (!atEnd.value) return false;
    cancel();
    return true;
  }

  return { active, minutes, atEnd, remainingMinutes, fade, firedAt, start, startAtEnd, cancel, stopsHere };
}
