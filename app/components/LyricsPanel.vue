<template>
  <section class="lyrics-panel" role="dialog" :aria-label="t('lyrics.title')" data-testid="lyrics-panel" @keydown.esc.stop="emit('close')">
    <header class="lyrics-head">
      <div class="lyrics-song">
        <strong>{{ track.title }}</strong>
        <span>{{ track.artist_name || '' }}</span>
      </div>
      <button ref="closeBtn" type="button" class="lyrics-close" :aria-label="t('common.close')" :title="t('common.close')" @click="emit('close')">&times;</button>
    </header>

    <div ref="scroller" class="lyrics-body" tabindex="0" @wheel.passive="pauseFollowing" @touchmove.passive="pauseFollowing">
      <p v-if="loading" class="lyrics-status" role="status">{{ t('common.loadingDots') }}</p>
      <div v-else-if="failed" class="lyrics-status">
        <p>{{ t('lyrics.failed') }}</p>
        <button type="button" class="btn btn-secondary" @click="load">{{ t('common.retry') }}</button>
      </div>
      <ol v-else-if="lines.length > 0" class="lyrics-lines">
        <li v-for="(line, i) in lines" :key="i" :ref="(el) => { if (i === active) activeEl = el as HTMLElement | null; }">
          <button type="button" class="lyrics-line" :class="{ active: i === active, past: i < active }" :aria-current="i === active ? 'true' : undefined" @click="goTo(line.time)">{{ line.text || '♪' }}</button>
        </li>
      </ol>
      <p v-else-if="lyrics?.plain" class="lyrics-plain">{{ lyrics.plain }}</p>
      <p v-else class="lyrics-status">{{ lyrics?.instrumental ? t('lyrics.instrumental') : t('lyrics.none') }}</p>
    </div>

    <footer class="lyrics-source">{{ t('lyrics.source') }} <a href="https://lrclib.net" target="_blank" rel="noopener noreferrer">{{ SOURCE }}</a></footer>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import type { SongLyrics } from '~/composables/useLyrics';
import { activeLine } from '#shared/lrc';

const props = defineProps<{ track: { id: string; title: string; artist_name?: string }; currentTime: number }>();
const emit = defineEmits<{ close: []; seek: [seconds: number] }>();
const { t } = useI18n();

/** Time updates come four times a second: a line shown late reads as out of time. */
const LEAD_S = 0.2;
const SOURCE = 'LRCLIB';
const RESUME_FOLLOWING_MS = 4000;

const lyrics = ref<SongLyrics | null>(null);
const loading = ref(true);
const failed = ref(false);
const closeBtn = ref<HTMLButtonElement | null>(null);
const scroller = ref<HTMLElement | null>(null);
const activeEl = ref<HTMLElement | null>(null);

const lines = computed(() => lyrics.value?.synced ?? []);
const active = computed(() => activeLine(lines.value, props.currentTime + LEAD_S));

async function load() {
  const id = props.track.id;
  loading.value = true;
  failed.value = false;
  lyrics.value = null;
  try {
    const data = await $fetch<SongLyrics>(`/api/music/tracks/${encodeURIComponent(id)}/lyrics`);
    if (id === props.track.id) lyrics.value = data;
  } catch {
    if (id === props.track.id) failed.value = true;
  } finally {
    if (id === props.track.id) loading.value = false;
  }
}

// The list follows the song, except for a moment after the reader scrolled it.
let followAgainAt = 0;
function pauseFollowing() {
  followAgainAt = Date.now() + RESUME_FOLLOWING_MS;
}
function goTo(seconds: number) {
  followAgainAt = 0;
  emit('seek', seconds);
}
function follow() {
  const box = scroller.value;
  const line = activeEl.value;
  if (!box || !line || active.value < 0 || Date.now() < followAgainAt) return;
  const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  box.scrollTo?.({ top: line.offsetTop - box.clientHeight / 2 + line.offsetHeight / 2, behavior: calm ? 'auto' : 'smooth' });
}

watch(() => props.track.id, () => {
  followAgainAt = 0;
  scroller.value?.scrollTo?.({ top: 0 });
  load();
});
watch([active, lines], () => nextTick(follow));
onMounted(() => {
  load();
  closeBtn.value?.focus();
});
</script>

<style scoped>
.lyrics-panel {
  position: fixed;
  right: 16px;
  bottom: calc(var(--music-bar-height, 72px) + 26px + var(--bottom-nav-space));
  z-index: 890; /* under the player bar and the menus it opens */
  display: flex;
  flex-direction: column;
  width: min(440px, calc(100vw - 32px));
  height: min(620px, calc(100dvh - var(--music-bar-height, 72px) - var(--bottom-nav-space) - 110px));
  background: #1a1a1e;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: var(--border-radius-lg);
  box-shadow: var(--shadow-lg);
  overflow: hidden;
}

.lyrics-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}

.lyrics-song {
  display: flex;
  flex-direction: column;
  min-width: 0;
  font-size: 14px;
}

.lyrics-song > * {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.lyrics-song span {
  font-size: 12px;
  color: var(--text-secondary);
}

.lyrics-close {
  width: 32px;
  height: 32px;
  flex-shrink: 0;
  border: none;
  border-radius: 50%;
  background: none;
  color: var(--text-secondary);
  font-size: 22px;
  line-height: 1;
  cursor: pointer;
}

.lyrics-close:hover {
  color: var(--text-primary);
  background: rgba(255, 255, 255, 0.08);
}

.lyrics-body {
  position: relative; /* offsetTop of the lines is measured from here */
  flex: 1;
  overflow-y: auto;
  padding: 16px;
}

.lyrics-lines {
  margin: 0;
  padding: 0 0 40%;
  list-style: none;
}

.lyrics-line {
  display: block;
  width: 100%;
  padding: 7px 8px;
  border: none;
  border-radius: 8px;
  background: none;
  color: rgba(255, 255, 255, 0.62);
  font: inherit;
  font-size: 19px;
  font-weight: 600;
  line-height: 1.35;
  text-align: left;
  overflow-wrap: anywhere;
  cursor: pointer;
  transition: color 0.2s;
}

.lyrics-line.past {
  color: rgba(255, 255, 255, 0.45);
}

.lyrics-line:hover {
  background: rgba(255, 255, 255, 0.06);
}

.lyrics-line.active {
  color: white;
}

.lyrics-plain {
  margin: 0;
  white-space: pre-line;
  font-size: 16px;
  line-height: 1.6;
}

.lyrics-status {
  padding: 48px 16px;
  text-align: center;
  color: var(--text-secondary);
}

.lyrics-source {
  padding: 8px 16px;
  font-size: 12px;
  color: var(--text-secondary);
  border-top: 1px solid rgba(255, 255, 255, 0.08);
}

.lyrics-source a {
  color: inherit;
  text-decoration: underline;
}

@media (max-width: 480px) {
  .lyrics-panel {
    --music-bar-height: 84px;
    right: 8px;
    width: calc(100vw - 16px);
    height: calc(100dvh - 84px - 98px - var(--bottom-nav-space));
  }
}
</style>
