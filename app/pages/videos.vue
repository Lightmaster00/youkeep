<template>
  <div class="videos-page">
    <header class="videos-head">
      <h1 class="page-title">{{ t('nav.allVideos') }}</h1>
      <span v-if="loaded && total > 0" class="videos-count" data-testid="videos-total">{{ t('video.count', total) }}</span>
      <SortSelect v-if="total > 0" v-model="sort" list="videos" class="videos-sort" />
    </header>

    <EmptyState
      v-if="loaded && items.length === 0 && !error"
      icon="video"
      :title="t('videosPage.emptyTitle')"
      :description="t('videosPage.emptyDesc')"
    />
    <div v-else class="videos-grid" data-testid="videos-grid">
      <VideoCard v-for="video in items" :key="video.id" :video="video" @hidden="onHidden" />
    </div>

    <div v-if="loading && !loaded" class="videos-status">{{ t('common.loadingDots') }}</div>
    <div v-else-if="error" class="videos-status">
      {{ t('videosPage.loadFailed') }}
      <button class="btn btn-secondary" @click="items.length ? loadMore() : reload()">{{ t('common.retry') }}</button>
    </div>
    <div v-else-if="hasMore" class="videos-more">
      <button class="btn btn-secondary" :disabled="loading" @click="loadMore">{{ loading ? t('common.loadingDots') : t('common.loadMore') }}</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, watch } from 'vue';
import { useMediaSort } from '~/composables/useMediaSort';
import { useRecentList } from '~/composables/useRecentList';

// Every long video of the library in one list (Shorts have their own page).
const { t } = useI18n();
useHead({ title: computed(() => t('nav.allVideos')) });

const sort = useMediaSort(() => 'videos', () => 'date_desc');
const { items, total, loading, error, loaded, hasMore, loadMore, reload } = useRecentList('/api/videos', 'videos', () => ({ type: 'video', sort: sort.value }));
watch(sort, reload);
onMounted(reload);

function onHidden(id: string) {
  items.value = items.value.filter((video) => video.id !== id);
  total.value = Math.max(0, total.value - 1);
}
</script>

<style scoped>
.videos-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(calc(260px * var(--grid-min-scale, 1)), 100%), 1fr));
  gap: 32px 20px;
}
.videos-head {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 8px 14px;
  margin-bottom: 24px;
}
.videos-count { color: var(--text-secondary); }
.videos-sort { margin-left: auto; }
.videos-status {
  padding: 40px;
  text-align: center;
  color: var(--text-secondary);
}
.videos-more {
  display: flex;
  justify-content: center;
  padding: 28px 0;
}
@media (max-width: 640px) {
  .videos-sort { margin-left: 0; width: 100%; }
}
</style>
