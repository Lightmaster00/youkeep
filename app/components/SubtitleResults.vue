<template>
  <ul class="subtitle-results">
    <li v-for="{ video, moments } in results" :key="video.id" class="subtitle-result" data-testid="subtitle-result">
      <NuxtLink :to="watchAt(video.id, moments[0]!.start)" class="subtitle-result-thumb" tabindex="-1" aria-hidden="true">
        <MediaFrame :kind="video.is_short ? 'short' : 'video'" :src="videoThumbSrc(video, 320)" :fallback="youtubeThumb(video.id, video.is_short ? 'short' : 'video')" alt="" />
      </NuxtLink>
      <div class="subtitle-result-heading">
        <NuxtLink :to="watchAt(video.id, moments[0]!.start)" class="subtitle-result-title">{{ video.title }}</NuxtLink>
        <span class="subtitle-result-channel">{{ video.channel_title }}</span>
      </div>
      <div class="subtitle-result-moments">
        <NuxtLink v-for="moment in moments" :key="moment.start" :to="watchAt(video.id, moment.start)" class="subtitle-moment" data-testid="subtitle-moment">
          <span class="subtitle-moment-time">{{ clock(moment.start) }}</span>
          <!-- On one line: a line break between the parts would show as a space inside a word. -->
          <span class="subtitle-moment-text">…<template v-for="(part, i) in moment.excerpt" :key="i"><mark v-if="part.match">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template>…</span>
        </NuxtLink>
      </div>
    </li>
  </ul>
</template>

<script setup lang="ts">
import { videoThumbSrc, youtubeThumb } from '~/utils/thumb';

export interface SubtitleResult {
  video: { id: string; title: string; channel_title?: string; local_thumbnail_path?: string; is_short?: number };
  moments: { start: number; excerpt: { text: string; match: boolean }[] }[];
}

defineProps<{ results: SubtitleResult[] }>();

function watchAt(id: string, start: number) {
  return { path: `/watch/${id}`, query: { t: String(Math.floor(start)) } };
}

/** "1:02:03" or "2:03", as the player shows it. */
function clock(seconds: number): string {
  const total = Math.floor(seconds);
  const two = (n: number) => String(n).padStart(2, '0');
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  return hours > 0 ? `${hours}:${two(minutes)}:${two(total % 60)}` : `${minutes}:${two(total % 60)}`;
}
</script>

<style scoped>
.subtitle-results { display: flex; flex-direction: column; gap: 16px; list-style: none; margin: 0; padding: 0; }
.subtitle-result {
  display: grid;
  grid-template: "thumb heading" auto "thumb moments" 1fr / 168px minmax(0, 1fr);
  column-gap: 14px;
  align-items: start;
}
.subtitle-result-thumb { grid-area: thumb; }
.subtitle-result-heading { display: flex; grid-area: heading; flex-direction: column; min-width: 0; }
.subtitle-result-moments { grid-area: moments; min-width: 0; }
.subtitle-result-title { color: var(--text-primary); font-weight: 500; overflow-wrap: anywhere; text-decoration: none; }
.subtitle-result-title:hover { text-decoration: underline; }
.subtitle-result-channel { color: var(--text-secondary); font-size: 13px; margin-bottom: 4px; }
.subtitle-moment { display: flex; gap: 10px; margin: 0 -8px; padding: 6px 8px; border-radius: 8px; color: var(--text-secondary); font-size: 14px; line-height: 1.4; text-decoration: none; }
.subtitle-moment:hover { background: var(--surface-hover); }
.subtitle-moment-time { flex: none; color: var(--accent-primary); font-variant-numeric: tabular-nums; }
.subtitle-moment-text { min-width: 0; overflow-wrap: break-word; }
/* On a phone the excerpts take the whole width, below the thumbnail. */
@media (max-width: 640px) {
  .subtitle-result { grid-template: "thumb heading" auto "moments moments" auto / 104px minmax(0, 1fr); row-gap: 4px; }
}
</style>
