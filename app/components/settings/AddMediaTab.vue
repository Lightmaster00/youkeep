<template>
  <div class="tab-pane add-media">
    <div class="downloads-header-panel glass-panel">
      <div class="header-text">
        <h2>{{ t('admin.addMedia') }}</h2>
        <p>{{ t('admin.addMediaIntro') }}</p>
      </div>
    </div>

    <div
      class="drop-zone"
      :class="{ over }"
      data-testid="drop-zone"
      @dragenter.prevent="over = true"
      @dragover.prevent="over = true"
      @dragleave.prevent="over = false"
      @drop.prevent="onDrop"
    >
      <p class="drop-title">{{ t('admin.addMediaDrop') }}</p>
      <input ref="input" type="file" multiple class="sr-only" tabindex="-1" aria-hidden="true" :accept="accept" data-testid="file-input" @change="onPick" />
      <button type="button" class="btn btn-primary" @click="input?.click()">{{ t('admin.addMediaChoose') }}</button>
      <ViewSwitch v-model="asked" :options="kindOptions" :label="t('admin.addMediaKind')" />
    </div>
    <p v-if="refused.length" class="add-refused" role="status">{{ t('admin.addMediaRefused', { names: refused.join(', ') }) }}</p>

    <section v-if="waiting.length" class="add-section" data-testid="imports-waiting">
      <h3>{{ t('admin.addMediaWaiting', { count: waiting.length }) }}</h3>
      <p class="add-hint">{{ t('admin.addMediaWaitingHint') }}</p>
      <template v-for="item in waiting" :key="item.id">
        <ImportForm v-if="item.id === current" :item="item" />
        <div v-else class="work-row">
          <div class="work-text">
            <span class="work-name">{{ [item.meta.owner, item.meta.title].filter(Boolean).join(' - ') || item.fileName }}</span>
            <span class="work-state">{{ importReason(item, t) }}</span>
          </div>
          <div class="done-actions">
            <button v-if="item.status !== 'failed' && missingMeta(item.meta).length === 0" type="button" class="btn btn-secondary btn-sm" @click="fileNow(item)">{{ t('admin.addMediaFile') }}</button>
            <button type="button" class="btn btn-secondary btn-sm" @click="chosen = item.id">{{ t('admin.addMediaComplete') }}</button>
          </div>
        </div>
      </template>
    </section>

    <section v-if="working.length" class="add-section" data-testid="imports-working">
      <h3>{{ t('admin.addMediaWorking') }}</h3>
      <div v-for="item in working" :key="item.id" class="work-row">
        <div class="work-text">
          <span class="work-name">{{ item.meta.title || item.fileName }}</span>
          <span class="work-state">{{ stateOf(item) }}</span>
        </div>
        <progress v-if="percent(item) !== null" class="work-bar" :value="percent(item)!" max="100" :aria-label="item.fileName"></progress>
        <button v-if="item.status === 'uploading'" type="button" class="btn btn-secondary btn-sm" @click="drop(item)">{{ t('admin.cancel') }}</button>
      </div>
    </section>

    <section v-if="done.length" class="add-section" data-testid="imports-done">
      <h3>{{ t('admin.addMediaDone') }}</h3>
      <div v-for="item in done" :key="item.id" class="done-row">
        <template v-if="editing !== item.id">
          <span class="badge badge-neutral">{{ t(`admin.importKind.${item.kind}`) }}</span>
          <div class="work-text">
            <span class="work-name">{{ item.meta.title }}</span>
            <span class="work-state">{{ [item.meta.owner, item.meta.album, item.meta.date].filter(Boolean).join(' · ') }}<template v-if="!item.link"> · {{ t('admin.addMediaGone') }}</template></span>
          </div>
          <div class="done-actions">
            <NuxtLink v-if="item.link" :to="item.link" class="btn btn-secondary btn-sm">{{ t('admin.addMediaOpen') }}</NuxtLink>
            <button v-if="item.link" type="button" class="btn btn-secondary btn-sm" @click="editing = item.id">{{ t('admin.addMediaCorrect') }}</button>
            <button v-if="item.link" type="button" class="btn btn-danger-outline btn-sm" @click="takeOut(item)">{{ t('admin.addMediaTakeOut') }}</button>
            <button v-else type="button" class="btn btn-secondary btn-sm" @click="drop(item)">{{ t('admin.addMediaHide') }}</button>
          </div>
        </template>
        <ImportForm v-else :item="item" class="done-form" @close="editing = null" />
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { AUDIO_FILE_EXTENSIONS, VIDEO_FILE_EXTENSIONS, missingMeta, type ImportItem, type ImportKind } from '#shared/mediaImports';
import { useMediaUploads } from '~/composables/useMediaUploads';
import { importReason } from '~/utils/importText';
import { confirmAction } from '~/composables/useConfirm';
import { useToast } from '~/composables/useToast';
import ImportForm from '~/components/settings/ImportForm.vue';

// Settings > Add files: the administrator drops files, the robot files what it
// recognises and asks for the rest.
const { t } = useI18n();
const toast = useToast();
const { items, refused, stuck, isHere, refresh, add, remove, put, base } = useMediaUploads();

