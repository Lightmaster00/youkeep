<template>
  <div class="search-page">
    <h1 class="search-page-title">{{ t('search.resultsFor', { query }) }}</h1>

    <!-- Long videos, then Shorts in their own section: never interleaved. -->
    <section v-if="isEnabled('video')" class="search-section" data-testid="search-videos">
      <h2 class="search-section-title">{{ t('search.videos') }}</h2>
      <div v-if="videosPending" class="search-loading">{{ t('common.loadingDots') }}</div>
      <div v-else-if="videosError" class="search-error">{{ t('search.loadVideosFailed') }}</div>
      <EmptyState
        v-else-if="videos.length === 0"
        icon="video"
        :title="t('search.noVideos')"
        :description="shorts.length > 0 ? t('search.noLongDesc') : t('search.noVideosDesc')"
      />
      <template v-else>
        <div class="video-grid stagger-in">
          <VideoCard v-for="video in videos" :key="video.id" :video="video" :search-query="query" />
        </div>
        <NuxtLink :to="{ path: '/', query: { q: query } }" class="search-see-more">{{ t('search.seeMoreVideos') }}</NuxtLink>
      </template>
    </section>

    <section v-if="isEnabled('video') && shorts.length > 0" class="search-section" data-testid="search-shorts">
      <h2 class="search-section-title">{{ t('search.shorts') }}</h2>
      <div class="video-shorts-grid">
        <VideoCard v-for="video in shorts" :key="video.id" :video="video" :search-query="query" />
      </div>
    </section>

    <!-- What is said in the videos: each result opens at that moment. -->
    <section v-if="isEnabled('video') && spoken.results.length > 0" class="search-section" data-testid="search-spoken">
      <h2 class="search-section-title">{{ t('search.spoken') }}</h2>
      <SubtitleResults :results="spoken.results" />
      <button v-if="spoken.hasMore && !spokenAll" type="button" class="btn btn-secondary-dark search-show-more" :disabled="spokenLoading" data-testid="spoken-more" @click="showAllSpoken">{{ t('common.showMore') }}</button>
    </section>

    <section v-if="isEnabled('music')" class="search-section">
      <h2 class="search-section-title">{{ t('search.music') }}</h2>
      <div v-if="tracksPending" class="search-loading">{{ t('common.loadingDots') }}</div>
      <div v-else-if="tracksError" class="search-error">{{ t('search.loadMusicFailed') }}</div>
      <EmptyState
        v-else-if="tracks.length === 0"
        icon="music"
        :title="t('search.noTracks')"
        :description="t('search.noTracksDesc')"
      />
      <template v-else>
        <div class="search-result-rows">
          <div
            v-for="track in tracks"
            :key="track.id"
            class="search-result-row"
            @click="playTrack(track)"
          >
            <span class="search-result-title" v-html="highlightMatch(track.title, query)"></span>
            <span class="search-result-subtitle">{{ track.artist_name }}</span>
          </div>
        </div>
        <NuxtLink :to="{ path: '/music', query: { q: query } }" class="search-see-more">{{ t('search.seeMoreMusic') }}</NuxtLink>
      </template>
    </section>

    <section v-if="isEnabled('podcasts')" class="search-section">
      <h2 class="search-section-title">{{ t('search.podcasts') }}</h2>
      <div v-if="episodesPending" class="search-loading">{{ t('common.loadingDots') }}</div>
      <div v-else-if="episodesError" class="search-error">{{ t('search.loadPodcastsFailed') }}</div>
      <EmptyState
        v-else-if="episodes.length === 0"
        icon="music"
        :title="t('search.noEpisodes')"
        :description="t('search.noEpisodesDesc')"
      />
      <template v-else>
        <div class="search-result-rows">
          <div
            v-for="episode in episodes"
            :key="episode.id"
            class="search-result-row"
            @click="playEpisode(episode)"
          >
            <span class="search-result-title" v-html="highlightMatch(episode.title, query)"></span>
            <span class="search-result-subtitle">{{ episode.show_title }}</span>
          </div>
        </div>
        <NuxtLink :to="{ path: '/podcasts', query: { q: query } }" class="search-see-more">{{ t('search.seeMorePodcasts') }}</NuxtLink>
      </template>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { useMusicPlayer } from '~/composables/useMusicPlayer';
import { usePodcastPlayer } from '~/composables/usePodcastPlayer';
import SubtitleResults, { type SubtitleResult } from '~/components/SubtitleResults.vue';
import { highlightMatch } from '../utils/highlightMatch';

const { t } = useI18n();
useHead({ title: computed(() => t('search.title')) });

const route = useRoute();
const query = computed(() => (route.query.q ? String(route.query.q) : ''));
const { isEnabled } = useModules();

const { play: playMusicTrack } = useMusicPlayer();
const { play: playPodcastEpisode } = usePodcastPlayer();

