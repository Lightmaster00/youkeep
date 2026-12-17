<template>
  <details class="glass-panel downloads-advanced" data-testid="downloads-advanced">
    <summary class="downloads-advanced-summary">
      <span class="downloads-advanced-title">Advanced</span>
      <span class="section-desc">Automatic sync schedules, YouTube access (cookies, proxy, speed), sponsor segments in videos, music video clips, and lyrics.</span>
    </summary>

    <div class="downloads-advanced-body">
      <section>
        <h3>Scheduled sync</h3>
        <p class="section-desc">Check everything you follow for new content at set times.</p>
        <div class="advanced-schedules">
          <ScheduleForm title="Videos" endpoint="/api/admin/downloader/schedule" :presets="VIDEO_SCHEDULE_PRESETS" daily-label="Every day at 3:00 AM" weekly-label="Every Sunday at 3:00 AM" id-prefix="video" />
          <ScheduleForm title="Music" endpoint="/api/admin/music/schedule" :presets="MUSIC_SCHEDULE_PRESETS" daily-label="Every day at 3:30 AM" weekly-label="Every Sunday at 3:30 AM" id-prefix="music" />
          <ScheduleForm title="Podcasts" endpoint="/api/admin/podcasts/schedule" :presets="PODCAST_SCHEDULE_PRESETS" daily-label="Every day at 4:00 AM" weekly-label="Every Sunday at 4:00 AM" id-prefix="podcast" />
        </div>
      </section>

      <section>
        <h3>Default download quality</h3>
        <p class="section-desc">Used by channels that did not pick their own quality. It applies to future downloads only.</p>
        <div class="form-group" style="max-width: 260px;">
          <select v-model="defaultQuality" class="form-select" data-testid="default-quality" :disabled="!qualityLoaded || savingQuality" @change="saveDefaultQuality">
            <option v-for="q in QUALITIES" :key="q" :value="q" :disabled="q === 'audio' && !ffmpegAvailable" :title="q === 'audio' && !ffmpegAvailable ? 'Audio-only needs ffmpeg on the server.' : undefined">
              {{ q === 'best' ? 'Best available' : q === 'audio' ? 'Audio only' : `${q}p max` }}{{ q === 'audio' && !ffmpegAvailable ? ' (needs ffmpeg)' : '' }}
            </option>
          </select>
        </div>
      </section>

      <YoutubeAccessSection />

      <section>
        <h3>Sponsor segments (videos)</h3>
        <p class="section-desc">Uses the community SponsorBlock database and applies to new downloads only. Each kind of segment can be kept, marked as a chapter, or cut from the file.</p>
        <p v-if="sbLoadFailed" class="section-desc" data-testid="sponsorblock-load-error">
          Could not load the current settings. Reload to try again.
          <button type="button" class="btn btn-secondary-dark" data-testid="sponsorblock-retry" @click="loadSponsorBlock">Retry</button>
        </p>
        <p v-else-if="!sbLoaded" class="section-desc" data-testid="sponsorblock-loading">Loading…</p>
        <form class="policy-forms-grid mt-3" data-testid="sponsorblock-form" @submit.prevent="saveSponsorBlock">
          <div v-for="cat in SPONSORBLOCK_CATEGORIES" :key="cat.key" class="form-group">
            <label class="form-label" :for="`sb-${cat.key}`">{{ cat.label }}</label>
            <select :id="`sb-${cat.key}`" v-model="sponsorBlock[cat.key]" class="form-select">
              <option value="ignore">Keep</option>
              <option value="mark">Mark as chapter</option>
              <option value="remove">Cut from file</option>
            </select>
          </div>
          <div class="form-actions mt-3">
            <button type="submit" class="btn btn-secondary-dark" :disabled="savingSponsorBlock || !sbLoaded">{{ savingSponsorBlock ? 'Saving...' : 'Save sponsor settings' }}</button>
          </div>
        </form>
      </section>

      <section>
        <h3>Clickbait titles and thumbnails (DeArrow)</h3>
        <p class="section-desc">Shows the titles and thumbnails the DeArrow community submitted, for everyone on this server. Nothing stored changes: turn it off and the originals are back. Titles are asked from sponsor.ajay.app with a partial hash, never the video's id; thumbnails are frames of your own files.</p>
        <label class="advanced-switch">
          <input type="checkbox" :checked="dearrow.titles" :disabled="!dearrowLoaded || savingDearrow" data-testid="dearrow-titles" @change="onDearrowChange('titles', $event)" />
          <span>Replace titles</span>
        </label>
        <label class="advanced-switch">
          <input type="checkbox" :checked="dearrow.thumbnails" :disabled="!dearrowLoaded || savingDearrow" data-testid="dearrow-thumbnails" @change="onDearrowChange('thumbnails', $event)" />
          <span>Replace thumbnails</span>
        </label>
        <p class="section-desc">Uses DeArrow data, licensed under CC BY-NC-SA 4.0, from <a href="https://dearrow.ajay.app/" target="_blank" rel="noopener noreferrer">dearrow.ajay.app</a>.</p>
      </section>

      <section>
        <h3>Music video clips</h3>
        <p class="section-desc">Also download the official video for each new track, next to the audio. Tracks you already have are not changed; use the clip download action on a track to get its video.</p>
        <label class="advanced-switch">
          <input type="checkbox" :checked="clipsEnabled" :disabled="togglingClips" data-testid="music-clips-toggle" @change="onClipsChange" />
          <span>{{ clipsEnabled ? 'On' : 'Off' }}</span>
        </label>
      </section>

      <section>
        <h3>Song lyrics</h3>
        <p class="section-desc">Adds lyrics to the music player, following the song when their times are known. They come from lrclib.net, a free community database: the title, artist, album and length of a song are sent there when someone opens its lyrics, once per song.</p>
        <label class="advanced-switch">
          <input type="checkbox" :checked="lyricsEnabled" :disabled="togglingLyrics" data-testid="lyrics-toggle" @change="onLyricsChange" />
          <span>{{ lyricsEnabled ? 'On' : 'Off' }}</span>
        </label>
      </section>
    </div>
  </details>
