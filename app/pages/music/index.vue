<template>
  <div class="music-page">
    <h1 class="sr-only">{{ t('nav.music') }}</h1>
    <!-- GRID VIEW -->
    <div v-if="!artistId">
      <div class="music-filters-bar">
        <input
          v-model="search"
          type="text"
          :placeholder="t('music.searchPlaceholder')"
          class="form-input music-search-input"
        />
        <template v-if="!search">
          <select v-model="genre" class="form-input" :aria-label="t('music.allGenres')">
            <option value="">{{ t('music.allGenres') }}</option>
            <option v-for="g in facets.genres" :key="g" :value="g">{{ g }}</option>
          </select>
          <select v-model="language" class="form-input" :aria-label="t('music.allLanguages')">
            <option value="">{{ t('music.allLanguages') }}</option>
            <option v-for="l in facets.languages" :key="l" :value="l">{{ languageName(l, locale) }}</option>
          </select>
          <select v-model="year" class="form-input" :aria-label="t('music.allYears')">
            <option value="">{{ t('music.allYears') }}</option>
            <option v-for="y in facets.years" :key="y" :value="y">{{ y }}</option>
          </select>
        </template>
      </div>

      <template v-if="search">
        <div v-if="trackSearchPending || trackSearchFor !== search" class="music-loading">{{ t('common.loadingDots') }}</div>
        <div v-else-if="trackSearchError" class="music-error">{{ t('music.searchFailed') }}</div>
        <EmptyState
          v-else-if="trackSearchResults.length === 0"
          icon="music"
          :title="t('music.noResults')"
          :description="t('music.noTracksMatch')"
        />
        <div v-else class="track-search-results">
          <div
            v-for="track in trackSearchResults"
            :key="track.id"
            class="track-row"
            :class="{ 'now-playing': currentTrack?.id === track.id }"
            @click="playTrackSearchResult(track)"
          >
            <span class="track-row-title" v-html="highlightMatch(track.title, search)"></span>
            <span class="track-row-artist">{{ track.artist_name }}</span>
            <MusicTrackActions :track-id="track.id" class="track-search-actions" />
          </div>
        </div>
      </template>

      <template v-else>
        <div v-if="playlists.length > 0" class="playlists-row">
          <MusicMixTile
            v-for="playlist in playlists"
            :key="playlist.key"
            class="playlists-row-tile"
            :title="playlistLabel(playlist)"
            :count="playlist.tracks.length"
            :covers="trackCovers(playlist.tracks)"
            @play="playPlaylist(playlist)"
          />
        </div>

        <div class="music-toolbar">
          <ViewSwitch v-model="view" :options="viewOptions" :label="t('music.view.label')" />
          <SortSelect v-model="sort" :list="view" />
        </div>

        <template v-if="view !== 'artists'">
          <EmptyState
            v-if="list.loaded.value && list.items.value.length === 0 && !list.error.value"
            icon="music"
            :title="hasActiveFilters ? t('music.noResults') : t(view === 'albums' ? 'music.view.noAlbumsTitle' : 'music.view.noSongsTitle')"
            :description="hasActiveFilters ? t('music.view.noMatch') : t('music.recent.emptyDesc')"
          />
          <div v-else-if="view === 'albums'" class="album-grid" data-testid="library-albums">
            <MusicAlbumTile v-for="album in list.items.value" :key="album.id" :album="album" />
          </div>
          <MusicTrackList
            v-else
            data-testid="library-songs"
            :tracks="list.items.value"
            :active-id="currentTrack?.id"
            @play="(track) => playFrom(track, list.items.value)"
          />
          <div v-if="list.loading.value && !list.loaded.value" class="music-loading">{{ t('common.loadingDots') }}</div>
          <div v-else-if="list.error.value" class="music-error">
            {{ t('music.view.loadFailed') }}
            <button class="btn btn-secondary" @click="list.reload()">{{ t('common.retry') }}</button>
          </div>
          <div v-else-if="list.hasMore.value" class="music-more">
            <button class="btn btn-secondary" :disabled="list.loading.value" @click="list.loadMore()">{{ t('common.loadMore') }}</button>
          </div>
        </template>

        <div v-else-if="gridPending && artists.length === 0" class="music-loading">{{ t('common.loadingDots') }}</div>

        <div v-else-if="gridError" class="music-error">{{ t('music.loadArtistsFailed') }}</div>

        <EmptyState
          v-else-if="artists.length === 0"
          icon="music"
          :title="hasActiveFilters ? t('music.noResults') : t('music.noArtistsTitle')"
          :description="hasActiveFilters ? t('music.noResultsFilters') : t('music.noArtistsDesc')"
        />

        <div v-else class="artist-grid">
          <div
            v-for="a in artists"
            :key="a.id"
            class="artist-card"
            @click="router.push({ path: '/music', query: { artistId: a.id } })"
          >
            <img :src="artUrl(a.avatar_url) || fallbackAvatar" @error="handleAvatarError" class="artist-card-avatar" alt="" />
            <div class="artist-card-body">
              <h3 class="artist-card-name">{{ a.name }}</h3>
              <p class="artist-card-meta">{{ t('music.trackCountPlain', { count: a.track_count.toLocaleString(locale) }, a.track_count) }}</p>
              <span v-if="isAdmin" class="badge" :class="visibilityBadgeClass(a.visibility)">{{ formatVisibility(a.visibility) }}</span>
            </div>
          </div>
        </div>
      </template>
    </div>

    <!-- ARTIST PAGE -->
    <MusicArtistPage v-else :key="artistId" :artist-id="artistId" />
  </div>
