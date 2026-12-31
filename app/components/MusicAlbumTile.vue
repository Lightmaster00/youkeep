<template>
  <NuxtLink :to="`/music/album/${album.id}`" class="album-tile">
    <img :src="thumbUrl(album.cover_url, 320) || fallbackCover" class="album-tile-cover" alt="" width="320" height="320" loading="lazy" decoding="async" @error="onCoverError" />
    <span class="album-tile-title">{{ album.title }}</span>
    <span v-if="metaLine" class="album-tile-meta">{{ metaLine }}</span>
    <span v-if="trackCount != null" class="album-tile-meta">{{ t('music.trackCount', { count: Number(trackCount).toLocaleString(locale) }, Number(trackCount)) }}</span>
  </NuxtLink>
</template>

<script setup lang="ts">
import { setImageFallback } from '~/utils/imageFallback';
import { thumbUrl } from '~/utils/thumb';
import { computed } from 'vue';

// One album tile (Discover "New albums", the artist page rows); opens the
// album page. The artist name is left out on the artist's own page.
const { t, locale } = useI18n();
const props = withDefaults(defineProps<{ album: any; showArtist?: boolean }>(), { showArtist: true });

const ALBUM_TYPE_KEYS: Record<string, string> = { single: 'music.albumType.single', ep: 'music.albumType.ep' };

const metaLine = computed(() => [
  props.showArtist ? props.album.artist_name : (ALBUM_TYPE_KEYS[props.album.album_type] ? t(ALBUM_TYPE_KEYS[props.album.album_type]!) : undefined),
  props.album.release_year,
].filter(Boolean).join(' · '));
const trackCount = computed(() => props.album.trackCount ?? props.album.track_count ?? null);

const fallbackCover = 'data:image/svg+xml;utf8,<svg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\' fill=\'none\' stroke=\'%23666\' stroke-width=\'1.5\'><circle cx=\'12\' cy=\'12\' r=\'10\'></circle><circle cx=\'12\' cy=\'12\' r=\'3\'></circle></svg>';

function onCoverError(event: Event) {
  setImageFallback(event, fallbackCover);
}
</script>

<style scoped>
.album-tile {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  color: inherit;
  text-decoration: none;
}

.album-tile-cover {
  width: 100%;
  height: auto;
  aspect-ratio: 1;
  margin-bottom: 6px;
  border-radius: var(--border-radius-md);
  object-fit: cover;
  background: rgba(255, 255, 255, 0.04);
  transition: filter 0.2s ease;
}

.album-tile:hover .album-tile-cover,
.album-tile:focus-visible .album-tile-cover {
  filter: brightness(1.1);
}

.album-tile-title {
  font-size: 16px;
  font-weight: 500;
  letter-spacing: -0.015em;
  overflow-wrap: anywhere;
}

.album-tile-meta {
  font-size: 14px;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}
</style>
