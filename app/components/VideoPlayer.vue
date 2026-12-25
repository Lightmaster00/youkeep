<template>
  <div
    class="video-player-container"
    ref="playerContainer"
    @mouseenter="showControls = true"
    @mouseleave="handleMouseLeave"
    @mousemove="handleMouseMove"
    @dblclick="toggleFullscreen"
    :class="{ 'controls-visible': showControls || isPaused, 'is-short-player': video?.is_short === 1 }"
    tabindex="0"
    @keydown="handleKeydown"
  >
    <!-- Audio only: the thumbnail stays behind the player (subtitles still draw over it). -->
    <img
      v-if="isAudioOnlyVideo(video)"
      class="audio-only-cover"
      :src="video.local_thumbnail_path || youtubeThumb(video.id, video.is_short ? 'short' : 'video')"
      alt=""
      data-testid="audio-only-cover"
    />
    <video
      ref="videoPlayer"
      class="video-player"
      :poster="video.local_thumbnail_path || youtubeThumb(video.id, video.is_short ? 'short' : 'video')"
      :src="video.local_video_path ? `${video.local_video_path}${tokenQuery}` : ''"
      preload="metadata"
      :loop="video?.is_short === 1 && !sleepAtEnd"
      @click="togglePlay"
      @timeupdate="onTimeUpdate"
      @seeked="syncMediaSession"
      @ratechange="syncMediaSession"
      @loadedmetadata="onMetadataLoaded"
      @durationchange="onDurationChange"
      @play="onPlayTrigger"
      @pause="onPauseTrigger"
      @ended="onEnded"
      @volumechange="onVolumeChange"
      @waiting="isBuffering = true"
      @canplay="isBuffering = false"
    >
      <track
        v-for="sub in subtitles"
        :key="sub.code"
        kind="subtitles"
        :src="sub.url + tokenQuery"
        :srclang="sub.code"
        :label="sub.label"
      />
      {{ t('player.unsupported') }}
    </video>

    <!-- Buffering Spinner Overlay -->
    <div v-if="isBuffering" class="player-buffering">
      <div class="player-spinner"></div>
    </div>

    <!-- Big Play Button (when paused & not playing) -->
    <div v-if="isPaused && !isBuffering" class="big-play-overlay" @click="togglePlay">
      <div class="big-play-btn">
        <svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="white" stroke="none"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
      </div>
    </div>

    <!-- Custom Controls Bar -->
    <div class="player-controls" @click.stop>
      <!-- Progress Bar -->
      <div
        class="progress-bar-container"
        ref="progressBarEl"
        @mousedown="startScrubbing"
        @mousemove="onProgressHover"
        @mouseleave="progressHoverPercent = -1"
      >
        <div class="progress-buffered" :style="{ width: bufferedPercent + '%' }"></div>
        <div class="progress-played" :style="{ width: playedPercent + '%' }"></div>
        <div class="progress-scrubber" :style="{ left: playedPercent + '%' }"></div>
        <div
          v-for="chapter in chapterMarkers"
          :key="`${chapter.source}-${chapter.start_time}`"
          class="progress-chapter-marker"
          :class="{ 'progress-chapter-marker--sponsorblock': chapter.source === 'sponsorblock' }"
          :style="{ left: chapter.percent + '%' }"
          :title="chapter.title"
        ></div>
        <!-- Time Preview Tooltip -->
        <div
          v-if="progressHoverPercent >= 0"
          class="progress-tooltip"
          :style="{ left: Math.min(Math.max(progressHoverPercent, 5), 95) + '%' }"
        >
          <span v-if="hoveredChapterTitle" class="progress-tooltip-chapter">{{ hoveredChapterTitle }}</span>
          {{ formatTime((progressHoverPercent / 100) * videoDuration) }}
        </div>
      </div>

      <div class="controls-row">
        <!-- Left Controls -->
        <div class="controls-left">
          <!-- Play / Pause -->
          <button class="ctrl-btn" @click="togglePlay" :title="isPaused ? t('player.play') : t('player.pause')">
            <svg v-if="isPaused" xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="white" stroke="none"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
            <svg v-else xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="white" stroke="none"><rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect></svg>
          </button>

          <!-- Playlist Prev Video -->
          <button
            v-if="hasPrevVideo"
            class="ctrl-btn skip-btn"
            @click="emit('prev')"
            :title="t('player.prev')"
          >
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="white" stroke="none"><polygon points="19 20 9 12 19 4 19 20"></polygon><line x1="5" y1="4" x2="5" y2="20" stroke="white" stroke-width="2"></line></svg>
          </button>

          <!-- Playlist Next Video -->
          <button
            v-if="hasNextVideo"
            class="ctrl-btn skip-btn"
            @click="emit('next')"
            :title="t('player.next')"
          >
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="white" stroke="none"><polygon points="5 4 15 12 5 20 5 4"></polygon><line x1="19" y1="4" x2="19" y2="20" stroke="white" stroke-width="2"></line></svg>
          </button>

          <!-- Skip Backward 10s -->
          <button class="ctrl-btn skip-btn" @click="skip(-10)" :title="t('player.rewind')">
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="1 4 1 10 7 10"></polyline><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"></path><text x="12" y="16" font-size="7" fill="white" stroke="none" text-anchor="middle" font-weight="bold">10</text></svg>
          </button>

          <!-- Skip Forward 10s -->
          <button class="ctrl-btn skip-btn" @click="skip(10)" :title="t('player.forward')">
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"></polyline><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path><text x="12" y="16" font-size="7" fill="white" stroke="none" text-anchor="middle" font-weight="bold">10</text></svg>
          </button>

          <!-- Volume -->
          <div class="volume-control">
            <button class="ctrl-btn" @click="toggleMute" :title="isMuted ? t('player.unmute') : t('player.mute')">
              <svg v-if="isMuted || currentVolume === 0" xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><line x1="23" y1="9" x2="17" y2="15"></line><line x1="17" y1="9" x2="23" y2="15"></line></svg>
              <svg v-else-if="currentVolume < 0.5" xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path></svg>
              <svg v-else xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07"></path></svg>
            </button>
            <input
              type="range"
              min="0" max="1" step="0.01"
              :value="currentVolume"
              @input="setVolume($event)"
              class="volume-slider"
              :aria-label="t('music.player.volume')"
            />
          </div>

          <!-- Time Display -->
          <span class="time-display">
            {{ formatTime(currentTime) }}<span class="time-total"> / {{ formatTime(videoDuration) }}</span>
          </span>
        </div>

        <!-- Right Controls -->
        <div class="controls-right">
          <!-- Speed Selector -->
          <div class="speed-control" ref="speedMenuRef">
            <button class="ctrl-btn speed-btn" @click="toggleSpeedMenu" :title="t('player.speed')">
              <span class="speed-label">{{ currentSpeed === 1 ? '1x' : currentSpeed + 'x' }}</span>
            </button>
            <div v-if="showSpeedMenu" class="speed-menu" :style="{ maxHeight: menuMaxHeight }">
              <button
                v-for="speed in playbackSpeeds"
                :key="speed"
                class="speed-option"
                :class="{ active: currentSpeed === speed }"
                @click="setSpeed(speed)"
              >
                {{ speed === 1 ? t('player.speedNormal') : speed + 'x' }}
              </button>
            </div>
          </div>

          <!-- Subtitles Selector -->
          <div v-if="subtitles && subtitles.length > 0" class="subtitles-control" ref="subtitlesMenuRef">
            <button
              class="ctrl-btn cc-btn"
              :class="{ active: activeSubtitleCode !== 'off' }"
              @click="toggleSubtitlesMenu"
              :title="t('player.subtitles')"
            >
              <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2" ry="2"></rect><line x1="7" y1="10" x2="11" y2="10"></line><line x1="7" y1="14" x2="17" y2="14"></line><line x1="15" y1="10" x2="17" y2="10"></line></svg>
            </button>
            <div v-if="showSubtitlesMenu" class="subtitles-menu" data-testid="subtitles-menu" :style="{ maxHeight: menuMaxHeight }">
              <button
                class="subtitles-option"
                :class="{ active: activeSubtitleCode === 'off' }"
                @click="selectSubtitle('off')"
              >
                {{ t('common.off') }}
              </button>
              <button
                v-for="sub in subtitles"
                :key="sub.code"
                class="subtitles-option"
                :class="{ active: activeSubtitleCode === sub.code }"
                @click="selectSubtitle(sub.code)"
              >
                {{ sub.label }}
              </button>
            </div>
          </div>

          <SleepTimerMenu kind="video" :size="20" :max-height="`calc(${menuMaxHeight} - 16px)`" class="sleep-control" @open="onSleepMenuOpen" />

          <!-- Theater Mode -->
          <button class="ctrl-btn theater-btn" @click="toggleTheaterMode" :title="isTheaterMode ? t('player.exitTheater') : t('player.theater')">
            <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="6" width="20" height="12" rx="2"></rect></svg>
          </button>

          <!-- Fullscreen -->
          <button class="ctrl-btn" @click="toggleFullscreen" :title="t('player.fullscreen')">
            <svg v-if="!isFullscreen" xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"></polyline><polyline points="9 21 3 21 3 15"></polyline><line x1="21" y1="3" x2="14" y2="10"></line><line x1="3" y1="21" x2="10" y2="14"></line></svg>
            <svg v-else xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 14 10 14 10 20"></polyline><polyline points="20 10 14 10 14 4"></polyline><line x1="14" y1="10" x2="21" y2="3"></line><line x1="3" y1="21" x2="10" y2="14"></line></svg>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch, nextTick } from 'vue';
