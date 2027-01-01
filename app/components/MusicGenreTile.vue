<template>
  <NuxtLink :to="`/music/genre/${encodeURIComponent(genre)}`" class="genre-tile">
    <PlaylistCoverMosaic v-if="covers?.length" :urls="covers" class="genre-tile-cover" />
    <span class="genre-tile-text">
      <span class="genre-tile-name">{{ genre }}</span>
      <span class="genre-tile-meta">{{ t('music.trackCount', { count: trackCount.toLocaleString(locale) }, trackCount) }}</span>
    </span>
  </NuxtLink>
</template>

<script setup lang="ts">
// One "Browse by genre" tile of the Music Discover page; opens the genre page.
const { t, locale } = useI18n();
defineProps<{ genre: string; trackCount: number; covers?: string[] }>();
</script>

<style scoped>
.genre-tile {
  display: flex;
  align-items: center;
  gap: 14px;
  min-width: 0;
  min-height: 88px;
  padding: 10px 16px 10px 10px;
  border-radius: 18px;
  background: var(--bg-elevated-1);
  color: inherit;
  text-decoration: none;
  transition: background-color 0.2s ease;
}

.genre-tile:hover,
.genre-tile:focus-visible { background: var(--bg-elevated-2); }
.genre-tile:focus-visible { outline: 2px solid var(--accent-primary); outline-offset: 2px; }

.genre-tile-cover { width: 68px; flex-shrink: 0; border-radius: 12px; }
.genre-tile-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }

.genre-tile-name {
  font-size: 15px;
  font-weight: 700;
  overflow-wrap: anywhere;
}

.genre-tile-meta {
  font-size: 12px;
  color: var(--text-secondary);
}
</style>
