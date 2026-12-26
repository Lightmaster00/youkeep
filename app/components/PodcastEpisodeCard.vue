<template>
  <div
    class="media-card"
    :class="{ 'now-playing': active, 'is-unplayable': !episode.local_file_path }"
    @click="emit('play', episode)"
  >
    <img :src="cover" @error="onCoverError" class="media-card-cover" alt="" width="320" height="320" loading="lazy" decoding="async" />
    <div class="media-card-body">
      <h3 class="media-card-title" :title="episode.title">
        <!-- The card is clickable with the mouse; keyboards and screen readers get this button
             (the card holds other links and buttons, so it cannot be one itself). -->
        <button type="button" class="media-card-play" :data-testid="`play-${episode.id}`" @click.stop="emit('play', episode)">
          <span class="sr-only">{{ t('music.play') }} </span><span class="media-card-title-text">{{ episode.title }}</span>
        </button>
      </h3>
      <NuxtLink
        v-if="episode.show_id"
        :to="{ path: '/podcasts', query: { showId: episode.show_id } }"
        class="media-card-sub"
        @click.stop
      >{{ episode.show_title }}</NuxtLink>
      <p v-if="published" class="media-card-meta">{{ published }}</p>
      <PodcastEpisodeProgress :episode-id="episode.id" :duration="episode.duration" />
      <PodcastEpisodeMenu v-if="showActions" :episode-id="episode.id" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { setImageFallback } from '~/utils/imageFallback';
import { thumbUrl, artUrl } from '~/utils/thumb';
import { computed } from 'vue';
import { formatUploadDate } from '~/utils/formatCount';

// Card for one episode (Home "New podcast episodes" row, /podcasts/recent,
// Continue listening). Same markup and look as the show cards of the Podcasts
// library. The logged-in user's progress shows under the date; `showActions`
// adds the "Mark as played / unplayed" menu.
const { t, locale } = useI18n();
const props = defineProps<{ episode: any; active?: boolean; showActions?: boolean }>();
const emit = defineEmits<{ play: [episode: any] }>();

const fallbackCover = 'data:image/svg+xml;utf8,<svg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\' fill=\'none\' stroke=\'%23666\' stroke-width=\'1.5\'><path d=\'M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z\'></path><path d=\'M19 10v2a7 7 0 0 1-14 0v-2\'></path><line x1=\'12\' y1=\'19\' x2=\'12\' y2=\'23\'></line><line x1=\'8\' y1=\'23\' x2=\'16\' y2=\'23\'></line></svg>';

const cover = computed(() => thumbUrl(props.episode.local_thumbnail_path, 320) || artUrl(props.episode.show_cover_url) || fallbackCover);

// pub_date is the raw RSS string: show it as a date when it parses, as is otherwise.
const published = computed(() => {
  const raw = props.episode.pub_date;
  if (!raw) return '';
  return formatUploadDate(String(raw), locale.value);
});

function onCoverError(event: Event) {
  setImageFallback(event, fallbackCover);
}
</script>
