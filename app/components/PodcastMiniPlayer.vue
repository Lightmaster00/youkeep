<template>
  <audio
    ref="audioElRef"
    class="podcast-mini-player-audio"
    preload="metadata"
    @timeupdate="onTimeUpdate"
    @loadedmetadata="onLoadedMetadata"
    @durationchange="onLoadedMetadata"
    @seeked="onSeeked"
    @ended="onEnded"
    @play="onPlay"
    @pause="onPause"
    @error="onAudioError"
  ></audio>

  <div v-if="showBar && currentEpisode" class="podcast-mini-player">
    <img :src="artUrl(currentEpisode.show_cover_url) || fallbackCover" @error="handleCoverError" class="podcast-mini-player-cover" alt="" />

    <div class="podcast-mini-player-info">
      <span class="podcast-mini-player-title">{{ currentEpisode.title }}</span>
      <span class="podcast-mini-player-show">{{ currentEpisode.show_title || '' }}</span>
    </div>

    <div class="podcast-mini-player-controls">
      <button @click="skipBack" class="podcast-mini-player-btn podcast-mini-player-skip-btn" :title="t('podcasts.player.back')" :aria-label="t('podcasts.player.back')">
        <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="1 4 1 10 7 10"></polyline><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"></path></svg>
        <span class="podcast-mini-player-skip-label">15</span>
      </button>
      <button type="button" @click="togglePlay" class="podcast-mini-player-btn podcast-mini-player-play-btn" :title="isPlaying ? t('music.pause') : t('music.play')" :aria-label="isPlaying ? t('music.pause') : t('music.play')">
        <svg v-if="isPlaying" xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="currentColor" stroke="none"><rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect></svg>
        <svg v-else xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="currentColor" stroke="none"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
      </button>
      <button @click="skipForward" class="podcast-mini-player-btn podcast-mini-player-skip-btn" :title="t('podcasts.player.forward')" :aria-label="t('podcasts.player.forward')">
        <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"></polyline><path d="M20.49 15a9 9 0 1 1-2.13-9.36L23 10"></path></svg>
        <span class="podcast-mini-player-skip-label">30</span>
      </button>
    </div>

    <div class="podcast-mini-player-progress-row">
      <span class="podcast-mini-player-time" aria-hidden="true">{{ formatPodcastTime(currentTime) }}</span>
      <!-- A real slider: Arrow keys, Home/End and screen readers work. -->
      <input
        type="range"
        class="podcast-mini-player-seek"
        data-testid="podcast-seek"
        min="0"
        :max="Math.max(0, Math.floor(displayDuration))"
        step="1"
        :value="Math.floor(currentTime)"
        :aria-label="t('podcasts.player.seek')"
        :aria-valuetext="t('podcasts.player.seekValue', { current: formatPodcastTime(currentTime), total: formatPodcastTime(displayDuration) })"
        :disabled="displayDuration <= 0"
        @input="onSeekInput"
      />
      <span class="podcast-mini-player-time" aria-hidden="true">{{ formatPodcastTime(displayDuration) }}</span>
    </div>

    <div class="podcast-mini-player-extra-controls">
      <select
        class="podcast-mini-player-rate"
        :value="playbackRate"
        @change="onRateChange"
        :title="t('podcasts.player.speed')"
        :aria-label="t('podcasts.player.speed')"
      >
        <option v-for="rate in PLAYBACK_RATES" :key="rate" :value="rate">{{ t('podcasts.player.rate', { rate: rate.toLocaleString(locale) }) }}</option>
      </select>
      <SleepTimerMenu kind="episode" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { artUrl } from '~/utils/thumb';
import { setImageFallback } from '~/utils/imageFallback';
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue';
import { usePodcastPlayer, formatPodcastTime, PLAYBACK_RATES } from '~/composables/usePodcastPlayer';
import { useMusicPlayer } from '~/composables/useMusicPlayer';
import { useToast } from '~/composables/useToast';
import { useActiveMiniPlayer } from '~/composables/useActiveMiniPlayer';
import { usePlayerMediaSession } from '~/composables/usePlayerMediaSession';
import { useOutputVolume } from '~/composables/useOutputVolume';
import { useEvenVolume } from '~/composables/useEvenVolume';
import { useSleepTimer } from '~/composables/useSleepTimer';