</template>

<script setup lang="ts">
import { trackCovers } from '#shared/trackCovers';
import { artUrl } from '~/utils/thumb';
import { languageName } from '~/utils/languageName';
import { setImageFallback } from '~/utils/imageFallback';
import { ref, computed, watch, onMounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useAuth } from '~/composables/useAuth';
import { useMediaSort } from '~/composables/useMediaSort';
import { usePlayTrackList } from '~/composables/usePlayTrackList';
import { useRecentList } from '~/composables/useRecentList';
import { useMusicPlayer } from '~/composables/useMusicPlayer';
import { highlightMatch } from '../../utils/highlightMatch';
import { formatVisibility, visibilityBadgeClass } from '../../utils/musicVisibilityBadge';

const { isAdmin } = useAuth();
const { currentTrack, play: playMusicTrack } = useMusicPlayer();
const route = useRoute();
const router = useRouter();

const artistId = computed(() => (route.query.artistId ? String(route.query.artistId) : ''));
const { t, locale } = useI18n();
useHead({ title: computed(() => t('music.title')) });

// --- Grid view state ---
const search = ref('');
const genre = ref('');
const language = ref('');
const year = ref('');
const artists = ref<any[]>([]);
const facets = ref<{ genres: string[]; languages: string[]; years: number[] }>({ genres: [], languages: [], years: [] });
const gridPending = ref(true);
const gridError = ref(false);

const hasActiveFilters = computed(() => !!(search.value || genre.value || language.value || year.value));

// --- The three views of the library: artists, albums or songs (?view=) ---
type View = 'artists' | 'albums' | 'tracks';
const DEFAULT_SORT: Record<View, string> = { artists: 'name_asc', albums: 'date_desc', tracks: 'added_desc' };
const view = computed<View>({
  get: () => (route.query.view === 'albums' ? 'albums' : route.query.view === 'songs' ? 'tracks' : 'artists'),
  // Each view has its own orders: the sort starts again from the default one.
  set: (value) => { router.replace({ query: { ...route.query, sort: undefined, view: value === 'artists' ? undefined : value === 'tracks' ? 'songs' : value } }); },
});
const viewOptions = computed(() => [
  { id: 'artists', label: t('music.view.artists') },
  { id: 'albums', label: t('music.view.albums') },
  { id: 'tracks', label: t('music.view.songs') },
]);
const sort = useMediaSort(() => view.value, () => DEFAULT_SORT[view.value]);
const listParams = () => ({
  genre: genre.value || undefined,
  language: language.value || undefined,
  year: year.value ? String(year.value) : undefined,
  sort: sort.value,
});
const albumList = useRecentList('/api/music/albums', 'albums', listParams);
const songList = useRecentList('/api/music/tracks', 'tracks', listParams);
const list = computed(() => (view.value === 'albums' ? albumList : songList));
const { playFrom } = usePlayTrackList();

// --- Automatic playlists ---
// The label is worded from the key when shown, so it follows the UI language.
const playlists = ref<Array<{ key: string; genre?: string; tracks: any[] }>>([]);

