<template>
  <details class="glass-panel import-subscriptions" data-testid="import-subscriptions">
    <summary class="import-summary">
      <span class="import-title">{{ t('admin.importSubscriptions') }}</span>
      <span class="section-desc">{{ t('admin.googleTakeoutYoutubeChannelsOrAn') }}</span>
    </summary>

    <div class="import-body">
      <!-- Step 1: the file -->
      <div v-if="!batchId" class="import-step">
        <div class="import-file-row">
          <label class="form-label" for="import-source">{{ t('admin.fileType') }}</label>
          <select id="import-source" v-model="source" class="form-select" data-testid="import-source">
            <option value="auto">{{ t('admin.autoDetect') }}</option>
            <option value="takeout">{{ t('admin.googleTakeoutSubscriptionsCsvYoutube') }}</option>
            <option value="opml">{{ t('admin.opmlExportPodcasts') }}</option>
          </select>
          <input id="import-file" type="file" accept=".csv,.opml,.xml,text/csv,application/xml,text/xml" data-testid="import-file" @change="onFilePicked" />
        </div>
        <p v-if="fileName" class="section-desc" data-testid="import-file-name">{{ fileName }}</p>
        <button type="button" class="btn btn-secondary-dark" :disabled="!fileText || analysing" data-testid="import-analyse" @click="analyse">
          {{ analysing ? t('admin.readingTheFile') : t('admin.analyse') }}
        </button>
        <p v-if="previewError" class="settings-error-msg" data-testid="import-preview-error">{{ previewError }}</p>
      </div>

      <!-- Step 2: what to follow -->
      <div v-if="items !== null && !batchId" class="import-step">
        <p class="section-desc">{{ t('admin.ofEntriesSelectedAlreadyFollowedOnes', { selectableCount, items: items.length }) }}</p>
        <ul class="import-list" data-testid="import-preview-list">
          <li v-for="(item, i) in items" :key="i" data-testid="import-preview-item">
            <label>
              <input v-if="!item.alreadyFollowed && !item.invalid" type="checkbox" v-model="selected[i]" />
              <strong>{{ item.name }}</strong>
              <span class="section-desc"> — {{ item.kind === 'channel' ? t('admin.youtubeChannel') : t('admin.podcastFeed') }}<template v-if="item.alreadyFollowed"> {{ t('admin.alreadyFollowed') }}</template></span>
            </label>
          </li>
        </ul>
        <p v-for="(problem, i) in problems" :key="`p${i}`" class="section-desc import-problem" data-testid="import-problem">
          {{ t('admin.lineSkipped', { line: problem.line, reason: problem.reason }) }}
        </p>

        <div class="import-options">
          <span class="form-label">{{ t('admin.commonOptions') }}</span>
          <div class="import-option-row">
            <label class="checkbox-container"><input v-model="options.downloadVideos" type="checkbox" data-testid="import-opt-videos" /><span class="checkmark"></span>{{ t('admin.videos') }}</label>
            <label class="checkbox-container"><input v-model="options.downloadShorts" type="checkbox" data-testid="import-opt-shorts" /><span class="checkmark"></span>{{ t('admin.shortsChannels') }}</label>
            <label class="checkbox-container"><input v-model="options.downloadLives" type="checkbox" data-testid="import-opt-lives" /><span class="checkmark"></span>{{ t('admin.liveRecordingsChannels') }}</label>
          </div>
          <div class="import-option-row">
            <label class="form-label" for="import-date">{{ t('admin.onlyAfter') }}</label>
            <input id="import-date" v-model="options.dateAfter" type="date" class="form-input" />
            <label class="form-label" for="import-visibility">{{ t('admin.visibility') }}</label>
            <select id="import-visibility" v-model="options.visibility" class="form-select">
              <option value="public">{{ t('admin.public') }}</option>
              <option value="private">{{ t('admin.privateLoggedInUsers2') }}</option>
              <option value="ultra_private">{{ t('admin.ultraPrivateAdminsOnly2') }}</option>
            </select>
          </div>
          <div class="import-option-row">
            <label class="form-label" for="import-sync">{{ t('admin.afterImport') }}</label>
            <select id="import-sync" v-model="options.syncStatus" class="form-select" data-testid="import-sync">
              <option value="paused">{{ t('admin.pauseListingsStartWhenYouResume') }}</option>
              <option value="downloading">{{ t('admin.syncNow') }}</option>
            </select>
            <label class="form-label" for="import-quality">{{ t('admin.qualityChannels') }}</label>
            <select id="import-quality" v-model="options.quality" class="form-select">
              <option value="">{{ t('admin.serverDefault') }}</option>
              <option v-for="q in qualities" :key="q" :value="q" :disabled="q === 'audio' && !ffmpegAvailable">{{ q === 'best' ? t('admin.bestAvailable') : q === 'audio' ? t('admin.audioOnly') : `${q}p max` }}</option>
            </select>
          </div>
        </div>

        <div class="import-actions">
          <button type="button" class="btn btn-secondary" @click="reset">{{ t('admin.cancel') }}</button>
          <button type="button" class="btn btn-primary" :disabled="selectableCount === 0 || committing" data-testid="import-commit" @click="commit">
            {{ committing ? t('admin.starting') : t('admin.importEntries', { count: selectableCount }, selectableCount) }}
          </button>
        </div>
      </div>

      <!-- Step 3: the tracking screen -->
      <div v-if="batchId" class="import-step">
        <p data-testid="import-progress">
          <strong>{{ t('admin.imported', { doneCount, items: batch?.items.length }) }}</strong><template v-if="failedCount">{{ t('admin.failed3', { failedCount }) }}</template>
          <span v-if="runningCount"> {{ t('admin.inProgress', { runningCount }) }}</span>
        </p>
        <ul v-if="failedItems.length" class="import-list import-failures" data-testid="import-failures">
          <li v-for="item in failedItems" :key="item.key" data-testid="import-failure">
            <strong>{{ item.name }}</strong>: {{ item.error }}
          </li>
        </ul>
        <div class="import-actions">
          <button v-if="failedCount" type="button" class="btn btn-secondary-dark" :disabled="retrying" data-testid="import-retry" @click="retryFailed">
            {{ retrying ? t('admin.retrying') : t('admin.retryFailures', { count: failedCount }, failedCount) }}
          </button>
          <button v-if="!runningCount && !failedCount" type="button" class="btn btn-secondary" data-testid="import-done-close" @click="reset">{{ t('admin.done') }}</button>
        </div>
      </div>
    </div>
  </details>