const {
  currentEpisode, isPlaying, currentTime, duration, playbackRate, audioEl,
  togglePlay, seek, skipBack, skipForward, setPlaybackRate,
  saveToLocalStorage, restoreFromLocalStorage, syncProgress,
} = usePodcastPlayer();

// Read-only here: currentTrack drives the single-visible-bar rule, and the
// music element/flag are used to stop music when podcast playback starts.
const { currentTrack, audioEl: musicAudioEl, isPlaying: musicIsPlaying } = useMusicPlayer();

// Mirror of MusicMiniPlayer.vue's rule: the podcast bar shows when it has an
// episode loaded AND either podcast is the most recently activated type, or
// the music player has nothing loaded to compete with.
const { activeType } = useActiveMiniPlayer();
const showBar = computed(() => !!currentEpisode.value && (activeType.value === 'podcast' || !currentTrack.value));

const toast = useToast();
const { t, locale } = useI18n();
const audioElRef = ref<HTMLAudioElement | null>(null);
const { stopsHere } = useSleepTimer();
useOutputVolume(audioElRef, ref(1), useEvenVolume('podcast', () => currentEpisode.value?.id));

// Before metadata loads, duration.value is 0 — fall back to the RSS duration
// so the right-hand time label isn't stuck at 0:00 on a restored episode.
const displayDuration = computed(() => duration.value || currentEpisode.value?.duration || 0);

// Lock screen, headphones and media keys: the same jumps as the bar's buttons.
const { syncMediaSession, keepMediaSession } = usePlayerMediaSession('podcast', {
  current: () => currentEpisode.value && {
    id: currentEpisode.value.id,
    title: currentEpisode.value.title,
    artist: currentEpisode.value.show_title ?? undefined,
    artwork: artUrl(currentEpisode.value.show_cover_url),
  },
  isPlaying,
  currentTime,
  duration: () => displayDuration.value,
  rate: playbackRate,
  actions: {
    play: () => { if (!isPlaying.value) togglePlay(); },
    pause: () => { if (isPlaying.value) togglePlay(); },
    stop: () => { if (isPlaying.value) togglePlay(); },
    seekbackward: () => skipBack(),
    seekforward: () => skipForward(),
    seekto: (details) => { if (details.seekTime !== undefined) seek(details.seekTime); },
  },
});

function onSeeked() {
  if (!audioElRef.value) return;
  currentTime.value = audioElRef.value.currentTime;
  syncMediaSession();
}

function onTimeUpdate() {
  if (!audioElRef.value) return;
  currentTime.value = audioElRef.value.currentTime;
  keepMediaSession();
  debouncedSave();
  // Throttled inside: at most one server sync per 15 seconds while playing.
  if (isPlaying.value) syncProgress();
}

function onPause() {
  isPlaying.value = false;
  syncProgress({ force: true });
}

function onLoadedMetadata() {
  if (!audioElRef.value) return;
  const reported = audioElRef.value.duration;
  duration.value = Number.isFinite(reported) ? reported : 0;
  // Some browsers reset playbackRate when a new source loads.
  if (audioElRef.value.playbackRate !== playbackRate.value) {
    audioElRef.value.playbackRate = playbackRate.value;
  }
  syncMediaSession();
}

// No queue, so there is nothing to advance to — just stop and persist the
// finished position.
function onEnded() {
  stopsHere();
  isPlaying.value = false;
  saveToLocalStorage();
  syncProgress({ force: true, completed: true });
}

function onPlay() {
  isPlaying.value = true;
  // Never let two audio streams run at once.
  if (musicAudioEl.value && !musicAudioEl.value.paused) {
    musicAudioEl.value.pause();
    musicIsPlaying.value = false;
  }
}

function onAudioError() {
  toast.error(t('podcasts.player.error'));
  isPlaying.value = false;
}

