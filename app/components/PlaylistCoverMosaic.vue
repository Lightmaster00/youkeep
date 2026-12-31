<template>
  <div class="cover-mosaic" :class="`count-${tiles.length}`" aria-hidden="true">
    <img v-for="url in tiles" :key="url" :src="thumbUrl(url, tiles.length >= 4 ? 320 : 640)" alt="" loading="lazy" decoding="async" @error="missing = [...missing, url]" />
    <svg v-if="tiles.length === 0" xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"></line><line x1="8" y1="12" x2="21" y2="12"></line><line x1="8" y1="18" x2="21" y2="18"></line><line x1="3" y1="6" x2="3.01" y2="6"></line><line x1="3" y1="12" x2="3.01" y2="12"></line><line x1="3" y1="18" x2="3.01" y2="18"></line></svg>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { thumbUrl } from '~/utils/thumb';

// Square playlist cover: a 2x2 grid of the first four track covers, the first
// cover alone when there are fewer, or a placeholder for an empty playlist.
const props = defineProps<{ urls?: string[] }>();
// A cover whose file is gone leaves its place to the others.
const missing = ref<string[]>([]);
const tiles = computed(() => {
  const urls = [...new Set(props.urls ?? [])].filter((url) => url && !missing.value.includes(url));
  return urls.length >= 4 ? urls.slice(0, 4) : urls.slice(0, 1);
});
</script>

<style scoped>
.cover-mosaic {
  width: 100%;
  aspect-ratio: 1;
  display: grid;
  overflow: hidden;
  border-radius: var(--border-radius-md);
  background: var(--bg-elevated-2);
  color: rgba(255, 255, 255, 0.85);
  place-items: center;
}

.cover-mosaic.count-4 {
  grid-template-columns: 1fr 1fr;
  grid-template-rows: 1fr 1fr;
}

.cover-mosaic img {
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  object-fit: cover;
}
</style>