import { youtubeThumb } from '~/utils/thumb';
import { isAudioOnlyVideo } from '~/utils/audioOnly';
import { useOutputVolume } from '~/composables/useOutputVolume';
import { useEvenVolume } from '~/composables/useEvenVolume';
import { useSleepTimer } from '~/composables/useSleepTimer';
import { claimMediaSession, releaseMediaSession, updateMediaSession } from '~/utils/mediaSession';

const { t } = useI18n();

const props = defineProps<{
  video: any;
  subtitles: { code: string; label: string; url: string }[];
  chapters?: { start_time: number; title: string; source: 'youtube' | 'sponsorblock' }[];
  token?: string;
  hasPrevVideo?: boolean;
  hasNextVideo?: boolean;
}>();
// The share token travels as a query parameter: encode it.
const tokenQuery = computed(() => (props.token ? `?token=${encodeURIComponent(props.token)}` : ''));

const emit = defineEmits<{
  ended: [];
  prev: [];
  next: [];
  'theater-mode-change': [boolean];
}>();

const videoPlayer = ref<HTMLVideoElement | null>(null);
const playerContainer = ref<HTMLElement | null>(null);
const progressBarEl = ref<HTMLElement | null>(null);
const speedMenuRef = ref<HTMLElement | null>(null);
const subtitlesMenuRef = ref<HTMLElement | null>(null);

