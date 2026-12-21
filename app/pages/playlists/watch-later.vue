<template>
  <div class="watch-later-page" data-testid="watch-later-page">
    <header class="wl-header">
      <div>
        <h1 class="page-title">{{ t('watchLater.title') }}</h1>
        <p class="page-subtitle">{{ t('watchLater.subtitle') }}</p>
      </div>
      <span v-if="videos.length" class="wl-count">{{ t('video.count', { count: videos.length.toLocaleString(locale) }, videos.length) }}</span>
    </header>

    <div v-if="pending" class="loading-state">
      <div class="spinner"></div>
      <p>{{ t('common.loading') }}</p>
    </div>

    <EmptyState
      v-else-if="!videos.length"
      :title="t('watchLater.emptyTitle')"
      :description="t('watchLater.emptyDesc')"
      icon="video"
    />

    <div v-else class="wl-grid stagger-in">
      <div v-for="video in videos" :key="video.id" class="wl-item">
        <VideoCard :video="video" @hidden="drop(video.id)" />
        <button type="button" class="btn btn-secondary wl-remove" :data-testid="`watch-later-remove-${video.id}`" @click="remove(video.id)">
          {{ t('watchLater.remove') }}
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import VideoCard from '~/components/VideoCard.vue';
import EmptyState from '~/components/EmptyState.vue';
import { useToast } from '~/composables/useToast';
import { useWatchLater } from '~/composables/useWatchLater';

const { t, locale } = useI18n();
const toast = useToast();
const watchLater = useWatchLater();

useHead(() => ({ title: `${t('watchLater.title')} · YouKeep` }));

const { data, pending } = await useFetch<{ videos: any[] }>('/api/playlists/watch-later' as string, { default: () => ({ videos: [] }) });
const videos = computed(() => data.value?.videos ?? []);

function drop(id: string) {
  if (data.value) data.value = { videos: data.value.videos.filter((v) => v.id !== id) };
  watchLater.forget(id);
}

async function remove(id: string) {
  try {
    await $fetch(`/api/playlists/watch-later/${encodeURIComponent(id)}`, { method: 'DELETE' });
    drop(id);
    toast.success(t('watchLater.removed'));
  } catch {
    toast.error(t('watchLater.failed'));
  }
}
</script>

<style scoped>
.watch-later-page { padding-bottom: 48px; }
.wl-header { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; margin-bottom: 24px; }
.wl-count { color: var(--text-secondary); font-size: 0.9rem; white-space: nowrap; }
.wl-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(280px, 100%), 1fr));
  column-gap: 24px;
  row-gap: 32px;
}
.wl-item { display: flex; flex-direction: column; gap: 8px; }
.wl-remove { align-self: flex-start; font-size: 0.85rem; padding: 6px 12px; }
</style>