// One useAsyncData per section, through useRequestFetch: the SSR render
// carries the viewer's cookies (private results included) and hydrates as is.
const requestFetch = useRequestFetch();
const seed = useFeedSeed();
const section = (key: string, enabled: () => boolean, load: () => Promise<any[]>) => useAsyncData<any[]>(
  () => `search-${key}:${query.value}`,
  () => (query.value && enabled() ? load() : Promise.resolve([])),
  { default: () => [] },
);

interface SpokenResults { results: SubtitleResult[]; hasMore: boolean }
const noSpoken = (): SpokenResults => ({ results: [], hasMore: false });

const [videosState, shortsState, spokenState, tracksState, episodesState] = await Promise.all([
  section('videos', () => isEnabled('video'), async () =>
    ((await requestFetch<any, string>('/api/videos', { params: { q: query.value, status: 'completed', limit: 10, seed, type: 'video' } }))?.videos || [])),
  // A Shorts failure only hides that section: the long videos still show.
  section('shorts', () => isEnabled('video'), async () =>
    ((await requestFetch<any, string>('/api/videos', { params: { q: query.value, status: 'completed', limit: 12, seed, type: 'short' } }).catch(() => null))?.videos || [])),
  // Same for the subtitles: without them the section is simply not there.
  useAsyncData<SpokenResults>(
    () => `search-spoken:${query.value}`,
    async () => {
      if (!query.value || !isEnabled('video')) return noSpoken();
      const found = await requestFetch<any>('/api/videos/subtitle-search', { params: { q: query.value } }).catch(() => null);
      return found?.results ? found : noSpoken();
    },
    { default: noSpoken },
  ),
  section('tracks', () => isEnabled('music'), async () =>
    ((await requestFetch<any>('/api/music/tracks/search', { params: { q: query.value } }))?.tracks || []).slice(0, 10)),
  section('episodes', () => isEnabled('podcasts'), async () =>
    ((await requestFetch<any>('/api/podcasts/episodes/search', { params: { q: query.value } }))?.episodes || []).slice(0, 10)),
]);

const videos = computed(() => videosState.data.value || []);
const videosPending = computed(() => videosState.pending.value);
const videosError = computed(() => !!videosState.error.value);
const shorts = computed(() => shortsState.data.value || []);
const spokenAll = ref<SpokenResults | null>(null);
const spokenLoading = ref(false);
const spoken = computed(() => spokenAll.value ?? spokenState.data.value ?? noSpoken());
watch(query, () => { spokenAll.value = null; });

async function showAllSpoken() {
  const asked = query.value;
  spokenLoading.value = true;
  try {
    const found = await $fetch<SpokenResults>('/api/videos/subtitle-search', { params: { q: asked, limit: 30 } });
    if (asked === query.value && found?.results) spokenAll.value = found;
  } catch {
    // The first results stay, and the button can be pressed again.
  } finally {
    spokenLoading.value = false;
  }
}
const tracks = computed(() => tracksState.data.value || []);
const tracksPending = computed(() => tracksState.pending.value);
const tracksError = computed(() => !!tracksState.error.value);
const episodes = computed(() => episodesState.data.value || []);
const episodesPending = computed(() => episodesState.pending.value);
const episodesError = computed(() => !!episodesState.error.value);

function playTrack(track: any) {
  playMusicTrack(track, tracks.value);
}

function playEpisode(ep: any) {
  if (!ep.local_file_path) return;
  playPodcastEpisode({
    id: ep.id,
    title: ep.title,
    show_title: ep.show_title,
    show_cover_url: ep.show_cover_url ?? null,
    duration: ep.duration ?? null,
    local_file_path: ep.local_file_path,
  });
}

</script>

<style scoped>
.video-grid {
  display: grid;
  grid-template-columns: repeat(max(1, calc(4 + var(--grid-offset, 0))), 1fr);
  gap: 20px;
  margin-bottom: 32px;
}

@media (max-width: 1400px) {
  .video-grid { grid-template-columns: repeat(max(1, calc(3 + var(--grid-offset, 0))), 1fr); }
}

@media (max-width: 1000px) {
  .video-grid { grid-template-columns: repeat(max(1, calc(2 + var(--grid-offset, 0))), 1fr); }
}

@media (max-width: 640px) {
  .video-grid { grid-template-columns: 1fr; }
}

.search-page {
  padding: 24px;
}

.search-page-title {
  margin-bottom: 24px;
}

.search-section {
  margin-bottom: 32px;
}

.search-section-title {
  margin-bottom: 12px;
}

.search-see-more {
  display: inline-block;
  margin-top: 12px;
  color: var(--accent-primary);
}

.search-show-more {
  margin-top: 12px;
}

.search-loading,
.search-error {
  color: var(--text-secondary);
  padding: 12px 0;
}

.search-result-rows {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.search-result-row {
  padding: 10px 12px;
  border-radius: 8px;
  cursor: pointer;
}

.search-result-row:hover {
  background: var(--surface-hover);
}

.search-result-title {
  font-weight: 500;
}

.search-result-subtitle {
  color: var(--text-secondary);
  margin-left: 8px;
  font-size: 13px;
}
</style>
