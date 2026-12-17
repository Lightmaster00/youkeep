<template>
  <details class="config-section glass-panel" data-testid="system-archive" @toggle="onToggle">
    <summary class="system-summary">
      <span class="system-chevron" aria-hidden="true"></span>
      <span class="system-summary-text">
        <span class="system-summary-title">Archive check</span>
        <span class="section-desc">Finds video files that are missing or damaged, and videos that left YouTube while you still have them.</span>
      </span>
    </summary>

    <p v-if="loadFailed" class="settings-error-msg mt-3" data-testid="archive-load-error">
      Could not load the archive checks.
      <button type="button" class="btn btn-secondary-dark" @click="load">Retry</button>
    </p>

    <div v-if="data" class="archive-body">
      <div v-if="data.running" class="archive-running" data-testid="archive-running">
        <p>
          {{ data.running.kind === 'files' ? 'Checking the files' : 'Asking YouTube' }}<template v-if="data.running.total">: {{ data.running.done }} of {{ data.running.total }}</template>...
        </p>
        <button type="button" class="btn btn-secondary-dark" :disabled="busy || data.running.cancelling" data-testid="archive-cancel" @click="cancel">{{ data.running.cancelling ? 'Stopping...' : 'Stop' }}</button>
      </div>

      <section>
        <h4 class="results-header">Files on disk</h4>
        <label class="archive-switch">
          <input type="checkbox" :checked="data.settings.files" :disabled="busy" data-testid="archive-files-on" @change="saveSetting('files', $event)" />
          <span>Check on the 1st of each month at 5:45 AM (wakes every disk)</span>
        </label>
        <p class="section-desc" data-testid="archive-files-report">{{ filesReport }}</p>
        <p v-if="data.lastFiles?.unreachable?.length" class="settings-error-msg" data-testid="archive-unreachable">
          Nothing was found in {{ data.lastFiles.unreachable.join(', ') }}: the disk or share is probably not mounted. Its videos were left as they are.
        </p>
        <div class="archive-actions">
          <button type="button" class="btn btn-secondary-dark" :disabled="busy || !!data.running" data-testid="archive-check-files" @click="start('files')">Check the files now</button>
          <button v-if="recoverable.length" type="button" class="btn btn-secondary-dark" :disabled="busy || !!data.running" data-testid="archive-redownload-all" @click="redownload(recoverable)">
            {{ redownloading ? `Queueing... ${redownloading}` : `Download ${recoverable.length} again` }}
          </button>
        </div>
        <ul v-if="data.files.length" class="archive-list">
          <li v-for="file in data.files" :key="file.id" data-testid="archive-file">
            <span class="archive-video">
              <NuxtLink :to="`/watch/${file.id}`">{{ file.title }}</NuxtLink>
              <span class="section-desc">{{ file.channel }} · {{ file.state === 'missing' ? 'File missing' : 'File damaged' }}<template v-if="file.gone"> · no longer on YouTube, cannot be downloaded again</template></span>
              <span v-if="kept[file.id]" class="section-desc archive-kept">{{ kept[file.id] }}</span>
            </span>
            <button v-if="!file.gone" type="button" class="btn btn-secondary-dark" :disabled="busy || !!data.running" data-testid="archive-redownload" @click="redownload([file.id])">Download again</button>
          </li>
        </ul>
        <p v-if="data.counts.fileProblems > data.files.length" class="section-desc">{{ data.counts.fileProblems - data.files.length }} more not shown.</p>
      </section>

      <section>
        <h4 class="results-header">Still on YouTube?</h4>
        <label class="archive-switch">
          <input type="checkbox" :checked="data.settings.youtube" :disabled="busy" data-testid="archive-youtube-on" @change="saveSetting('youtube', $event)" />
          <span>Ask YouTube about 100 videos every night at 5:15 AM</span>
        </label>
        <p class="section-desc" data-testid="archive-youtube-report">{{ youtubeReport }}</p>
        <p v-if="data.lastYoutube?.stopped" class="settings-error-msg" data-testid="archive-refused">{{ data.lastYoutube.stopped === 'refused' ? 'YouTube turned this server away during the last check. Cookies or longer pauses may help (Settings > Downloads > Advanced).' : 'Nearly every video seemed gone during the last check: YouTube was probably refusing this server, so nothing was recorded.' }}</p>
        <div class="archive-actions">
          <button type="button" class="btn btn-secondary-dark" :disabled="busy || !!data.running" data-testid="archive-check-youtube" @click="start('youtube')">Check 100 videos now</button>
        </div>
        <ul v-if="data.gone.length" class="archive-list">
          <li v-for="video in data.gone" :key="video.id" data-testid="archive-gone">
            <span class="archive-video">
              <NuxtLink :to="`/watch/${video.id}`">{{ video.title }}</NuxtLink>
              <span class="section-desc">{{ video.channel }} · {{ REASONS[video.reason] ?? REASONS.unavailable }} · noticed {{ formatDate(video.since) }}</span>
            </span>
          </li>
        </ul>
        <p v-if="data.counts.gone > data.gone.length" class="section-desc">{{ data.counts.gone - data.gone.length }} more not shown.</p>
      </section>
    </div>
  </details>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import { useToast } from '~/composables/useToast';

