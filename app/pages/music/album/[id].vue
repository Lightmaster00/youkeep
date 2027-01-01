<template>
  <div class="album-page">
    <!-- The cover, blurred: the top of the page takes its colours. -->
    <div v-if="album?.coverUrl" class="ap-ambient" aria-hidden="true"><img :src="thumbUrl(album.coverUrl, 160)" alt="" /></div>
    <NuxtLink :to="backLink" class="btn btn-secondary ap-back">
      <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="19" y1="12" x2="5" y2="12"></line><polyline points="12 19 5 12 12 5"></polyline></svg>
      {{ album ? album.artistName : t('music.title') }}
    </NuxtLink>

    <div v-if="pending" class="ap-status">{{ t('common.loadingDots') }}</div>
    <div v-else-if="failed || !album" class="ap-status">{{ t('music.album.notFound') }}</div>

    <template v-else>
      <MusicCollectionHeader
        :kicker="typeLabel"
        :subtitle="subtitle"
        :can-play="tracks.length > 0"
        @play="playAll(tracks)"
        @shuffle="shuffleAll(tracks)"
      >
        <template v-if="album.coverUrl" #art>
          <img :src="artUrl(album.coverUrl)" class="ap-cover" alt="" @error="hideCover" />
        </template>
        <template #title>
          <h1 class="page-title ap-title">{{ album.title }}</h1>
          <NuxtLink :to="{ path: '/music', query: { artistId: album.artistId } }" class="ap-artist" data-testid="album-artist-link">
            {{ album.artistName }}
          </NuxtLink>
        </template>
        <template v-if="isAdmin" #buttons>
          <button type="button" class="btn btn-secondary" data-testid="album-edit" @click="editingAlbum = true">Edit album</button>
        </template>
      </MusicCollectionHeader>

      <EmptyState
        v-if="tracks.length === 0"
        icon="music"
        :title="t('music.album.emptyTitle')"
        :description="t('music.album.emptyDesc')"
      />
      <MusicTrackList
        v-else
        :tracks="tracks"
        :active-id="currentTrack?.id"
        track-numbers
        hide-album
        @play="(track) => playFrom(track, tracks)"
      >
        <template #actions="{ track }">
          <MusicTrackExtras :track="track" :list="tracks" @edit="(t) => (editingTrack = t)" />
        </template>
      </MusicTrackList>
    </template>

    <MusicTrackEditModal
      :show="!!editingTrack"
      :track="editingTrack"
      @close="editingTrack = null"
      @saved="handleTrackSaved"
    />
    <MusicAlbumEditModal
      :show="editingAlbum"
      :album="albumForEdit"
      @close="editingAlbum = false"
      @saved="handleAlbumSaved"
    />
  </div>
</template>

<script setup lang="ts">
import { artUrl, thumbUrl } from '~/utils/thumb';
import { ref, computed, onMounted } from 'vue';
import { useRoute } from 'vue-router';
import { useAuth } from '~/composables/useAuth';
import { usePlayTrackList } from '~/composables/usePlayTrackList';

// One album: cover, title, type and year, artist link, Play / Shuffle and the
// tracklist in album order. Admins can edit the album and its tracks here.
definePageMeta({ key: (route) => route.fullPath });

const route = useRoute();
const { isAdmin } = useAuth();
const { playAll, shuffleAll, playFrom, currentTrack } = usePlayTrackList();

const { t, locale } = useI18n();
const album = ref<any>(null);
useHead({ title: computed(() => album.value?.title || t('music.albumType.album')) });
const tracks = ref<any[]>([]);
const pending = ref(true);
const failed = ref(false);
const editingTrack = ref<any>(null);
const editingAlbum = ref(false);

const TYPE_KEYS: Record<string, string> = { album: 'music.albumType.album', single: 'music.albumType.single', ep: 'music.albumType.ep' };
const typeLabel = computed(() => t(TYPE_KEYS[album.value?.type] ?? 'music.albumType.album'));
const subtitle = computed(() => {
  const count = t('music.songCount', { count: tracks.value.length.toLocaleString(locale.value) }, tracks.value.length);
  return [album.value?.year, count].filter(Boolean).join(' · ');
});
const backLink = computed(() => (album.value ? { path: '/music', query: { artistId: album.value.artistId } } : '/music'));

// The edit modal speaks the admin album route's shape.
const albumForEdit = computed(() => album.value && {
  id: album.value.id,
  title: album.value.title,
  release_year: album.value.year,
  cover_url: album.value.coverUrl,
  manual_cover_url: album.value.manualCoverUrl,
});

async function load() {
  pending.value = true;
  failed.value = false;
  try {
    const data = await $fetch<any>(`/api/music/albums/${encodeURIComponent(String(route.params.id ?? ''))}`);
    album.value = data.album;
    tracks.value = data.tracks || [];
  } catch {
    album.value = null;
    failed.value = true;
  } finally {
    pending.value = false;
  }
}

function handleTrackSaved(updated: any) {
  if (editingTrack.value) Object.assign(editingTrack.value, updated);
  editingTrack.value = null;
}

function handleAlbumSaved(updated: any) {
  if (album.value && updated) {
    album.value = {
      ...album.value,
      title: updated.title,
      year: updated.release_year,
      coverUrl: updated.cover_url,
      manualCoverUrl: updated.manual_cover_url,
    };
    for (const t of tracks.value) t.album_title = updated.title;
  }
  editingAlbum.value = false;
}

function hideCover(event: Event) {
  (event.target as HTMLElement).style.display = 'none';
}

onMounted(load);
</script>

<style scoped>
.album-page { position: relative; }
/* Above the blurred cover. */
.album-page > :deep(*:not(.ap-ambient):not(.modal-overlay)) { position: relative; }

.ap-ambient {
  position: absolute;
  pointer-events: none;
  top: calc(-8px - var(--space-links-height));
  left: calc(-1 * var(--page-gutter));
  right: calc(-1 * var(--page-gutter));
  height: 720px;
  overflow: hidden;
  -webkit-mask-image: linear-gradient(#000 45%, transparent);
  mask-image: linear-gradient(#000 45%, transparent);
}
.ap-ambient img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  transform: scale(1.3);
  filter: blur(70px) saturate(1.2) brightness(0.38);
}

/* Beside the menu, the colours fade in instead of starting on a hard line. */
@media (min-width: 1001px) {
  .ap-ambient {
    -webkit-mask-image: linear-gradient(#000 45%, transparent), linear-gradient(90deg, transparent, #000 320px);
    -webkit-mask-composite: source-in;
    mask-image: linear-gradient(#000 45%, transparent), linear-gradient(90deg, transparent, #000 320px);
    mask-composite: intersect;
  }
}

.ap-back {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  margin-bottom: 20px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ap-status {
  padding: 40px;
  text-align: center;
  color: var(--text-secondary);
}

.ap-cover {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.ap-title {
  margin: 0;
  font-size: clamp(40px, 6.4vw, 96px);
  line-height: 0.96;
  letter-spacing: -0.06em;
  overflow-wrap: anywhere;
}

.ap-artist {
  align-self: flex-start;
  margin-top: 8px;
  font-size: 18px;
  color: var(--text-primary);
  font-weight: 500;
  text-decoration: none;
  overflow-wrap: anywhere;
}

.ap-artist:hover,
.ap-artist:focus-visible {
  text-decoration: underline;
}
</style>
