<template>
  <div class="liked-page">
    <MusicCollectionHeader
      :kicker="t('music.kicker.playlist')"
      :title="t('nav.likedSongs')"
      :subtitle="loaded ? countLabel : ''"
      :can-play="visible.length > 0"
      @play="playAll(visible)"
      @shuffle="shuffleAll(visible)"
    >
      <template #art>
        <PlaylistCoverMosaic v-if="covers.length" :urls="covers" />
        <svg v-else xmlns="http://www.w3.org/2000/svg" width="56" height="56" viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path></svg>
      </template>
    </MusicCollectionHeader>

    <div v-if="total > 1" class="list-toolbar"><SortSelect v-model="sort" list="tracks" :first="t('sort.likedDesc')" /></div>

    <EmptyState
      v-if="loaded && visible.length === 0 && !hasMore"
      icon="music"
      :title="t('music.liked.emptyTitle')"
      :description="t('music.liked.emptyDesc')"
    />
    <MusicTrackList
      v-else
      :tracks="visible"
      :active-id="currentTrack?.id"
      @play="(track) => playFrom(track, visible)"
    />

    <div v-if="loading" class="liked-status">{{ t('common.loadingDots') }}</div>
    <div v-else-if="error" class="liked-status">
      {{ t('music.liked.loadFailed') }}
      <button class="btn btn-secondary" @click="loadMore">{{ t('common.retry') }}</button>
    </div>
    <div v-else-if="hasMore" class="liked-more">
      <button class="btn btn-secondary" @click="loadMore">{{ t('common.loadMore') }}</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, watch } from 'vue';
import { useMediaSort } from '~/composables/useMediaSort';
import { useRecentList } from '~/composables/useRecentList';
import { useMusicLikes } from '~/composables/useMusicLikes';
import { trackCovers } from '#shared/trackCovers';
import { usePlayTrackList } from '~/composables/usePlayTrackList';

const { t, locale } = useI18n();
useHead({ title: computed(() => t('nav.likedSongs')) });

const sort = useMediaSort(() => 'tracks', () => '');
const { items, total, loading, error, loaded, hasMore, loadMore, reload } = useRecentList('/api/music/favorites', 'items', () => ({ sort: sort.value || undefined }));
const likes = useMusicLikes();
const { playAll, shuffleAll, playFrom, currentTrack } = usePlayTrackList();

// Every loaded track is liked; unliking one (here or in the player) drops it
// from the list at once.
// (A sort starts the list again, without the ones just unliked.)
watch(() => [items.value, items.value.length] as const, ([list, length], [before, previous]) => {
  likes.seed(list.slice(list === before ? previous : 0, length).map((t) => t.id), true);
});
watch(sort, reload);
const visible = computed(() => items.value.filter((t) => likes.isLiked(t.id)));
const covers = computed(() => trackCovers(visible.value));

const countLabel = computed(() => {
  const count = Math.max(0, total.value - (items.value.length - visible.value.length));
  return t('music.songCount', { count: count.toLocaleString(locale.value) }, count);
});

onMounted(loadMore);
</script>

<style scoped>
.list-toolbar {
  display: flex;
  justify-content: flex-end;
  margin-bottom: 12px;
}
.liked-status {
  padding: 40px;
  text-align: center;
  color: var(--text-secondary);
}

.liked-more {
  display: flex;
  justify-content: center;
  padding: 24px 0;
}
</style>
