<template>
  <div
    class="media-card"
    :class="{ 'now-playing': active, 'is-unplayable': !track.local_file_path }"
    @click="emit('play', track)"
  >
    <img :src="cover" @error="onCoverError" class="media-card-cover" alt="" width="320" height="320" loading="lazy" decoding="async" />
    <div class="media-card-body">
      <h3 class="media-card-title" :title="track.title">
        <!-- The card is clickable with the mouse; keyboards and screen readers get this button
             (the card holds other links and buttons, so it cannot be one itself). -->
        <button type="button" class="media-card-play" :data-testid="`play-${track.id}`" @click.stop="emit('play', track)">
          <span class="sr-only">{{ t('music.play') }} </span><span class="media-card-title-text">{{ track.title }}</span>
        </button>
      </h3>
      <NuxtLink
        v-if="track.artist_id"
        :to="{ path: '/music', query: { artistId: track.artist_id } }"
        class="media-card-sub"
        @click.stop
      >{{ track.artist_name }}</NuxtLink>
      <p v-if="track.album_title" class="media-card-meta">{{ track.album_title }}</p>
      <MusicTrackActions v-if="showActions" :track-id="track.id" class="media-card-actions" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { setImageFallback } from '~/utils/imageFallback';
import { thumbUrl, artUrl } from '~/utils/thumb';
import { computed } from 'vue';

// Card for one track (Home "Recently added music" row, /music/recent). Same
// markup and look as the show cards of the Podcasts library. `showActions`
// adds the like and "Add to playlist" buttons (logged-in users only).
const { t } = useI18n();
const props = defineProps<{ track: any; active?: boolean; showActions?: boolean }>();
const emit = defineEmits<{ play: [track: any] }>();

const fallbackCover = 'data:image/svg+xml;utf8,<svg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\' fill=\'none\' stroke=\'%23666\' stroke-width=\'1.5\'><path d=\'M9 18V5l12-2v13\'></path><circle cx=\'6\' cy=\'18\' r=\'3\'></circle><circle cx=\'18\' cy=\'16\' r=\'3\'></circle></svg>';

const cover = computed(() => thumbUrl(props.track.local_thumbnail_path, 320) || artUrl(props.track.album_cover_url) || fallbackCover);

function onCoverError(event: Event) {
  setImageFallback(event, fallbackCover);
}
</script>

<style scoped>
.media-card-actions { margin-top: 4px; }
</style>