// ============================================
// Custom Player State
// ============================================
const isPaused = ref(true);
const isBuffering = ref(false);
const isMuted = ref(false);
const isFullscreen = ref(false);
const isTheaterMode = ref(false);
const showControls = ref(true);
const currentTime = ref(0);
const videoDuration = ref(0);
const currentVolume = ref(1);
const { atEnd: sleepAtEnd } = useSleepTimer();
const { readBack: readBackVolume } = useOutputVolume(videoPlayer, currentVolume, useEvenVolume('video', () => props.video?.id, () => props.token));
const currentSpeed = ref(1);
const showSpeedMenu = ref(false);
const playedPercent = ref(0);
const bufferedPercent = ref(0);
const progressHoverPercent = ref(-1);
const isScrubbing = ref(false);
let controlsTimeout: ReturnType<typeof setTimeout> | null = null;

const chapterMarkers = computed(() => {
  const duration = videoDuration.value || props.video?.duration || 0;
  if (!duration) return [];
  return (props.chapters || []).map((chapter) => ({
    start_time: chapter.start_time,
    title: chapter.title,
    source: chapter.source,
    percent: (chapter.start_time / duration) * 100,
  }));
});

const hoveredChapterTitle = computed(() => {
  const duration = videoDuration.value || props.video?.duration || 0;
  if (progressHoverPercent.value < 0 || !duration) return null;
  const hoveredTime = (progressHoverPercent.value / 100) * duration;
  const chaptersBeforeHover = (props.chapters || [])
    .filter((chapter) => chapter.start_time <= hoveredTime)
    .sort((a, b) => b.start_time - a.start_time);
  return chaptersBeforeHover.length > 0 ? chaptersBeforeHover[0]!.title : null;
});

const playbackSpeeds = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

// Subtitle controls state
const activeSubtitleCode = ref('off');
const showSubtitlesMenu = ref(false);

// The player clips its content (overflow: hidden for the rounded corners):
// on a phone the 16:9 player is ~190 px tall, so a menu taller than the
// space above the control bar lost its top entries ("Off" included). Each
// menu is capped to what fits and scrolls inside.
const menuMaxHeight = ref('200px');
function fitMenus() {
  const h = playerContainer.value?.clientHeight || 0;
  menuMaxHeight.value = h > 0 ? `${Math.max(80, Math.min(260, h - 56))}px` : '200px';
}

const toggleSubtitlesMenu = () => {
  fitMenus();
  showSubtitlesMenu.value = !showSubtitlesMenu.value;
  showSpeedMenu.value = false;
};