</template>

<script setup lang="ts">
import { ref, onMounted } from 'vue';
import ScheduleForm from '~/components/settings/ScheduleForm.vue';
import YoutubeAccessSection from '~/components/settings/YoutubeAccessSection.vue';
import { useToast } from '~/composables/useToast';
import { VIDEO_SCHEDULE_PRESETS, MUSIC_SCHEDULE_PRESETS, PODCAST_SCHEDULE_PRESETS } from '~/utils/schedulePresets';

const toast = useToast();

const SPONSORBLOCK_CATEGORIES = [
  { key: 'sponsor', label: 'Sponsor' },
  { key: 'intro', label: 'Intro' },
  { key: 'outro', label: 'Outro' },
  { key: 'selfpromo', label: 'Self-promotion' },
  { key: 'interaction', label: 'Like/subscribe reminders' },
  { key: 'filler', label: 'Filler and tangents' },
];

const sponsorBlock = ref<Record<string, string>>({
  sponsor: 'ignore', intro: 'ignore', outro: 'ignore', selfpromo: 'ignore', interaction: 'ignore', filler: 'ignore',
});
const savingSponsorBlock = ref(false);
const sbLoaded = ref(false);
const sbLoadFailed = ref(false);

async function loadSponsorBlock() {
  try {
    const data = await $fetch<{ settings?: Record<string, string> }>('/api/admin/downloader/sponsorblock');
    if (data?.settings) sponsorBlock.value = { ...sponsorBlock.value, ...data.settings };
    sbLoaded.value = true;
    sbLoadFailed.value = false;
  } catch (err) {
    console.error('Failed to fetch SponsorBlock settings:', err);
    sbLoaded.value = false;
    sbLoadFailed.value = true;
  }
}

async function saveSponsorBlock() {
  if (savingSponsorBlock.value || !sbLoaded.value) return;
  savingSponsorBlock.value = true;
  try {
    await $fetch('/api/admin/downloader/sponsorblock', { method: 'POST', body: sponsorBlock.value });
    toast.success('Sponsor settings saved.');
  } catch (err: any) {
    toast.error(err?.data?.statusMessage || 'Could not save the sponsor settings.');
    await loadSponsorBlock();
  } finally {
    savingSponsorBlock.value = false;
  }
}

const QUALITIES = ['best', '2160', '1440', '1080', '720', '480', '360', 'audio'] as const;
const defaultQuality = ref('best');
const qualityLoaded = ref(false);
const savingQuality = ref(false);
const ffmpegAvailable = ref(true);

async function loadDefaultQuality() {
  try {
    const data = await $fetch<{ quality: string; ffmpegAvailable: boolean }>('/api/admin/settings/download-quality');
    defaultQuality.value = data?.quality || 'best';
    ffmpegAvailable.value = !!data?.ffmpegAvailable;
    qualityLoaded.value = true;
  } catch {
    // Keep the default shown.
  }
}