function onSeekInput(e: Event) {
  if (displayDuration.value <= 0) return;
  const value = Number((e.target as HTMLInputElement).value);
  if (Number.isFinite(value)) seek(Math.min(displayDuration.value, Math.max(0, value)));
}

function onRateChange(e: Event) {
  setPlaybackRate(Number((e.target as HTMLSelectElement).value));
}

let saveDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let lastSaveTime = 0;
function debouncedSave() {
  if (saveDebounceTimer) clearTimeout(saveDebounceTimer);
  saveDebounceTimer = setTimeout(() => {
    saveToLocalStorage();
    lastSaveTime = Date.now();
  }, 1000);

  const now = Date.now();
  if (now - lastSaveTime >= 5000) {
    if (saveDebounceTimer) clearTimeout(saveDebounceTimer);
    saveToLocalStorage();
    lastSaveTime = now;
  }
}

const fallbackCover = 'data:image/svg+xml;utf8,<svg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\' fill=\'none\' stroke=\'%23666\' stroke-width=\'1.5\'><path d=\'M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z\'></path><path d=\'M19 10v2a7 7 0 0 1-14 0v-2\'></path><line x1=\'12\' y1=\'19\' x2=\'12\' y2=\'23\'></line><line x1=\'8\' y1=\'23\' x2=\'16\' y2=\'23\'></line></svg>';

const handleCoverError = (event: Event) => {
  setImageFallback(event, fallbackCover);
};

watch(audioElRef, (el) => {
  audioEl.value = el;
}, { immediate: true });

// The 1s debounce timer in debouncedSave() keeps getting reset by frequent
// timeupdate events during continuous playback, so in practice only the
// "every 5s" immediate-save branch fires. Flush on unload to close the gap
// left between two 5s ticks if the tab is closed/refreshed or navigated
// away from. beforeunload covers real tab-close/refresh; onBeforeUnmount
// covers in-app navigation away from a page that unmounts this component
// (defensive — this component is mounted once in the root layout, so it
// likely never unmounts during normal in-app navigation).
function flushSaveOnUnload() {
  saveToLocalStorage();
}

// The page is going away (tab closed, app switched on a phone): record the
// position locally and on the server with a request that outlives the page.
function flushOnPageHide() {
  saveToLocalStorage();
  syncProgress({ force: true, keepalive: true });
}

function onVisibilityChange() {
  if (document.visibilityState === 'hidden') flushOnPageHide();
}

onMounted(() => {
  // audioElRef is populated synchronously by Vue during mount, but the
  // `watch(audioElRef, ...)` callback above only runs on the next reactivity
  // flush (a microtask) — after this onMounted callback. Assign audioEl
  // directly here first so restoreFromLocalStorage()'s loadEpisode() call
  // sees a real element instead of null and actually sets `el.src`.
  audioEl.value = audioElRef.value;
  restoreFromLocalStorage();
  window.addEventListener('beforeunload', flushSaveOnUnload);
  window.addEventListener('pagehide', flushOnPageHide);
  document.addEventListener('visibilitychange', onVisibilityChange);
});

onBeforeUnmount(() => {
  flushSaveOnUnload();
  window.removeEventListener('beforeunload', flushSaveOnUnload);
  window.removeEventListener('pagehide', flushOnPageHide);
  document.removeEventListener('visibilitychange', onVisibilityChange);
});
</script>

<style scoped>
.podcast-mini-player-audio {
  display: none;
}

.podcast-mini-player {
  position: fixed;
  bottom: calc(14px + var(--bottom-nav-space));
  left: var(--page-gutter);
  right: var(--page-gutter);
  height: 72px;
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 0 20px 0 12px;
  border-radius: 24px;
  background: var(--bg-elevated-1);
  box-shadow: 0 16px 48px rgba(0, 0, 0, 0.55);
  z-index: 900;
}

.podcast-mini-player-cover {
  width: 48px;
  height: 48px;
  border-radius: var(--border-radius-md);
  object-fit: cover;
  flex-shrink: 0;
}

.podcast-mini-player-info {
  display: flex;
  flex-direction: column;
  width: 220px;
  flex-shrink: 0;
  overflow: hidden;
}

