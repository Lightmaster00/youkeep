<template>
  <button type="button" class="mix-tile" :aria-label="t('music.playTitle', { title })" @click="emit('play')">
    <span class="mix-tile-art" aria-hidden="true">
      <PlaylistCoverMosaic v-if="covers?.length" :urls="covers" class="mix-tile-cover" />
      <span class="mix-tile-play" :class="{ 'is-alone': !covers?.length }">
        <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="currentColor" stroke="none"><polygon points="6 3 20 12 6 21 6 3"></polygon></svg>
      </span>
    </span>
    <span class="mix-tile-title">{{ title }}</span>
    <span v-if="subtitle" class="mix-tile-meta">{{ subtitle }}</span>
    <span v-else-if="count != null" class="mix-tile-meta">{{ t('music.trackCount', { count: count.toLocaleString(locale) }, count) }}</span>
  </button>
</template>

<script setup lang="ts">
// One automatic mix (Library and Discover pages of the music): the covers of its
// tracks, with a play button; clicking plays it. The
// meta line is `subtitle` when given, else the track count.
const { t, locale } = useI18n();
defineProps<{ title: string; count?: number; subtitle?: string; covers?: string[] }>();
const emit = defineEmits<{ play: [] }>();
</script>

<style scoped>
.mix-tile {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  min-width: 0;
  padding: 0;
  border: none;
  background: none;
  color: inherit;
  text-align: left;
  cursor: pointer;
}

.mix-tile-art {
  position: relative;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  aspect-ratio: 1;
  margin-bottom: 6px;
  border-radius: 18px;
  background: var(--bg-elevated-2);
  color: var(--text-primary);
  transition: transform 0.2s ease, box-shadow 0.2s ease;
}

.mix-tile:hover .mix-tile-art,
.mix-tile:focus-visible .mix-tile-art {
  background: #34343b;
}

.mix-tile-cover { border-radius: 0; transition: transform 0.5s cubic-bezier(0.25, 1, 0.5, 1); }
.mix-tile:hover .mix-tile-cover { transform: scale(1.04); }

.mix-tile-play {
  position: absolute;
  right: 10px;
  bottom: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 42px;
  height: 42px;
  border-radius: 50%;
  background: var(--text-primary);
  color: var(--bg-base);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.4);
}
/* Without a cover, the play button is the picture. */
.mix-tile-play.is-alone { position: static; }

.mix-tile:focus-visible { outline: none; }
.mix-tile:focus-visible .mix-tile-art { outline: 2px solid var(--accent-primary); outline-offset: 3px; }

.mix-tile-title {
  max-width: 100%;
  font-size: 15px;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.mix-tile-meta {
  max-width: 100%;
  font-size: 13px;
  overflow-wrap: anywhere;
  color: var(--text-secondary);
}
</style>