const onSleepMenuOpen = () => {
  fitMenus();
  showSubtitlesMenu.value = false;
  showSpeedMenu.value = false;
};

const selectSubtitle = (code: string) => {
  activeSubtitleCode.value = code;
  showSubtitlesMenu.value = false;

  const v = videoPlayer.value;
  if (!v) return;

  for (let i = 0; i < v.textTracks.length; i++) {
    const track = v.textTracks[i];
    if (!track) continue;
    if (track.language === code) {
      track.mode = 'showing';
    } else {
      track.mode = 'disabled';
    }
  }
};

// Fires when playback finishes. Keeps player-internal paused state in sync,
// then lets the parent handle playlist/history concerns.
const onEnded = () => {
  isPaused.value = true;
  emit('ended');
};

// ============================================
// Player Controls Logic
// ============================================

const togglePlay = () => {
  const v = videoPlayer.value;
  if (!v) return;
  if (v.paused) {
    v.play();
  } else {
    v.pause();
  }
};

const skip = (seconds: number) => {
  const v = videoPlayer.value;
  if (!v) return;
  v.currentTime = Math.max(0, Math.min(v.duration || 0, v.currentTime + seconds));
};

// Number-key seeking (YouTube convention): "5" jumps to 50% of the duration.
// Ignored until the metadata is loaded, when there is no duration yet.
const seekToPercent = (percent: number) => {
  const v = videoPlayer.value;
  if (!v || !v.duration || Number.isNaN(v.duration)) return;
  v.currentTime = (percent / 100) * v.duration;
};

const toggleMute = () => {
  const v = videoPlayer.value;
  if (!v) return;
  v.muted = !v.muted;
  isMuted.value = v.muted;
};

const setVolume = (e: Event) => {
  const v = videoPlayer.value;
  if (!v) return;
  const val = parseFloat((e.target as HTMLInputElement).value);
  currentVolume.value = val;
  if (val > 0 && v.muted) {
    v.muted = false;
    isMuted.value = false;
  }
};

const onVolumeChange = () => {
  const v = videoPlayer.value;
  if (!v) return;
  readBackVolume();
  isMuted.value = v.muted;
};

const onTimeUpdate = () => {
  const v = videoPlayer.value;
  if (!v || isScrubbing.value) return;
  currentTime.value = v.currentTime;
  if (v.duration && !isNaN(v.duration)) {
    videoDuration.value = v.duration;
    playedPercent.value = (v.currentTime / v.duration) * 100;
  }
  // Update buffered
  if (v.buffered.length > 0 && v.duration) {
    bufferedPercent.value = (v.buffered.end(v.buffered.length - 1) / v.duration) * 100;
  }
};

const syncMediaSession = () => {
  const v = videoPlayer.value;
  if (v) updateMediaSession('video', { playing: !v.paused, position: v.currentTime, duration: v.duration, rate: v.playbackRate });
};

// Lock screen, headphones and media keys. Taken when the video plays: one that
// is only open must not replace the music that is playing.
const takeMediaSession = () => {
  if (!props.video) return;
  claimMediaSession('video', {
    title: props.video.title || t('player.mediaTitle'),
    artist: props.video.channel_title || 'YouKeep',
    album: t('player.mediaAlbum'),
    artwork: props.video.local_thumbnail_path || youtubeThumb(props.video.id, props.video.is_short ? 'short' : 'video'),
  }, {
    play: () => { videoPlayer.value?.play().catch(() => {}); },
    pause: () => { videoPlayer.value?.pause(); },
    stop: () => { videoPlayer.value?.pause(); },
    seekbackward: () => skip(-10),
    seekforward: () => skip(10),
    seekto: (details) => {
      if (videoPlayer.value && details.seekTime !== undefined) videoPlayer.value.currentTime = details.seekTime;
    },
  });
  syncMediaSession();
};

const onPlayTrigger = () => {
  isPaused.value = false;
  userPausedWhileHidden = false;
  takeMediaSession();
};

const onPauseTrigger = () => {
  isPaused.value = true;
  syncMediaSession();
  if (typeof document !== 'undefined' && document.hidden && Date.now() - hiddenAt > BROWSER_AUTO_PAUSE_WINDOW_MS) {
    userPausedWhileHidden = true;
  }
};

const onMetadataLoaded = () => {
  const v = videoPlayer.value;
  if (!v) return;
  if (v.duration && !isNaN(v.duration)) {
    videoDuration.value = v.duration;
  }
  // Autoplay
  v.play().catch(() => {
    isPaused.value = true;
  });
  syncMediaSession();
};