</template>

<script setup lang="ts">
import { computed, onUnmounted, reactive, ref } from 'vue';
import { useToast } from '~/composables/useToast';

const { t } = useI18n();
interface PreviewItem { kind: 'channel' | 'feed'; name: string; url: string; channelId?: string; alreadyFollowed: boolean; invalid?: boolean }
interface Problem { line: number; reason: string }
interface BatchItem { key: string; kind: string; name: string; url: string; status: 'queued' | 'done' | 'failed'; error?: string }
interface Batch { id: string; items: BatchItem[] }

const toast = useToast();

const source = ref('auto');
const fileText = ref('');
const fileName = ref('');
const analysing = ref(false);
const previewError = ref('');
const items = ref<PreviewItem[] | null>(null);
const problems = ref<Problem[]>([]);
const selected = ref<boolean[]>([]);

const options = reactive({ downloadVideos: true, downloadShorts: false, downloadLives: false, dateAfter: '', visibility: 'public', syncStatus: 'paused', quality: '' });
const qualities = ref<string[]>(['best', '2160', '1440', '1080', '720', '480', '360', 'audio']);
const ffmpegAvailable = ref(true);

const committing = ref(false);
const batchId = ref('');
const batch = ref<Batch | null>(null);
let pollTimer: ReturnType<typeof setInterval> | null = null;

const selectableCount = computed(() => (items.value ?? []).filter((item, i) => !item.alreadyFollowed && selected.value[i]).length);
const doneCount = computed(() => (batch.value?.items ?? []).filter((i) => i.status === 'done').length);
const failedItems = computed(() => (batch.value?.items ?? []).filter((i) => i.status === 'failed'));
const failedCount = computed(() => failedItems.value.length);
const runningCount = computed(() => (batch.value?.items ?? []).filter((i) => i.status === 'queued').length);