function playlistLabel(p: { key: string; genre?: string }): string {
  switch (p.key) {
    case 'most-played': return t('music.mix.mostPlayed');
    case 'recently-added': return t('music.mix.recentlyAdded');
    case 'rediscover': return t('music.mix.rediscover');
    default: return t('music.mix.genre', { genre: p.genre ?? '' });
  }
}

async function fetchPlaylists() {
  const results: Array<{ key: string; genre?: string; tracks: any[] }> = [];

  try {
    const mostPlayed = await $fetch<any>('/api/music/playlists/most-played');
    if (mostPlayed.tracks?.length > 0) {
      results.push({ key: 'most-played', tracks: mostPlayed.tracks });
    }
  } catch (e) { /* silently skip this card on error */ }

  try {
    const recentlyAdded = await $fetch<any>('/api/music/playlists/recently-added');
    if (recentlyAdded.tracks?.length > 0) {
      results.push({ key: 'recently-added', tracks: recentlyAdded.tracks });
    }
  } catch (e) { /* silently skip this card on error */ }

  try {
    const rediscover = await $fetch<any>('/api/music/playlists/rediscover');
    if (rediscover.tracks?.length > 0) {
      results.push({ key: 'rediscover', tracks: rediscover.tracks });
    }
  } catch (e) { /* silently skip this card on error */ }

  for (const g of facets.value.genres) {
    try {
      const genreMix = await $fetch<any>('/api/music/playlists/genre-mix', { params: { genre: g } });
      if (genreMix.tracks?.length > 0) {
        results.push({ key: `genre-${g}`, genre: g, tracks: genreMix.tracks });
      }
    } catch (e) { /* silently skip this card on error */ }
  }

  playlists.value = results;
}

function playPlaylist(playlist: { tracks: any[] }) {
  if (playlist.tracks.length === 0) return;
  playMusicTrack(playlist.tracks[0], playlist.tracks);
}

let artistsRequestId = 0;

async function fetchArtists() {
  const requestId = ++artistsRequestId;
  gridPending.value = true;
  gridError.value = false;
  try {
    const params: Record<string, string> = {};
    // The filters' choices come with the artists, whatever the view.
    if (view.value === 'artists') params.sort = sort.value;
    if (search.value) params.search = search.value;
    if (genre.value) params.genre = genre.value;
    if (language.value) params.language = language.value;
    if (year.value) params.year = year.value;
    const data = await $fetch<any>('/api/music/artists', { params });
    if (requestId !== artistsRequestId) return;
    artists.value = data.artists || [];
    facets.value = data.facets || { genres: [], languages: [], years: [] };
    if (!hasActiveFilters.value && playlists.value.length === 0) {
      fetchPlaylists();
    }
  } catch (e) {
    if (requestId !== artistsRequestId) return;
    artists.value = [];
    gridError.value = true;
  } finally {
    if (requestId !== artistsRequestId) return;
    gridPending.value = false;
  }
}

const trackSearchResults = ref<any[]>([]);
const trackSearchPending = ref(false);
const trackSearchError = ref(false);
// The term the shown results belong to: until the (debounced) request for
// the current term answers, the page shows "Loading...", never a premature
// "No results".
const trackSearchFor = ref<string | null>(null);
let trackSearchRequestId = 0;

async function fetchTrackSearch() {
  const requestId = ++trackSearchRequestId;
  const term = search.value;
  trackSearchPending.value = true;
  trackSearchError.value = false;
  try {
    const data = await $fetch<any>('/api/music/tracks/search', { params: { q: term } });
    if (requestId !== trackSearchRequestId) return;
    trackSearchFor.value = term;
    trackSearchResults.value = data.tracks || [];
  } catch (e) {
    if (requestId !== trackSearchRequestId) return;
    trackSearchFor.value = term;
    trackSearchResults.value = [];
    trackSearchError.value = true;
  } finally {
    if (requestId !== trackSearchRequestId) return;
    trackSearchPending.value = false;
  }
}

function playTrackSearchResult(track: any) {
  if (!track.local_file_path) return;
  playMusicTrack(track, trackSearchResults.value);
}

let searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
watch(search, () => {
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
  searchDebounceTimer = setTimeout(() => {
    if (search.value) {
      fetchTrackSearch();
    } else {
      refresh();
    }
  }, 300);
});
function refresh() {
  if (artistId.value || search.value) return;
  if (view.value !== 'artists') list.value.reload();
  if (view.value === 'artists' || facets.value.genres.length === 0) fetchArtists();
}
watch([genre, language, year, view, sort], refresh);

// Keep `search` in sync with ?q= so the header search bar's navigation to
// /music?q=<term> (both in per_space mode, and via /search's "Voir plus de
// musique" link) actually triggers a search — Vue Router does not remount
// this component for a query-only navigation to the same route, so this
// must be a watcher, not just an onMounted read.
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

// The artist page (MusicArtistPage) loads itself; the library grid is
// (re)loaded when it is shown.
watch(artistId, (newId, oldId) => {
  if (!newId && oldId) refresh();
});

onMounted(() => {
  refresh();
});

const fallbackAvatar = 'data:image/svg+xml;utf8,<svg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\' fill=\'%23666\'><circle cx=\'12\' cy=\'12\' r=\'10\'></circle><path d=\'M12 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10zm0 2c-3.33 0-10 1.67-10 5v2h20v-2c0-3.33-6.67-5-10-5z\'></path></svg>';

const handleAvatarError = (event: Event) => {
  setImageFallback(event, fallbackAvatar);
};
</script>

<style scoped>
.music-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px 20px;
  margin-bottom: 24px;
}

.album-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(160px, 44%), 1fr));
  gap: 28px 20px;
}

.music-more {
  display: flex;
  justify-content: center;
  padding: 28px 0;
}

.music-filters-bar {
  display: flex;
  gap: 12px;
  margin-bottom: 24px;
  flex-wrap: wrap;
}

.music-search-input {
  flex: 1;
  /* min-width: 200px was a hard floor that exceeded the filters bar's own
     content box (192px) at a 320px viewport, even though the input already
     sits alone on its wrapped line. flex: 1 already sizes it sensibly at
     every wider width — dropping the floor lets it shrink the last few
     pixels instead of overflowing. */
  min-width: 0;
}

.music-filters-bar select.form-input {
  width: auto;
  flex: 0 1 auto;
  min-width: 150px;
}

@media (max-width: 640px) {
  .music-search-input { flex-basis: 100%; }
  .music-filters-bar select.form-input { flex: 1 1 0; min-width: 0; text-overflow: ellipsis; }
}

.playlists-row {
  display: flex;
  gap: 20px;
  overflow-x: auto;
  margin-bottom: 36px;
  padding: 4px 4px 8px;
  margin-inline: -4px;
}

.playlists-row-tile { flex: 0 0 clamp(140px, 13vw, 180px); }

.music-loading,
.music-error {
  padding: 40px;
  text-align: center;
  color: var(--text-secondary);
}

.artist-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(150px, 44%), 1fr));
  gap: 28px 20px;
}

.artist-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  min-width: 0;
  text-align: center;
  cursor: pointer;
}

.artist-card:hover .artist-card-avatar { filter: brightness(1.12); }

.artist-card-avatar {
  width: 100%;
  height: auto;
  aspect-ratio: 1;
  border-radius: 50%;
  object-fit: cover;
  margin-bottom: 14px;
  background: var(--bg-surface);
  transition: filter var(--duration-base) var(--ease-standard);
}

.artist-card-name {
  font-size: 16px;
  font-weight: 500;
  letter-spacing: -0.015em;
  margin-bottom: 2px;
  overflow-wrap: anywhere;
}

.artist-card-meta {
  font-size: 13px;
  color: var(--text-secondary);
  margin-bottom: 8px;
}

.track-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 0;
  border-bottom: 1px solid rgba(255, 255, 255, 0.05);
  font-size: 14px;
  cursor: pointer;
  /* Keeps trailing actions reachable on a narrow row by scrolling it. */
  overflow-x: auto;
}

.track-row:hover {
  background: rgba(255, 255, 255, 0.03);
}

.track-row.now-playing {
  color: var(--accent-primary);
}

.track-row:last-child {
  border-bottom: none;
}

.track-search-results {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.track-row-title {
  font-weight: 500;
}

.track-row-artist {
  color: var(--text-secondary);
  margin-left: 8px;
  font-size: 13px;
}

.track-search-actions {
  margin-left: auto;
}
</style>