const onDurationChange = () => {
  const v = videoPlayer.value;
  if (!v) return;
  if (v.duration && !isNaN(v.duration)) {
    videoDuration.value = v.duration;
  }
};

const setSpeed = (speed: number) => {
  const v = videoPlayer.value;
  if (!v) return;
  v.playbackRate = speed;
  currentSpeed.value = speed;
  showSpeedMenu.value = false;
};

// "<"/">" step through the same preset list as the speed menu, clamped at both
// ends (no wrap-around: jumping from 2x back to 0.25x is never what was meant).
const stepSpeed = (direction: 1 | -1) => {
  const v = videoPlayer.value;
  if (!v) return;
  const current = playbackSpeeds.indexOf(currentSpeed.value);
  const from = current === -1 ? playbackSpeeds.indexOf(1) : current;
  const next = Math.min(playbackSpeeds.length - 1, Math.max(0, from + direction));
  setSpeed(playbackSpeeds[next]!);
};

const toggleSpeedMenu = () => {
  fitMenus();
  showSpeedMenu.value = !showSpeedMenu.value;
};

const toggleFullscreen = () => {
  const container = playerContainer.value;
  if (!container) return;

  if (!document.fullscreenElement) {
    container.requestFullscreen().then(() => {
      isFullscreen.value = true;
    }).catch(() => {});
  } else {
    document.exitFullscreen().then(() => {
      isFullscreen.value = false;
    }).catch(() => {});
  }
};

const toggleTheaterMode = () => {
  isTheaterMode.value = !isTheaterMode.value;
  emit('theater-mode-change', isTheaterMode.value);
};

// Progress Bar Scrubbing
const startScrubbing = (e: MouseEvent) => {
  isScrubbing.value = true;
  scrubTo(e);
  document.addEventListener('mousemove', scrubTo);
  document.addEventListener('mouseup', stopScrubbing);
};

const scrubTo = (e: MouseEvent) => {
  const bar = progressBarEl.value;
  if (!bar || !videoPlayer.value) return;
  const rect = bar.getBoundingClientRect();
  const percent = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  playedPercent.value = percent * 100;
  currentTime.value = percent * videoDuration.value;
};

const stopScrubbing = (e: MouseEvent) => {
  isScrubbing.value = false;
  document.removeEventListener('mousemove', scrubTo);
  document.removeEventListener('mouseup', stopScrubbing);

  const bar = progressBarEl.value;
  if (!bar || !videoPlayer.value) return;
  const rect = bar.getBoundingClientRect();
  const percent = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  videoPlayer.value.currentTime = percent * videoDuration.value;
};

const onProgressHover = (e: MouseEvent) => {
  const bar = progressBarEl.value;
  if (!bar) return;
  const rect = bar.getBoundingClientRect();
  progressHoverPercent.value = Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100));
};

// Controls auto-hide
const handleMouseMove = () => {
  showControls.value = true;
  resetControlsTimeout();
};

const handleMouseLeave = () => {
  if (!isPaused.value) {
    controlsTimeout = setTimeout(() => {
      showControls.value = false;
    }, 2000);
  }
};

const resetControlsTimeout = () => {
  if (controlsTimeout) clearTimeout(controlsTimeout);
  if (!isPaused.value) {
    controlsTimeout = setTimeout(() => {
      showControls.value = false;
    }, 3000);
  }
};

// Keyboard Shortcuts
const handleKeydown = (e: KeyboardEvent) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
  // Bare keys only: browser/OS shortcuts (Cmd+L, Ctrl+F, Alt+Tab...) keep working.
  if (e.ctrlKey || e.metaKey || e.altKey) return;

  const digit = /^[0-9]$/.exec(e.key);
  if (digit) {
    e.preventDefault();
    seekToPercent(Number(digit[0]) * 10);
    return;
  }

  switch (e.key) {
    case ' ':
    case 'k':
      e.preventDefault();
      togglePlay();
      break;
    case 'ArrowLeft':
    case 'j':
    case 'J':
      e.preventDefault();
      skip(-10);
      break;
    case 'ArrowRight':
    case 'l':
    case 'L':
      e.preventDefault();
      skip(10);
      break;
    case ',':
    case '<':
      e.preventDefault();
      stepSpeed(-1);
      break;
    case '.':
    case '>':
      e.preventDefault();
      stepSpeed(1);
      break;
    case 'ArrowUp':
      e.preventDefault();
      if (videoPlayer.value) {
        currentVolume.value = Math.min(1, currentVolume.value + 0.1);
      }
      break;
    case 'ArrowDown':
      e.preventDefault();
      if (videoPlayer.value) {
        currentVolume.value = Math.max(0, currentVolume.value - 0.1);
      }
      break;
    case 'f':
    case 'F':
      e.preventDefault();
      toggleFullscreen();
      break;
    case 'm':
    case 'M':
      e.preventDefault();
      toggleMute();
      break;
  }
};

