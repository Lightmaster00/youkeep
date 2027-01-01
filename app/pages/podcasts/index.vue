<template>
  <div class="podcasts-page">
    <h1 v-if="!show" class="sr-only">{{ t('nav.podcasts') }}</h1>
    <!-- GRID VIEW -->
    <div v-if="!showId">
      <div class="podcast-filters-bar">
        <input
          v-model="search"
          type="text"
          :placeholder="t('podcasts.searchPlaceholder')"
          class="form-input podcast-search-input"
        />
      </div>

      <template v-if="search">
        <div v-if="episodeSearchPending || episodeSearchFor !== search" class="podcast-loading">{{ t('common.loadingDots') }}</div>
        <div v-else-if="episodeSearchError" class="podcast-error">{{ t('podcasts.searchFailed') }}</div>
        <EmptyState
          v-else-if="episodeSearchResults.length === 0"
          icon="music"
          :title="t('podcasts.noResults')"
          :description="t('podcasts.noEpisodesMatch')"
        />
        <div v-else class="episode-search-results">
          <div
            v-for="episode in episodeSearchResults"
            :key="episode.id"
            class="episode-search-row"
            @click="playEpisodeSearchResult(episode)"
          >
            <span class="episode-search-title" v-html="highlightMatch(episode.title, search)"></span>
            <span class="episode-search-show">{{ episode.show_title }}</span>
          </div>
        </div>
      </template>

      <template v-else>
        <PodcastContinueRow />

        <div class="podcast-toolbar">
          <ViewSwitch v-model="view" :options="viewOptions" :label="t('podcasts.view.label')" />
          <SortSelect v-model="sort" :list="view" />
        </div>

        <template v-if="view === 'episodes'">
          <EmptyState
            v-if="allEpisodes.loaded.value && allEpisodes.items.value.length === 0 && !allEpisodes.error.value"
            icon="music"
            :title="t('podcasts.noEpisodesTitle')"
            :description="t('podcasts.recent.emptyDesc')"
          />
          <div v-else class="media-grid" data-testid="library-episodes">
            <PodcastEpisodeCard
              v-for="episode in allEpisodes.items.value"
              :key="episode.id"
              :episode="episode"
              :active="currentEpisode?.id === episode.id"
              show-actions
              @play="playEpisodeSearchResult"
            />
          </div>
          <div v-if="allEpisodes.loading.value && !allEpisodes.loaded.value" class="podcast-loading">{{ t('common.loadingDots') }}</div>
          <div v-else-if="allEpisodes.error.value" class="podcast-error">
            {{ t('podcasts.episodesLoadFailed') }}
            <button class="btn btn-secondary" @click="allEpisodes.reload()">{{ t('common.retry') }}</button>
          </div>
          <div v-else-if="allEpisodes.hasMore.value" class="podcast-more">
            <button class="btn btn-secondary" :disabled="allEpisodes.loading.value" @click="allEpisodes.loadMore()">{{ t('common.loadMore') }}</button>
          </div>
        </template>

        <div v-else-if="gridPending && shows.length === 0" class="podcast-loading">{{ t('common.loadingDots') }}</div>

        <div v-else-if="gridError" class="podcast-error">{{ t('podcasts.loadFailed') }}</div>

        <EmptyState
          v-else-if="shows.length === 0"
          icon="music"
          :title="t('podcasts.noPodcastsTitle')"
          :description="t('podcasts.noPodcastsDesc')"
        />

        <div v-else class="show-grid">
          <PodcastShowCard v-for="s in shows" :key="s.id" :show="s" :show-visibility="isAdmin" />
        </div>
      </template>
    </div>

    <!-- DETAIL VIEW -->
    <div v-else class="show-detail-view">
      <button @click="goBack" class="btn btn-secondary back-btn">
        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="19" y1="12" x2="5" y2="12"></line><polyline points="12 19 5 12 12 5"></polyline></svg>
        {{ t('podcasts.back') }}
      </button>

      <div v-if="detailPending" class="podcast-loading">{{ t('common.loadingDots') }}</div>
      <div v-else-if="detailError" class="podcast-error">{{ t('podcasts.notFound') }}</div>

      <template v-else-if="show">
        <div class="show-detail-header">
          <img :src="artUrl(show.cover_url) || fallbackCover" @error="handleCoverError" class="show-detail-cover" alt="" />
          <div class="show-detail-info">
            <div class="title-row" style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap;">
              <h1 class="show-detail-title">{{ show.title }}</h1>
              <span v-if="isAdmin" class="badge" :class="getVisBadgeClass(show.visibility)">{{ formatVisibility(show.visibility) }}</span>
              <ShowFollowButton :show-id="show.id" :show-title="show.title" />
            </div>
            <p v-if="show.author" class="show-detail-author">{{ show.author }}</p>
            <p v-if="show.description" class="show-detail-desc">{{ show.description }}</p>
          </div>
        </div>

        <EmptyState
          v-if="episodes.length === 0 && !episodesLoading && !episodesError"
          icon="music"
          :title="t('podcasts.noEpisodesTitle')"
          :description="t('podcasts.noEpisodesDesc')"
        />

        <div v-else class="episode-list">
          <div v-if="episodesTotal > 1" class="podcast-toolbar podcast-toolbar--end"><SortSelect v-model="showSort" list="episodes" /></div>
          <PodcastEpisodeRow
            v-for="ep in episodes"
            :key="ep.id"
            :episode="ep"
            :can-edit="isAdmin"
            @play="playEpisode"
            @edit="openEpisodeEdit"
          />

          <div v-if="episodesLoading" class="podcast-loading">{{ t('common.loadingDots') }}</div>
          <div v-if="episodesError" class="podcast-error">
            {{ t('podcasts.episodesLoadFailed') }}
            <button @click="loadEpisodes" :disabled="episodesLoading" class="btn btn-secondary load-more-btn">{{ t('common.retry') }}</button>
          </div>
          <button
            v-if="episodes.length < episodesTotal"
            @click="loadEpisodes"
            :disabled="episodesLoading"
            class="btn btn-secondary load-more-btn"
          >
            {{ t('common.loadMore') }}
          </button>
        </div>
      </template>
    </div>

    <PodcastEpisodeEditModal
      :show="!!editingEpisode"
      :episode="editingEpisode"
      @close="closeEpisodeEdit"
      @saved="handleEpisodeSaved"
    />
  </div>