interface Report { at: number; checked?: number; error?: string; cancelled?: boolean; unreachable?: string[]; stopped?: 'refused' | 'suspicious' | null }
interface Archive {
  settings: { files: boolean; youtube: boolean };
  running: { kind: 'files' | 'youtube'; done: number; total: number; cancelling: boolean } | null;
  lastFiles: Report | null;
  lastYoutube: Report | null;
  counts: { videos: number; youtubeChecked: number; fileProblems: number; gone: number; toConfirm: number };
  files: { id: string; title: string; channel: string; state: 'missing' | 'damaged'; gone: number }[];
  gone: { id: string; title: string; channel: string; reason: string; since: number }[];
}

const ENDPOINT = '/api/admin/archive';
/** What the server accepts in one request. */
const CHUNK = 10;
const REASONS: Record<string, string> = {
  private: 'Made private', removed: 'Removed', account: 'Channel closed', unavailable: 'Unavailable',
};

const toast = useToast();
const data = ref<Archive | null>(null);
const loadFailed = ref(false);
const busy = ref(false);
const redownloading = ref('');
/** Why a video was not queued, by id. */
const kept = ref<Record<string, string>>({});
let opened = false;
let timer: ReturnType<typeof setTimeout> | null = null;

const recoverable = computed(() => (data.value?.files ?? []).filter((f) => !f.gone).map((f) => f.id));

function formatDate(ms: number): string {
  return new Date(ms).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
}

function reportStart(report: Report): string {
  if (report.error) return `The last check, ${formatDate(report.at)}, failed: ${report.error}`;
  return `Last check ${formatDate(report.at)}${report.cancelled ? ' (stopped before the end)' : ''}: ${report.checked ?? 0} checked.`;
}

const filesReport = computed(() => {
  const report = data.value?.lastFiles;
  if (!report) return 'Never checked yet.';
  if (report.error) return reportStart(report);
  const problems = data.value!.counts.fileProblems;
  return `${reportStart(report)} ${problems === 0 ? 'No missing or damaged file.' : `${problems} missing or damaged.`}`;
});

const youtubeReport = computed(() => {
  const report = data.value?.lastYoutube;
  if (!report) return 'Never checked yet.';
  if (report.error) return reportStart(report);
  const { videos, youtubeChecked, gone, toConfirm } = data.value!.counts;
  const waiting = toConfirm ? ` ${toConfirm} more seem gone and will be confirmed by the next check, at least 12 hours later.` : '';
  return `${reportStart(report)} ${youtubeChecked} of ${videos} videos checked so far, ${gone} gone.${waiting}`;
});

function receive(answer: Archive) {
  if (!answer?.settings) throw new Error('unexpected answer');
  data.value = answer;
  loadFailed.value = false;
  if (timer) clearTimeout(timer);
  timer = opened && answer.running ? setTimeout(load, 2000) : null;
}

