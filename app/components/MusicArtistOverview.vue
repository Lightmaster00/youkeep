<template>
  <div class="mao">
    <section v-if="overview.popular.length > 0" class="mao-section" :aria-label="t('music.artist.popular')">
      <h2 class="mao-title">{{ t('music.artist.popular') }}</h2>
      <MusicTrackList
        :tracks="overview.popular"
        :active-id="currentTrack?.id"
        @play="(track) => playFrom(track, overview.popular)"
      >
        <template #actions="{ track }">
          <MusicTrackExtras :track="track" :list="overview.popular" @edit="(t) => emit('edit', t)" />
        </template>
      </MusicTrackList>
      <button
        v-if="overview.counts.tracks > overview.popular.length"
        type="button"
        class="btn btn-secondary mao-more"
        data-testid="popular-show-more"
        @click="emit('show-songs')"
      >
        {{ t('common.showMore') }}
      </button>
    </section>

    <section v-if="overview.latest" class="mao-section" :aria-label="t('music.artist.latest')">
      <h2 class="mao-title">{{ t('music.artist.latest') }}</h2>
      <NuxtLink
        v-if="overview.latest.kind === 'album'"
        :to="`/music/album/${overview.latest.album.id}`"
        class="mao-latest"
        data-testid="latest-release"
      >
        <img :src="artUrl(overview.latest.album.cover_url) || fallbackCover" class="mao-latest-cover" alt="" @error="onCoverError" />
        <span class="mao-latest-text">
          <span class="mao-latest-title">{{ overview.latest.album.title }}</span>
          <span class="mao-latest-meta">{{ latestAlbumMeta }}</span>
        </span>
      </NuxtLink>
      <button
        v-else
        type="button"
        class="mao-latest"
        data-testid="latest-release"
        @click="playFrom(overview.latest.track, [overview.latest.track])"
      >
        <img :src="overview.latest.track.local_thumbnail_path || artUrl(overview.latest.track.album_cover_url) || fallbackCover" class="mao-latest-cover" alt="" @error="onCoverError" />
        <span class="mao-latest-text">
          <span class="mao-latest-title">{{ overview.latest.track.title }}</span>
          <span class="mao-latest-meta">{{ t('music.song') }}</span>
        </span>
      </button>
    </section>

    <DiscoverRow v-if="overview.albums.length > 0" :title="t('music.artist.albums')">
      <MusicAlbumTile v-for="album in overview.albums" :key="album.id" :album="album" :show-artist="false" />
    </DiscoverRow>

    <DiscoverRow v-if="overview.singles.length > 0" :title="t('music.artist.singles')">
      <MusicAlbumTile v-for="album in overview.singles" :key="album.id" :album="album" :show-artist="false" />
    </DiscoverRow>
  </div>
</template>

<script setup lang="ts">
import { artUrl } from '~/utils/thumb';
import { setImageFallback } from '~/utils/imageFallback';
import { computed } from 'vue';
import { usePlayTrackList } from '~/composables/usePlayTrackList';

// Overview tab of the artist page: Popular (5 rows, "Show more" opens the
// Songs tab), the latest release, and the Albums / Singles & EPs rows (each
// only when not empty).
const { t } = useI18n();
const props = defineProps<{ overview: any }>();
const emit = defineEmits<{ 'show-songs': []; edit: [track: any] }>();

const { playFrom, currentTrack } = usePlayTrackList();

const TYPE_KEYS: Record<string, string> = { album: 'music.albumType.album', single: 'music.albumType.single', ep: 'music.albumType.ep' };

const latestAlbumMeta = computed(() => {
  const album = props.overview.latest?.album;
  if (!album) return '';
  return [t(TYPE_KEYS[album.album_type] ?? 'music.albumType.album'), album.release_year].filter(Boolean).join(' · ');
});

const fallbackCover = 'data:image/svg+xml;utf8,<svg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\' fill=\'none\' stroke=\'%23666\' stroke-width=\'1.5\'><circle cx=\'12\' cy=\'12\' r=\'10\'></circle><circle cx=\'12\' cy=\'12\' r=\'3\'></circle></svg>';

function onCoverError(event: Event) {
  setImageFallback(event, fallbackCover);
}
</script>

<style scoped>
.mao-section {
  margin-bottom: 32px;
  min-width: 0;
}

.mao-title {
  font-size: 18px;
  font-weight: 700;
  margin: 0 0 12px;
}

.mao-more {
  margin-top: 12px;
}

.mao-latest {
  display: flex;
  align-items: center;
  gap: 16px;
  max-width: 100%;
  padding: 12px;
  border: 1px solid var(--border-color);
  border-radius: var(--border-radius-lg);
  background: rgba(255, 255, 255, 0.05);
  color: inherit;
  font: inherit;
  text-align: left;
  text-decoration: none;
  cursor: pointer;
  transition: border-color 0.2s ease;
}

.mao-latest:hover,
.mao-latest:focus-visible {
  border-color: rgba(255, 255, 255, 0.22);
}

.mao-latest-cover {
  width: 88px;
  height: 88px;
  flex-shrink: 0;
  border-radius: var(--border-radius-md);
  object-fit: cover;
  background: rgba(255, 255, 255, 0.04);
}

.mao-latest-text {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.mao-latest-title {
  font-weight: 600;
  overflow-wrap: anywhere;
}

.mao-latest-meta {
  font-size: 13px;
  color: var(--text-secondary);
}

@media (max-width: 560px) {
  .mao-latest {
    width: 100%;
  }

  .mao-latest-cover {
    width: 64px;
    height: 64px;
  }
}
</style>