</template>

<script setup lang="ts">
import { artUrl } from '~/utils/thumb';
import { setImageFallback } from '~/utils/imageFallback';
import { ref, computed, watch, onMounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useAuth } from '~/composables/useAuth';
import { isSort } from '#shared/mediaSorts';
import { useMediaSort } from '~/composables/useMediaSort';
import { useRecentList } from '~/composables/useRecentList';
import { usePodcastPlayer } from '~/composables/usePodcastPlayer';
import { highlightMatch } from '../../utils/highlightMatch';

const { t } = useI18n();
const { isAdmin } = useAuth();
const { currentEpisode, play: playPodcastEpisode } = usePodcastPlayer();
const route = useRoute();
const router = useRouter();

const showId = computed(() => (route.query.showId ? String(route.query.showId) : ''));

// --- Grid view state ---
const search = ref('');
const shows = ref<any[]>([]);
const gridPending = ref(true);
const gridError = ref(false);

// Shows or episodes (?view=), each with its own orders.
type View = 'shows' | 'episodes';
const view = computed<View>({
  get: () => (route.query.view === 'episodes' ? 'episodes' : 'shows'),
  set: (value) => { router.replace({ query: { ...route.query, sort: undefined, view: value === 'shows' ? undefined : value } }); },
});
const viewOptions = computed(() => [
  { id: 'shows', label: t('podcasts.view.shows') },
  { id: 'episodes', label: t('podcasts.view.episodes') },
]);
const sort = useMediaSort(() => view.value, () => (view.value === 'episodes' ? 'date_desc' : 'name_asc'));
const allEpisodes = useRecentList('/api/podcasts/episodes/recent', 'episodes', () => ({ sort: sort.value }));

function refresh() {
  if (showId.value || search.value) return;
  if (view.value === 'episodes') allEpisodes.reload();
  else fetchShows();
}
watch([view, sort], refresh);

let showsRequestId = 0;

async function fetchShows() {
  const requestId = ++showsRequestId;
  gridPending.value = true;
  gridError.value = false;
  try {
    const params: Record<string, string> = {};
    params.sort = isSort('shows', sort.value) ? sort.value : 'name_asc';
    if (search.value) params.search = search.value;
    const data = await $fetch<any>('/api/podcasts/shows', { params });
    if (requestId !== showsRequestId) return;
    shows.value = data.shows || [];
  } catch (e) {
    if (requestId !== showsRequestId) return;
    shows.value = [];
    gridError.value = true;
  } finally {
    if (requestId !== showsRequestId) return;
    gridPending.value = false;
  }
}