async function load() {
  try {
    receive(await $fetch<Archive>(ENDPOINT));
  } catch {
    loadFailed.value = true;
  }
}

// Read when the section opens; followed only while it is open.
function onToggle(event: Event) {
  opened = (event.target as HTMLDetailsElement).open;
  if (opened) load();
  else if (timer) clearTimeout(timer);
}
onBeforeUnmount(() => {
  opened = false;
  if (timer) clearTimeout(timer);
});

async function act(request: () => Promise<Archive>, failed: string): Promise<boolean> {
  if (busy.value) return false;
  busy.value = true;
  try {
    receive(await request());
    return true;
  } catch (err: any) {
    toast.error(err?.data?.statusMessage || failed);
    return false;
  } finally {
    busy.value = false;
  }
}

function start(kind: 'files' | 'youtube') {
  return act(() => $fetch<Archive>(`${ENDPOINT}/check`, { method: 'POST', body: { kind } }), 'Could not start the check.');
}

function cancel() {
  return act(() => $fetch<Archive>(`${ENDPOINT}/check`, { method: 'DELETE' }), 'Could not stop the check.');
}

async function saveSetting(kind: 'files' | 'youtube', event: Event) {
  const input = event.target as HTMLInputElement;
  const saved = await act(() => $fetch<Archive>(`${ENDPOINT}/settings`, { method: 'POST', body: { [kind]: input.checked } }), 'Could not save the setting.');
  if (!saved) input.checked = data.value!.settings[kind];
}

async function redownload(ids: string[]) {
  if (busy.value) return;
  busy.value = true;
  kept.value = {};
  let queued = 0;
  try {
    for (let i = 0; i < ids.length; i += CHUNK) {
      redownloading.value = `${i} of ${ids.length}`;
      const answer = await $fetch<Archive & { queued: string[]; kept: { id: string; reason: string }[] }>(`${ENDPOINT}/redownload`, { method: 'POST', body: { ids: ids.slice(i, i + CHUNK) } });
      receive(answer);
      queued += answer.queued.length;
      for (const { id, reason } of answer.kept) kept.value[id] = reason;
    }
    const left = Object.values(kept.value);
    if (queued > 0) toast.success(`${queued} ${queued === 1 ? 'video is' : 'videos are'} back in the download queue.`);
    if (left.length > 0) toast.error(left.length === 1 ? left[0]! : `${left.length} videos were not queued.`);
  } catch (err: any) {
    toast.error(err?.data?.statusMessage || 'Could not queue the videos.');
  } finally {
    redownloading.value = '';
    busy.value = false;
  }
}
</script>

<style scoped>
/* The same summary line as the other sections of SettingsSystemTab.vue. */
.system-summary { cursor: pointer; display: flex; align-items: flex-start; gap: 10px; list-style: none; }
.system-summary::-webkit-details-marker { display: none; }
.system-summary-text { display: flex; flex-direction: column; gap: 4px; }
.system-summary-title { font-size: 16px; font-weight: 700; }
.system-chevron { flex: none; width: 8px; height: 8px; margin-top: 7px; border-right: 2px solid currentColor; border-bottom: 2px solid currentColor; transform: rotate(-45deg); transition: transform 0.15s; }
details[open] > .system-summary > .system-chevron { transform: rotate(45deg); }
.archive-body { display: flex; flex-direction: column; gap: 24px; margin-top: 16px; }
.archive-running { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
.archive-running p { margin: 0; }
.archive-switch { display: inline-flex; align-items: center; gap: 8px; cursor: pointer; }
.archive-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
.archive-list { display: flex; flex-direction: column; list-style: none; max-height: 420px; margin: 12px 0 0; padding: 0; overflow-y: auto; }
.archive-list li { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 10px 0; border-top: 1px solid rgba(255, 255, 255, 0.08); }
.archive-video { display: flex; flex: 1 1 220px; flex-direction: column; min-width: 0; overflow-wrap: anywhere; }
.archive-video a { color: var(--text-primary); text-decoration: none; }
.archive-video a:hover { text-decoration: underline; }
.archive-kept { color: var(--text-primary); }
</style>