// Listen to fullscreen change events
const onFullscreenChange = () => {
  isFullscreen.value = !!document.fullscreenElement;
};

// Close speed and subtitles menu on outside click
const onDocumentClick = (e: MouseEvent) => {
  if (speedMenuRef.value && !speedMenuRef.value.contains(e.target as Node)) {
    showSpeedMenu.value = false;
  }
  if (subtitlesMenuRef.value && !subtitlesMenuRef.value.contains(e.target as Node)) {
    showSubtitlesMenu.value = false;
  }
};

const wasPlayingBeforeVisibilityChange = ref(false);
// A pause that happens a while after the tab was hidden comes from the user
// (OS media keys, headset button, lock-screen controls), not from the browser
// suspending background media: coming back must not override it.
let hiddenAt = 0;
let userPausedWhileHidden = false;
const BROWSER_AUTO_PAUSE_WINDOW_MS = 1000;

const handleVisibilityChange = () => {
  const v = videoPlayer.value;
  if (!v) return;

  if (document.hidden) {
    hiddenAt = Date.now();
    userPausedWhileHidden = false;
    wasPlayingBeforeVisibilityChange.value = !v.paused;
    if (wasPlayingBeforeVisibilityChange.value) {
      // In background: wait a moment and try to resume if browser auto-paused it.
      setTimeout(() => {
        if (v.paused) {
          v.play().catch(err => {
            console.log('Background play request failed:', err);
          });
        }
      }, 200);
    }
  } else {
    // Returned to foreground
    if (wasPlayingBeforeVisibilityChange.value && v.paused && !userPausedWhileHidden) {
      v.play().catch(() => {});
    }
    userPausedWhileHidden = false;
  }
};

onMounted(() => {
  document.addEventListener('fullscreenchange', onFullscreenChange);
  document.addEventListener('click', onDocumentClick);
  if (process.client) {
    document.addEventListener('visibilitychange', handleVisibilityChange);
  }

  // Focus player container for keyboard shortcuts
  nextTick(() => {
    playerContainer.value?.focus();
  });
});

onUnmounted(() => {
  releaseMediaSession('video');
  document.removeEventListener('fullscreenchange', onFullscreenChange);
  document.removeEventListener('click', onDocumentClick);
  document.removeEventListener('mousemove', scrubTo);
  document.removeEventListener('mouseup', stopScrubbing);
  if (process.client) {
    document.removeEventListener('visibilitychange', handleVisibilityChange);
  }
  if (controlsTimeout) clearTimeout(controlsTimeout);
});

// Reload video source when the video changes
watch(() => props.video?.id, () => {
  currentTime.value = 0;
  playedPercent.value = 0;
  currentSpeed.value = 1;
  if (videoPlayer.value) {
    videoPlayer.value.playbackRate = 1;
    videoPlayer.value.load();
  }
});