async function saveDefaultQuality() {
  if (savingQuality.value) return;
  savingQuality.value = true;
  try {
    await $fetch('/api/admin/settings/download-quality', { method: 'POST', body: { quality: defaultQuality.value } });
    toast.success('Default download quality saved.');
  } catch (err: any) {
    toast.error(err?.data?.statusMessage || 'Could not save the default quality.');
    await loadDefaultQuality();
  } finally {
    savingQuality.value = false;
  }
}

const dearrow = ref({ titles: false, thumbnails: false });
const dearrowLoaded = ref(false);
const savingDearrow = ref(false);

async function loadDearrow() {
  try {
    const data = await $fetch<{ titles: boolean; thumbnails: boolean }>('/api/admin/settings/dearrow');
    dearrow.value = { titles: !!data?.titles, thumbnails: !!data?.thumbnails };
    dearrowLoaded.value = true;
  } catch {
    // The boxes stay disabled: their real state is unknown.
  }
}

async function onDearrowChange(name: 'titles' | 'thumbnails', event: Event) {
  const input = event.target as HTMLInputElement;
  savingDearrow.value = true;
  try {
    dearrow.value = await $fetch<{ titles: boolean; thumbnails: boolean }>('/api/admin/settings/dearrow', { method: 'POST', body: { [name]: input.checked } });
    toast.success('DeArrow setting saved. New titles appear as videos are shown.');
  } catch (err: any) {
    toast.error(err?.data?.statusMessage || 'Could not save the DeArrow setting.');
  } finally {
    // One-way binding: make the box match the saved value.
    input.checked = dearrow.value[name];
    savingDearrow.value = false;
  }
}

const clipsEnabled = ref(false);
const togglingClips = ref(false);

async function loadClips() {
  try {
    const data = await $fetch<{ enabled: boolean }>('/api/settings/music-clips');
    clipsEnabled.value = !!data?.enabled;
  } catch {
    // keep the default
  }
}

async function onClipsChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const desired = input.checked;
  togglingClips.value = true;
  try {
    await $fetch('/api/admin/settings/music-clips', { method: 'POST', body: { enabled: desired } });
    clipsEnabled.value = desired;
    toast.success(desired ? 'Music video clips will be downloaded.' : 'Music video clips will no longer be downloaded.');
  } catch (err: any) {
    toast.error(err?.data?.statusMessage || 'Could not change the clips setting.');
  } finally {
    // One-way binding: make the box match the saved value.
    input.checked = clipsEnabled.value;
    togglingClips.value = false;
  }
}

const { enabled: lyricsEnabled, ensureLoaded: loadLyrics } = useLyrics();
const togglingLyrics = ref(false);

async function onLyricsChange(event: Event) {
  const input = event.target as HTMLInputElement;
  togglingLyrics.value = true;
  try {
    lyricsEnabled.value = (await $fetch<{ enabled: boolean }>('/api/admin/settings/lyrics', { method: 'POST', body: { enabled: input.checked } })).enabled;
    toast.success(lyricsEnabled.value ? 'The music player now offers lyrics.' : 'Lyrics are off.');
  } catch (err: any) {
    toast.error(err?.data?.statusMessage || 'Could not change the lyrics setting.');
  } finally {
    input.checked = lyricsEnabled.value;
    togglingLyrics.value = false;
  }
}

onMounted(() => {
  loadLyrics();
  loadDearrow();
  loadSponsorBlock();
  loadClips();
  loadDefaultQuality();
});
</script>

<style scoped>
.downloads-advanced { padding: 20px; }
.downloads-advanced-summary { cursor: pointer; display: flex; flex-direction: column; gap: 4px; list-style: none; position: relative; padding-right: 28px; }
.downloads-advanced-summary::-webkit-details-marker { display: none; }
.downloads-advanced-summary::after { content: ''; position: absolute; right: 6px; top: 8px; width: 8px; height: 8px; border-right: 2px solid currentColor; border-bottom: 2px solid currentColor; transform: rotate(45deg); transition: transform 0.15s; }
.downloads-advanced[open] > .downloads-advanced-summary::after { transform: rotate(-135deg); top: 12px; }
.downloads-advanced-title { font-size: 18px; font-weight: 700; }
.downloads-advanced-body { display: flex; flex-direction: column; gap: 24px; margin-top: 16px; }
.downloads-advanced-body h3 { margin: 0 0 4px; font-size: 15px; font-weight: 700; }
.advanced-schedules { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(260px, 100%), 1fr)); gap: 16px; margin-top: 12px; }
.advanced-switch { display: inline-flex; align-items: center; gap: 8px; cursor: pointer; margin-top: 8px; }
</style>