const input = ref<HTMLInputElement | null>(null);
const over = ref(false);
const asked = ref('auto');
const editing = ref<string | null>(null);
// The extensions, then the families: phones only offer their gallery for the latter.
const accept = [...VIDEO_FILE_EXTENSIONS, ...AUDIO_FILE_EXTENSIONS].map((e) => `.${e}`).join(',') + ',video/*,audio/*';

const kindOptions = computed(() => [
  { id: 'auto', label: t('admin.importKind.auto') },
  ...(['video', 'music', 'podcast'] as const).map((id) => ({ id, label: t(`admin.importKind.${id}`) })),
]);
const oldestFirst = (list: ImportItem[]) => [...list].reverse();
const waiting = computed(() => oldestFirst(items.value.filter((i) => i.status === 'needs_info' || i.status === 'failed')));
// One form is open: the one asked for, else the first that waits.
const chosen = ref<string | null>(null);
const current = computed(() => (waiting.value.find((i) => i.id === chosen.value) ?? waiting.value[0])?.id);
const working = computed(() => oldestFirst(items.value.filter((i) => ['uploading', 'analysing', 'filing'].includes(i.status))));
const done = computed(() => items.value.filter((i) => i.status === 'done'));

const fail = (err: any, name = '') => toast.error([name, err?.data?.statusMessage || t('admin.saveFailed')].filter(Boolean).join(': '));

function send(list: FileList | null | undefined) {
  const files = [...(list ?? [])];
  if (files.length) void add(files, asked.value === 'auto' ? null : asked.value as ImportKind, fail);
}
function onPick() {
  send(input.value?.files);
  if (input.value) input.value.value = '';
}
function onDrop(event: DragEvent) {
  over.value = false;
  send(event.dataTransfer?.files);
}

function percent(item: ImportItem): number | null {
  if (item.status === 'uploading') return Math.floor((item.received / item.size) * 100);
  return item.status === 'filing' ? item.progress : null;
}
function stateOf(item: ImportItem): string {
  if (item.status === 'uploading') {
    if (stuck.value.has(item.id)) return t('admin.addMediaStuck');
    return isHere(item.id) ? t('admin.addMediaSending', { percent: percent(item) }) : t('admin.addMediaCut');
  }
  if (item.status === 'analysing') return t('admin.addMediaAnalysing');
  return item.progress === null ? t('admin.addMediaFiling') : t('admin.addMediaConverting', { percent: item.progress });
}

async function fileNow(item: ImportItem) {
  try { put(await $fetch<ImportItem>(`${base}/${item.id}`, { method: 'PATCH', body: { file: true } })); } catch (err) { fail(err); }
}
async function drop(item: ImportItem) {
  try { await remove(item.id); } catch (err) { fail(err); }
}
async function takeOut(item: ImportItem) {
  if (!(await confirmAction({ title: t('admin.addMediaTakeOutTitle'), message: t('admin.addMediaTakeOutText', { title: item.meta.title }), confirmLabel: t('admin.addMediaTakeOut') }))) return;
  try { await remove(item.id, true); } catch (err) { fail(err); }
}

let timer: ReturnType<typeof setTimeout> | null = null;
let gone = false;
async function poll() {
  await refresh().catch(() => {});
  // Quick while the robot works, else only to notice another administrator.
  if (!gone) timer = setTimeout(poll, working.value.length ? 1500 : 10_000);
}
// Something starts: look at once, then often.
watch(() => working.value.length, (now, before) => {
  if (now <= before || gone) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(poll, 1000);
});
onMounted(poll);
onUnmounted(() => {
  gone = true;
  if (timer) clearTimeout(timer);
});
</script>

<style scoped>
.drop-zone {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;
  margin-top: 16px;
  padding: 36px 20px;
  border: 2px dashed var(--border-color-glow);
  border-radius: var(--border-radius-lg);
  text-align: center;
}
.drop-zone.over {
  border-color: var(--accent-primary);
  background: var(--bg-surface);
}
.drop-title { font-size: 18px; font-weight: 600; }
.add-refused { margin-top: 12px; color: var(--text-secondary); overflow-wrap: anywhere; }
.add-section { margin-top: 32px; }
.add-section h3 { font-size: 18px; font-weight: 600; margin-bottom: 4px; }
.add-hint { color: var(--text-secondary); font-size: 14px; }
.work-row,
.done-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 0;
  border-bottom: 1px solid var(--border-color);
}
.work-text { display: flex; flex-direction: column; flex: 1; min-width: 0; }
.work-name { overflow-wrap: anywhere; }
.work-state { font-size: 13px; color: var(--text-secondary); overflow-wrap: anywhere; }
.work-bar { width: 140px; flex-shrink: 0; accent-color: var(--accent-primary); }
.done-actions { display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end; }
.done-form { flex: 1; min-width: 0; margin-top: 0; }
@media (max-width: 640px) {
  .work-row, .done-row { flex-wrap: wrap; }
  .work-row .work-text, .done-row .work-text { flex-basis: 70%; }
  .work-bar { width: 100%; }
  .done-actions { width: 100%; justify-content: flex-start; }
}
</style>