/* Format Helpers */
const formatTime = (seconds: number): string => {
  if (!seconds || isNaN(seconds)) return '0:00';
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);

  if (hrs > 0) {
    return `${hrs}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  return `${mins}:${secs.toString().padStart(2, '0')}`;
};

defineExpose({ videoEl: videoPlayer });
</script>

<style scoped>
/* ============================================
   CUSTOM VIDEO PLAYER
   ============================================ */
.video-player-container {
  container: video-player / inline-size;
  position: relative;
  width: 100%;
  aspect-ratio: 16/9;
  border-radius: var(--border-radius-lg);
  overflow: hidden;
  background: #000;
  box-shadow: 0 0 80px rgba(139, 92, 246, 0.15), var(--shadow-lg);
  border: 1px solid rgba(255, 255, 255, 0.08);
  cursor: pointer;
  outline: none;
  user-select: none;
}

.video-player-container:focus {
  border-color: rgba(139, 92, 246, 0.3);
}

.video-player-container.is-short-player {
  aspect-ratio: 9/16 !important;
  max-width: 450px;
  margin: 0 auto;
}

.video-player {
  position: relative; /* above .audio-only-cover */
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.audio-only-cover {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
}

/* Hide native controls */
.video-player::-webkit-media-controls {
  display: none !important;
}

/* Buffering Spinner */
.player-buffering {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.3);
  z-index: 5;
}

.player-spinner {
  width: 48px;
  height: 48px;
  border: 4px solid rgba(255, 255, 255, 0.15);
  border-radius: 50%;
  border-top-color: var(--accent-primary);
  animation: spin 0.8s linear infinite;
}

/* Big Play Overlay */
.big-play-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 4;
  background: rgba(0, 0, 0, 0.15);
}

.big-play-btn {
  width: 72px;
  height: 72px;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.6);
  backdrop-filter: blur(12px);
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.2s ease;
  border: 2px solid rgba(255, 255, 255, 0.15);
}

.big-play-btn svg {
  margin-left: 4px;
}

.big-play-btn:hover {
  background: rgba(139, 92, 246, 0.5);
  transform: scale(1.1);
  border-color: rgba(139, 92, 246, 0.5);
  box-shadow: 0 0 30px var(--accent-primary-glow);
}

/* Player Controls Bar */
.player-controls {
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  background: linear-gradient(transparent, rgba(0, 0, 0, 0.85));
  padding: 32px 12px 10px 12px;
  z-index: 10;
  opacity: 0;
  transition: opacity 0.25s ease;
  cursor: default;
  /* The faded band above the buttons lets clicks through to the picture. */
  pointer-events: none;
}

.player-controls > * {
  pointer-events: auto;
}

.controls-visible .player-controls {
  opacity: 1;
}

/* Progress Bar */
.progress-bar-container {
  position: relative;
  height: 4px;
  background: rgba(255, 255, 255, 0.15);
  border-radius: 2px;
  cursor: pointer;
  margin-bottom: 8px;
  /* impeccable-disable layout-transition */ transition: height var(--duration-fast) var(--ease-standard);
}

.progress-bar-container:hover {
  height: 6px;
}

.progress-buffered {
  position: absolute;
  top: 0;
  left: 0;
  height: 100%;
  background: rgba(255, 255, 255, 0.2);
  border-radius: 2px;
  pointer-events: none;
}

.progress-played {
  position: absolute;
  top: 0;
  left: 0;
  height: 100%;
  background: linear-gradient(90deg, var(--accent-primary), var(--accent-secondary));
  border-radius: 2px;
  pointer-events: none;
}

.progress-scrubber {
  position: absolute;
  top: 50%;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: white;
  transform: translate(-50%, -50%);
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.4);
  opacity: 0;
  transition: opacity 0.15s ease;
  pointer-events: none;
}

.progress-bar-container:hover .progress-scrubber {
  opacity: 1;
}

.progress-tooltip {
  position: absolute;
  bottom: 18px;
  transform: translateX(-50%);
  background: rgba(0, 0, 0, 0.85);
  color: white;
  padding: 4px 8px;
  border-radius: 4px;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  pointer-events: none;
}

.progress-chapter-marker {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 2px;
  background: rgba(255, 255, 255, 0.5);
  pointer-events: none;
  z-index: 2;
}

.progress-chapter-marker--sponsorblock {
  background: rgba(239, 68, 68, 0.6);
}

.progress-tooltip-chapter {
  display: block;
  font-weight: 600;
  margin-bottom: 2px;
}

/* Controls Row */
.controls-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 var(--space-4) var(--space-3);
}

.controls-left, .controls-right {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.ctrl-btn {
  width: 36px;
  height: 36px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: none;
  cursor: pointer;
  border-radius: 50%;
  transition: background-color var(--duration-fast) var(--ease-standard), transform var(--duration-fast) var(--ease-standard);
  color: white;
  flex-shrink: 0;
}

.ctrl-btn:hover {
  background: rgba(255, 255, 255, 0.12);
}

/* Volume Control */
.volume-control {
  display: flex;
  align-items: center;
  gap: 0;
}

.volume-slider {
  width: 0;
  opacity: 0;
  transition: width 0.2s ease, opacity 0.2s ease;
  accent-color: var(--accent-primary);
  cursor: pointer;
  height: 4px;
}

.volume-control:hover .volume-slider {
  width: 80px;
  opacity: 1;
  margin-left: 4px;
}

/* Time Display */
.time-display {
  font-size: 12px;
  color: rgba(255, 255, 255, 0.85);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  margin-left: 8px;
  font-weight: 500;
}

.sleep-control :deep(.sleep-timer-btn) {
  min-width: 36px;
  height: 36px;
  color: white;
}

.sleep-control :deep(.sleep-timer-btn.active) {
  color: var(--accent-primary-hover);
}

/* Speed Control */
.speed-control {
  position: relative;
}

.speed-btn {
  width: auto;
  padding: 0 10px;
  border-radius: 6px;
}

.speed-label {
  font-size: 13px;
  font-weight: 700;
  color: white;
}

.speed-menu {
  overflow-y: auto;
  position: absolute;
  bottom: 44px;
  right: 0;
  background: rgba(20, 20, 35, 0.95);
  backdrop-filter: blur(16px);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: var(--border-radius-sm);
  padding: 6px 0;
  min-width: 120px;
  box-shadow: var(--shadow-lg);
  animation: fadeIn 0.15s ease-out;
}

.speed-option {
  display: block;
  width: 100%;
  padding: 8px 16px;
  text-align: left;
  font-size: 13px;
  color: var(--text-secondary);
  cursor: pointer;
  background: none;
  border: none;
  transition: all 0.15s;
}

.speed-option:hover {
  background: rgba(139, 92, 246, 0.1);
  color: white;
}

.speed-option.active {
  color: var(--accent-primary-hover);
  font-weight: 700;
  background: rgba(139, 92, 246, 0.08);
}

.subtitles-control {
  position: relative;
}

.subtitles-menu {
  position: absolute;
  bottom: 44px;
  right: 0;
  background: rgba(20, 20, 35, 0.95);
  backdrop-filter: blur(16px);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: var(--border-radius-sm);
  padding: 6px 0;
  min-width: 120px;
  max-height: 200px;
  overflow-y: auto;
  box-shadow: var(--shadow-lg);
  animation: fadeIn 0.15s ease-out;
}

.subtitles-option {
  display: block;
  width: 100%;
  padding: 8px 16px;
  text-align: left;
  font-size: 13px;
  color: var(--text-secondary);
  cursor: pointer;
  background: none;
  border: none;
  transition: all 0.15s;
}

.subtitles-option:hover {
  background: rgba(139, 92, 246, 0.1);
  color: white;
}

.subtitles-option.active {
  color: var(--accent-primary-hover);
  font-weight: 700;
  background: rgba(139, 92, 246, 0.08);
}

.ctrl-btn.cc-btn.active svg {
  color: var(--accent-primary-hover);
  filter: drop-shadow(0 0 5px var(--accent-primary-glow));
}

/* Narrow-viewport controls-row breakpoints, mirroring the proven tier
   pattern already shipped for MusicMiniPlayer.vue / PodcastMiniPlayer.vue.
   Measured live: .controls-left (247.97px) + .controls-right (121.16px)
   demand 369px combined against a 246.6px row at a 320px viewport.
   Medium (<= 560px): hiding .volume-control and the theater-mode button
   alone closes the gap down to 450px (1px overflow) and fully resolves it
   by 480px — 560px is a round, safely-covering boundary for the measured
   510-540px natural-resolution range (561px already reads 0px overflow
   with zero hides applied).
   Compact (<= 480px): the Rewind/Forward 10s buttons (and the
   playlist-only Prev/Next buttons, which share the same .skip-btn class)
   are hidden too, closing the remaining 50px gap measured at 320px down
   to 0px. The seek bar lives in a separate row above .controls-row and is
   never affected by any of these hides. */
@media (max-width: 560px) {
  .volume-control {
    display: none;
  }

  .theater-btn {
    display: none;
  }
}

@media (max-width: 480px) {
  .skip-btn {
    display: none;
  }

  /* Leaves its place to the sleep timer. */
  .time-total {
    display: none;
  }
}

/* Subtitles add a button: the time gives way (the bar above still shows where
   the video is). */
@media (max-width: 400px) {
  .player-controls:has(.cc-btn) .time-display {
    display: none;
  }
}

/* A Short's player is this narrow on any screen. */
@container video-player (max-width: 400px) {
  .volume-control,
  .theater-btn,
  .skip-btn,
  .time-total {
    display: none;
  }
}

/* A third, narrower tier: even with volume/theater/skip-btn already hidden
   by the two tiers above, Play + time-display + Speed + Fullscreen still
   overflow by 43px at a 320px viewport once .watch-container's true width
   is measured correctly (see the .sidebar-column fix in watch/[id].vue,
   which was masking this during the original audit). Hiding the speed
   selector and tightening the row's gap closes the remaining gap —
   confirmed live: 43px overflow at 320px before, 0px after; natural
   resolution point (without any tier) is between 360-375px, so 380px is a
   safe, round boundary. */
@media (max-width: 380px) {
  .speed-control {
    display: none;
  }

  .controls-left,
  .controls-right {
    gap: 4px;
  }
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

@keyframes fadeIn {
  from { opacity: 0; transform: translateY(-5px); }
  to { opacity: 1; transform: translateY(0); }
}
</style>