async function loadQualityDefaults() {
  try {
    const data = await $fetch<{ qualities: string[]; ffmpegAvailable: boolean }>('/api/admin/settings/download-quality');
    if (data?.qualities) qualities.value = data.qualities;
    ffmpegAvailable.value = !!data?.ffmpegAvailable;
  } catch { /* keep the defaults */ }
}

function onFilePicked(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  fileName.value = file.name;
  previewError.value = '';
  items.value = null;
  const reader = new FileReader();
  reader.onload = () => { fileText.value = String(reader.result ?? ''); };
  reader.onerror = () => { previewError.value = t('admin.theFileCouldNotBeRead'); };
  reader.readAsText(file);
}

async function analyse() {
  if (!fileText.value || analysing.value) return;
  analysing.value = true;
  previewError.value = '';
  try {
    const data = await $fetch<{ items: PreviewItem[]; problems: Problem[] }>('/api/admin/import/preview', {
      method: 'POST',
      body: { source: source.value === 'auto' ? undefined : source.value, content: fileText.value },
    });
    items.value = data.items ?? [];
    problems.value = data.problems ?? [];
    selected.value = items.value.map((item) => !item.alreadyFollowed);
    loadQualityDefaults();
  } catch (err: any) {
    previewError.value = err?.data?.statusMessage || t('admin.theFileCouldNotBeRead');
  } finally {
    analysing.value = false;
  }
}

async function commit() {
  if (!items.value || committing.value) return;
  const chosen = items.value.filter((item, i) => !item.alreadyFollowed && selected.value[i]);
  if (chosen.length === 0) return;
  committing.value = true;
  try {
    const data = await $fetch<{ batchId: string | null }>('/api/admin/import/commit', {
      method: 'POST',
      body: { items: chosen, options },
    });
    if (!data.batchId) {
      toast.success(t('admin.everythingSelectedIsAlreadyFollowed'));
      reset();
      return;
    }
    batchId.value = data.batchId;
    await refreshBatch();
    pollTimer = setInterval(refreshBatch, 2000);
  } catch (err: any) {
    previewError.value = err?.data?.statusMessage || t('admin.theImportCouldNotStart');
  } finally {
    committing.value = false;
  }
}

async function refreshBatch() {
  if (!batchId.value) return;
  try {
    batch.value = await $fetch<Batch>(`/api/admin/import/status/${encodeURIComponent(batchId.value)}`);
    if (runningCount.value === 0 && pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  } catch {
    // The batch may be gone after a restart: stop polling, keep what we have.
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  }
}

async function retryFailed() {
  if (!batchId.value || retrying.value) return;
  retrying.value = true;
  try {
    await $fetch('/api/admin/import/retry', { method: 'POST', body: { batchId: batchId.value } });
    toast.success(t('admin.theFailuresAreQueuedAgain'));
    await refreshBatch();
    if (!pollTimer) pollTimer = setInterval(refreshBatch, 2000);
  } catch (err: any) {
    toast.error(err?.data?.statusMessage || t('admin.couldNotRetryTheFailures'));
  } finally {
    retrying.value = false;
  }
}

const retrying = ref(false);

function reset() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  batchId.value = '';
  batch.value = null;
  items.value = null;
  problems.value = [];
  selected.value = [];
  fileText.value = '';
  fileName.value = '';
  previewError.value = '';
}

onUnmounted(() => { if (pollTimer) clearInterval(pollTimer); });
</script>

<style scoped>
.import-subscriptions { padding: 20px; }
.import-summary { cursor: pointer; display: flex; flex-direction: column; gap: 4px; list-style: none; position: relative; padding-right: 28px; }
.import-summary::-webkit-details-marker { display: none; }
.import-title { font-size: 18px; font-weight: 700; }
.import-body { margin-top: 16px; display: flex; flex-direction: column; gap: 16px; }
.import-step { display: flex; flex-direction: column; gap: 12px; }
.import-file-row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.import-list { margin: 0; padding-left: 4px; list-style: none; max-height: 260px; overflow-y: auto; display: flex; flex-direction: column; gap: 6px; font-size: 13px; }
.import-problem { color: #f87171; margin: 0; }
.import-options { display: flex; flex-direction: column; gap: 10px; border-top: 1px solid rgba(255, 255, 255, 0.08); padding-top: 12px; }
.import-option-row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.import-actions { display: flex; justify-content: flex-end; gap: 10px; }
.import-failures li { color: #f87171; }
</style>