const episodeSearchResults = ref<any[]>([]);
const episodeSearchPending = ref(false);
const episodeSearchError = ref(false);
// The term the shown results belong to: until the (debounced) request for
// the current term answers, the page shows "Loading...", never a premature
// "No results".
const episodeSearchFor = ref<string | null>(null);
let episodeSearchRequestId = 0;

async function fetchEpisodeSearch() {
  const requestId = ++episodeSearchRequestId;
  const term = search.value;
  episodeSearchPending.value = true;
  episodeSearchError.value = false;
  try {
    const data = await $fetch<any>('/api/podcasts/episodes/search', { params: { q: term } });
    if (requestId !== episodeSearchRequestId) return;
    episodeSearchFor.value = term;
    episodeSearchResults.value = data.episodes || [];
  } catch (e) {
    if (requestId !== episodeSearchRequestId) return;
    episodeSearchFor.value = term;
    episodeSearchResults.value = [];
    episodeSearchError.value = true;
  } finally {
    if (requestId !== episodeSearchRequestId) return;
    episodeSearchPending.value = false;
  }
}

// The episodes-search endpoint carries the show's cover art, so it's passed
// through directly to the mini-player — matches how playEpisode() below
// (the detail view's own click handler) sources show_cover_url from the
// already-loaded show, just from the search result row instead.
function playEpisodeSearchResult(ep: any) {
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

let searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
watch(search, () => {
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
  searchDebounceTimer = setTimeout(() => {
    if (search.value) {
      fetchEpisodeSearch();
    } else {
      refresh();
    }
  }, 300);
});

// Keep `search` in sync with ?q= so the header search bar's navigation to
// /podcasts?q=<term> (both in per_space mode, and via /search's "Voir plus
// de podcasts" link) actually triggers a search — Vue Router does not
// remount this component for a query-only navigation to the same route, so
// this must be a watcher, not just an onMounted read.
watch(
  () => route.query.q,
  (newQ) => {
    const newSearch = newQ ? String(newQ) : '';
    if (newSearch !== search.value) {
      search.value = newSearch;
    }
  },
  { immediate: true }
);

// --- Detail view state ---
const show = ref<any>(null);
useHead({ title: computed(() => show.value?.title || t('podcasts.title')) });
const episodes = ref<any[]>([]);
const episodesTotal = ref(0);
const episodesLoading = ref(false);
const episodesError = ref(false);
const detailPending = ref(false);
const detailError = ref(false);

const showSort = useMediaSort(() => 'episodes', () => 'date_desc');
watch(showSort, () => {
  // Another order of the same show: its episodes start again from the first.
  if (!showId.value || !show.value) return;
  detailRequestId++;
  episodes.value = [];
  loadEpisodes();
});

let detailRequestId = 0;

async function fetchShowDetail() {
  const requestId = ++detailRequestId;
  detailPending.value = true;
  detailError.value = false;
  show.value = null;
  episodes.value = [];
  episodesTotal.value = 0;
  episodesError.value = false;
  try {
    const data = await $fetch<any>(`/api/podcasts/shows/${showId.value}`);
    if (requestId !== detailRequestId) return;
    show.value = data.show;
  } catch (e) {
    if (requestId !== detailRequestId) return;
    detailError.value = true;
    detailPending.value = false;
    return;
  }
  detailPending.value = false;
  await loadEpisodes();
}

async function loadEpisodes() {
  if (!showId.value) return;
  const requestId = detailRequestId;
  episodesLoading.value = true;
  episodesError.value = false;
  try {
    const data = await $fetch<any>(`/api/podcasts/shows/${showId.value}/episodes`, {
      params: { limit: 50, offset: episodes.value.length, sort: showSort.value }
    });
    if (requestId !== detailRequestId) return;
    episodes.value.push(...(data.episodes || []));
    episodesTotal.value = data.total || 0;
  } catch (e) {
    if (requestId !== detailRequestId) return;
    episodesError.value = true;
  } finally {
    if (requestId !== detailRequestId) return;
    episodesLoading.value = false;
  }
}

function goBack() {
  router.push('/podcasts');
}

// --- Episode editing ---
const editingEpisode = ref<any | null>(null);

function openEpisodeEdit(episode: any) {
  editingEpisode.value = episode;
}

function closeEpisodeEdit() {
  editingEpisode.value = null;
}

function handleEpisodeSaved(updated: any) {
  const existing = episodes.value.find((e: any) => e.id === updated.id);
  if (existing) Object.assign(existing, updated);
  closeEpisodeEdit();
}

// The episodes endpoint carries no cover art, so the show-level cover and
// title are passed through for the mini-player to display.
function playEpisode(ep: any) {
  if (!ep.local_file_path) return;
  playPodcastEpisode({
    id: ep.id,
    title: ep.title,
    show_title: show.value?.title,
    show_cover_url: show.value?.cover_url ?? null,
    duration: ep.duration ?? null,
    local_file_path: ep.local_file_path,
  });
}

watch(showId, (newId, oldId) => {
  if (newId && newId !== oldId) {
    fetchShowDetail();
  } else if (!newId && oldId) {
    refresh();
  }
});

onMounted(() => {
  if (showId.value) {
    fetchShowDetail();
  } else {
    refresh();
  }
});

// --- Shared formatters (duplicated per-page, matching this codebase's
// existing convention — see music/index.vue, channels.vue, watch/[id].vue,
// none of which share a formatting util module) ---
const fallbackCover = 'data:image/svg+xml;utf8,<svg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\' fill=\'none\' stroke=\'%23666\' stroke-width=\'1.5\'><path d=\'M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z\'></path><path d=\'M19 10v2a7 7 0 0 1-14 0v-2\'></path><line x1=\'12\' y1=\'19\' x2=\'12\' y2=\'23\'></line><line x1=\'8\' y1=\'23\' x2=\'16\' y2=\'23\'></line></svg>';

const handleCoverError = (event: Event) => {
  setImageFallback(event, fallbackCover);
};

const formatVisibility = (vis: string): string => {
  switch (vis) {
    case 'public': return 'Public';
    case 'private': return 'Private';
    case 'ultra_private': return 'Ultra Private';
    default: return vis || 'Public';
  }
};

const getVisBadgeClass = (vis: string): string => {
  switch (vis) {
    case 'public': return 'badge-completed';
    case 'private': return 'badge-downloading';
    case 'ultra_private': return 'badge-failed';
    default: return 'badge-completed';
  }
};
</script>

<style scoped>
.podcast-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px 20px;
  margin-bottom: 24px;
}
.podcast-toolbar--end { justify-content: flex-end; margin-bottom: 12px; }