.podcast-mini-player-title {
  font-size: 14px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.podcast-mini-player-show {
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.podcast-mini-player-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.podcast-mini-player-btn {
  background: none;
  border: none;
  color: var(--text-secondary);
  cursor: pointer;
  padding: 6px;
  display: inline-flex;
  align-items: center;
  position: relative;
  transition: color 0.2s;
}

.podcast-mini-player-btn:hover {
  color: var(--text-primary);
}

.podcast-mini-player-skip-label {
  position: absolute;
  left: 0;
  right: 0;
  text-align: center;
  font-size: 8px;
  font-weight: 700;
  pointer-events: none;
}

.podcast-mini-player-play-btn {
  background: var(--text-primary);
  color: var(--bg-base);
  border-radius: 50%;
  width: 42px;
  height: 42px;
  justify-content: center;
}

.podcast-mini-player-play-btn:hover {
  color: var(--bg-base);
  opacity: 0.9;
}

.podcast-mini-player-progress-row {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 100px;
}

.podcast-mini-player-time {
  font-size: 12px;
  color: var(--text-secondary);
  flex-shrink: 0;
  width: 52px;
}

.podcast-mini-player-seek {
  flex: 1;
  min-width: 24px;
  height: 16px;
  margin: 0;
  cursor: pointer;
  accent-color: var(--accent-primary);
  background: transparent;
}

.podcast-mini-player-seek:focus-visible {
  outline: 2px solid var(--accent-primary);
  outline-offset: 2px;
}

.podcast-mini-player-extra-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.podcast-mini-player-rate {
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid rgba(255, 255, 255, 0.1);
  color: var(--text-secondary);
  border-radius: var(--border-radius-md);
  font-size: 12px;
  padding: 4px 6px;
  cursor: pointer;
}

.podcast-mini-player-rate:hover {
  color: var(--text-primary);
}

/* Three breakpoints, sized against a single-bar width budget (only one
   mini-player is ever laid out now, so nothing reserves space for the other).
   Desktop (no query): fixed siblings total 552px, so the bar stops fitting
   below ~696px — 900px fires well before that.
   Medium (<= 900px): fixed siblings total 324px, leaving a 61px seek bar even
   at 481px, the narrowest width this block has to cover.
   Compact (<= 480px): skip +-15/30s and the speed selector are hidden
   outright, not shrunk; cover art, a single truncated title line, play/pause
   and the seek bar always stay. Fixed siblings total 180px, leaving a 52px
   seek bar at a 320px viewport. */
@media (max-width: 900px) {
  .podcast-mini-player {
    padding: 0 10px;
    gap: 8px;
  }

  .podcast-mini-player-cover {
    width: 36px;
    height: 36px;
  }

  .podcast-mini-player-info {
    width: 96px;
  }

  .podcast-mini-player-controls {
    gap: 4px;
  }

  .podcast-mini-player-btn {
    padding: 4px;
  }

  .podcast-mini-player-play-btn {
    width: 36px;
    height: 36px;
  }

  .podcast-mini-player-progress-row {
    gap: 6px;
  }

  .podcast-mini-player-time {
    width: 42px;
    font-size: 12px;
  }

  .podcast-mini-player-rate {
    font-size: 12px;
    padding: 3px 4px;
  }
}

@media (max-width: 480px) {
  /* Two rows: every control (back 15 s, play, forward 30 s, speed), then a
     full-width seek bar. */
  .podcast-mini-player {
    height: auto;
    min-height: 72px;
    flex-wrap: wrap;
    row-gap: 2px;
    padding: 6px 8px;
    gap: 6px;
  }

  .podcast-mini-player-info {
    flex: 1 1 auto;
    min-width: 0;
  }

  .podcast-mini-player-cover {
    width: 32px;
    height: 32px;
  }

  .podcast-mini-player-info {
    width: 84px;
  }

  /* Single truncated line: the show name is the one that goes. */
  .podcast-mini-player-show {
    display: none;
  }

  .podcast-mini-player-progress-row {
    order: 10;
    flex: 1 0 100%;
    gap: 4px;
  }

  .podcast-mini-player-time {
    width: 40px;
  }
}
</style>
