<template>
  <div class="genre-page">
    <MusicCollectionHeader
      :kicker="t('music.kicker.genre')"
      :title="name"
      :subtitle="loaded ? countLabel : ''"
      :can-play="items.length > 0"
      @play="playAll(items)"
      @shuffle="shuffleAll(items)"
    >
      <template v-if="covers.length" #art><PlaylistCoverMosaic :urls="covers" /></template>
    </MusicCollectionHeader>

    <div v-if="total > 1" class="list-toolbar"><SortSelect v-model="sort" list="tracks" /></div>

    <EmptyState
      v-if="loaded && items.length === 0 && !error"
      icon="music"
      :title="t('music.genre.emptyTitle')"
      :description="t('music.genre.emptyDesc')"
    />
    <MusicTrackList
      v-else
      :tracks="items"
      :active-id="currentTrack?.id"
      @play="(track) => playFrom(track, items)"
    />

    <div v-if="loading" class="genre-status">{{ t('common.loadingDots') }}</div>
    <div v-else-if="error" class="genre-status">
      {{ t('music.recent.loadFailed') }}
      <button class="btn btn-secondary" @click="loadMore">{{ t('common.retry') }}</button>
    </div>
    <div v-else-if="hasMore" class="genre-more">
      <button class="btn btn-secondary" @click="loadMore">{{ t('common.loadMore') }}</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, watch } from 'vue';
import { useRoute } from 'vue-router';
import { useMediaSort } from '~/composables/useMediaSort';
import { useRecentList } from '~/composables/useRecentList';
import { trackCovers } from '#shared/trackCovers';
import { usePlayTrackList } from '~/composables/usePlayTrackList';

// Tracks of one genre (from the Discover genre tiles), newest first. The page
// is re-created for each genre, so the list never mixes two genres.
definePageMeta({ key: (route) => route.path });

const route = useRoute();
const name = computed(() => String(route.params.name ?? ''));
const { t, locale } = useI18n();
useHead({ title: computed(() => name.value || t('music.kicker.genre')) });
const sort = useMediaSort(() => 'tracks', () => 'added_desc');
const { items, total, loading, error, loaded, hasMore, loadMore, reload } = useRecentList(
  `/api/music/genres/${encodeURIComponent(name.value)}/tracks`,
  'tracks',
  () => ({ sort: sort.value })
);
watch(sort, reload);
const { playAll, shuffleAll, playFrom, currentTrack } = usePlayTrackList();

const covers = computed(() => trackCovers(items.value));
const countLabel = computed(() => t('music.songCount', { count: total.value.toLocaleString(locale.value) }, total.value));

onMounted(loadMore);
</script>

<style scoped>
.list-toolbar {
  display: flex;
  justify-content: flex-end;
  margin-bottom: 12px;
}
.genre-status {
  padding: 40px;
  text-align: center;
  color: var(--text-secondary);
}

.genre-more {
  display: flex;
  justify-content: center;
  padding: 24px 0;
}
</style>