.podcast-more {
  display: flex;
  justify-content: center;
  padding: 28px 0;
}

.podcast-filters-bar {
  display: flex;
  gap: 12px;
  margin-bottom: 24px;
  flex-wrap: wrap;
}

.podcast-search-input {
  flex: 1;
  /* Same fix as music/index.vue's .music-search-input: the 200px floor
     exceeded the filters bar's content box at a 320px viewport even though
     the input already sits alone on its wrapped line. */
  min-width: 0;
}

.podcast-loading,
.podcast-error {
  padding: 40px;
  text-align: center;
  color: var(--text-secondary);
}

.show-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(180px, 44%), 1fr));
  gap: 32px 20px;
}

.back-btn {
  margin-bottom: 20px;
}

.show-detail-header {
  display: flex;
  gap: 20px;
  align-items: flex-start;
  margin-bottom: 32px;
}

/* Mirrors channels.vue's existing .channel-profile-header stacking. Below 480px
   the 140px cover + 20px gap leave too little width for the info column
   (title, author, description) to hold real content without overflowing. */
@media (max-width: 480px) {
  .show-detail-header {
    flex-direction: column;
    align-items: center;
    text-align: center;
  }
}

.show-detail-cover {
  width: 200px;
  height: 200px;
  border-radius: 20px;
  object-fit: cover;
  flex-shrink: 0;
}

.show-detail-info {
  /* Long unbroken text (URLs) wraps instead of widening the header. */
  min-width: 0;
  max-width: 100%;
  flex: 1;
}

@media (max-width: 480px) {
  .show-detail-info {
    align-self: stretch;
  }
}

.show-detail-title {
  font-size: 24px;
  font-weight: 700;
  overflow-wrap: anywhere;
}

.show-detail-author {
  color: var(--text-secondary);
  font-size: 14px;
  margin-top: 2px;
}

.show-detail-author {
  overflow-wrap: anywhere;
}

.show-detail-desc {
  overflow-wrap: anywhere;
  color: var(--text-secondary);
  margin-top: 8px;
  max-width: 720px;
  line-height: 1.5;
}

.episode-list {
  border: 1px solid var(--border-color);
  border-radius: var(--border-radius-lg);
  padding: 8px 16px 16px;
}

.episode-search-results {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.episode-search-row {
  padding: 10px 12px;
  border-radius: 8px;
  cursor: pointer;
}

.episode-search-row:hover {
  background: var(--surface-hover);
}

.episode-search-title {
  font-weight: 500;
}

.episode-search-show {
  color: var(--text-secondary);
  margin-left: 8px;
  font-size: 13px;
}

.load-more-btn {
  margin-top: 12px;
}

</style>
