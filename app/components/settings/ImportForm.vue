<template>
  <form class="import-form glass-panel" :data-testid="`import-${item.id}`" @submit.prevent="save">
    <div class="import-head">
      <div class="import-cover" :class="{ wide: kind === 'video' }">
        <img v-if="item.hasCover && !filed" :src="`${base}/${item.id}/cover?v=${coverVersion}`" alt="" />
        <svg v-else xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><polyline points="21 15 16 10 5 21"></polyline></svg>
      </div>
      <div class="import-file">
        <span class="import-name">{{ item.fileName }}</span>
        <span class="import-length">{{ [lengthText, sizeText].filter(Boolean).join(' · ') }}</span>
        <p v-if="item.status === 'failed'" class="import-why import-why--error">{{ importReason(item, t) }}</p>
        <p v-else-if="why" class="import-why">{{ why }}</p>
        <div v-if="!filed" class="import-cover-actions">
          <input ref="coverInput" type="file" accept="image/*" class="sr-only" tabindex="-1" aria-hidden="true" @change="sendCover" />
          <button type="button" class="btn btn-secondary btn-sm" @click="coverInput?.click()">{{ t('admin.addMediaCover') }}</button>
        </div>
      </div>
    </div>

    <ViewSwitch v-if="!filed" v-model="kind" :options="kindOptions" :label="t('admin.addMediaKind')" class="import-kind" />

    <div v-if="!filed" class="import-found">
      <template v-if="item.candidates.length">
        <p class="form-label">{{ t('admin.addMediaCandidates') }}</p>
        <button
          v-for="c in item.candidates"
          :key="c.id"
          type="button"
          class="candidate"
          :disabled="busy"
          @click="choose(c.id)"
        >
          <span class="candidate-title">{{ c.title }}</span>
          <span class="candidate-meta">{{ [c.owner, c.album, c.date, formatDuration(c.duration)].filter(Boolean).join(' · ') }}</span>
        </button>
      </template>
      <p v-else-if="searched" class="import-why">{{ t('admin.addMediaNothing') }}</p>
      <div class="import-search">
        <input v-model="words" type="search" class="form-input" :placeholder="t('admin.addMediaSearch')" :aria-label="t('admin.addMediaSearch')" maxlength="200" @keydown.enter.prevent="search" />
        <button type="button" class="btn btn-secondary" :disabled="busy || !words.trim()" @click="search">{{ t('admin.search') }}</button>
      </div>
    </div>

    <div class="import-fields">
      <label class="wide-field" :class="{ missing: !meta.title.trim() }">
        <span class="form-label">{{ t('admin.mediaTitle') }} *</span>
        <input v-model="meta.title" type="text" class="form-input" maxlength="500" required />
      </label>
      <label :class="{ missing: !meta.owner.trim() }">
        <span class="form-label">{{ t(`admin.importOwner.${kind}`) }} *</span>
        <input v-model="meta.owner" type="text" class="form-input" maxlength="200" required :list="`owners-${item.id}`" autocomplete="off" />
        <datalist :id="`owners-${item.id}`"><option v-for="name in owners" :key="name" :value="name" /></datalist>
      </label>
      <label>
        <span class="form-label">{{ t('admin.releaseDate') }}</span>
        <input v-model.trim="meta.date" type="text" class="form-input" inputmode="numeric" :placeholder="t('admin.releaseDateFormat')" pattern="\d{4}(-\d{2}(-\d{2})?)?" maxlength="10" />
      </label>
      <template v-if="kind === 'music'">
        <label><span class="form-label">{{ t('admin.album') }}</span><input v-model="meta.album" type="text" class="form-input" maxlength="300" /></label>
        <label class="short-field"><span class="form-label">{{ t('admin.trackNumber') }}</span><input v-model="meta.trackNumber" type="number" min="0" max="9999" class="form-input" /></label>
        <label><span class="form-label">{{ t('admin.genre') }}</span><input v-model="meta.genre" type="text" class="form-input" maxlength="60" /></label>
      </template>
      <template v-else-if="kind === 'podcast'">
        <label class="short-field"><span class="form-label">{{ t('admin.seasonNumber') }}</span><input v-model="meta.season" type="number" min="0" max="9999" class="form-input" /></label>
        <label class="short-field"><span class="form-label">{{ t('admin.episodeNumber') }}</span><input v-model="meta.episode" type="number" min="0" max="99999" class="form-input" /></label>
      </template>
      <label v-if="kind !== 'music'" class="wide-field">
        <span class="form-label">{{ t('admin.description') }}</span>
        <textarea v-model="meta.description" class="form-input" rows="3" maxlength="20000"></textarea>
      </label>
      <label v-if="kind === 'video'" class="wide-field check-field"><input v-model="meta.isShort" type="checkbox" /> {{ t('admin.addMediaIsShort') }}</label>
    </div>

    <div class="import-actions">
      <button v-if="filed" type="button" class="btn btn-secondary" @click="emit('close')">{{ t('admin.cancel') }}</button>
      <template v-else>
        <button type="button" class="btn btn-danger-outline" :disabled="busy" @click="discard">{{ t('admin.addMediaDiscard') }}</button>
        <button v-if="item.status === 'failed'" type="button" class="btn btn-secondary" :disabled="busy" @click="retry">{{ t('common.retry') }}</button>
      </template>
      <button type="submit" class="btn btn-primary" :disabled="busy || !complete" data-testid="import-file">{{ filed ? t('common.save') : t('admin.addMediaFile') }}</button>
    </div>
  </form>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { missingMeta, type ImportItem, type ImportKind, type ImportMeta } from '#shared/mediaImports';
import { useMediaUploads } from '~/composables/useMediaUploads';
import { formatDuration, importReason } from '~/utils/importText';
import { confirmAction } from '~/composables/useConfirm';
import { useToast } from '~/composables/useToast';

// The details of one file: what the robot is not sure of, or a filed one to correct.
const props = defineProps<{ item: ImportItem }>();
const emit = defineEmits<{ close: [] }>();
const { t, locale } = useI18n();
const toast = useToast();
const { base, put, remove } = useMediaUploads();

const filed = computed(() => props.item.status === 'done');
const meta = ref<ImportMeta>({ ...props.item.meta });
const kind = ref<ImportKind>(props.item.kind);
const words = ref([props.item.meta.owner, props.item.meta.title].filter(Boolean).join(' '));
const busy = ref(false);
const searched = ref(false);
const coverVersion = ref(0);
const coverInput = ref<HTMLInputElement | null>(null);
const complete = computed(() => missingMeta(meta.value).length === 0);

const kindOptions = computed(() => (['video', 'music', 'podcast'] as const)
  // A sound file has no picture to watch.
  .filter((id) => id !== 'video' || props.item.kind === 'video')
  .map((id) => ({ id, label: t(`admin.importKind.${id}`) })));

const owners = ref<string[]>([]);
watch(kind, async (value) => {
  owners.value = (await $fetch<{ names: string[] }>(`${base}/owners`, { query: { kind: value } }).catch(() => ({ names: [] }))).names;
}, { immediate: true });

const why = computed(() => (filed.value ? '' : importReason(props.item, t)));
const lengthText = computed(() => formatDuration(props.item.duration));
const sizeText = computed(() => new Intl.NumberFormat(locale.value, { style: 'unit', unit: 'megabyte', maximumFractionDigits: props.item.size < 1e7 ? 1 : 0 }).format(props.item.size / 1e6));

async function ask(request: () => Promise<ImportItem>): Promise<ImportItem | null> {
  busy.value = true;
  try {
    const item = await request();
    put(item);
    return item;
  } catch (err: any) {
    toast.error(err?.data?.statusMessage || t('admin.saveFailed'));
    return null;
  } finally {
    busy.value = false;
  }
}

const number = (value: unknown) => (value === '' || value === null || value === undefined ? null : Number(value));
async function save() {
  const item = await ask(() => $fetch<ImportItem>(`${base}/${props.item.id}`, {
    method: 'PATCH',
    body: {
      ...meta.value, trackNumber: number(meta.value.trackNumber), season: number(meta.value.season), episode: number(meta.value.episode),
      kind: kind.value, file: !filed.value,
    },
  }));
  if (item && filed.value) emit('close');
}
async function choose(candidate: string) {
  const item = await ask(() => $fetch<ImportItem>(`${base}/${props.item.id}/choose`, { method: 'POST', body: { candidate } }));
  if (item) meta.value = { ...item.meta };
}
async function search() {
  // The search follows the kind chosen here.
  if (kind.value !== props.item.kind && !(await ask(() => $fetch<ImportItem>(`${base}/${props.item.id}`, { method: 'PATCH', body: { kind: kind.value } })))) return;
  if (await ask(() => $fetch<ImportItem>(`${base}/${props.item.id}/search`, { method: 'POST', body: { text: words.value.trim() } }))) searched.value = true;
}
const retry = () => ask(() => $fetch<ImportItem>(`${base}/${props.item.id}/retry`, { method: 'POST' }));

async function sendCover() {
  const file = coverInput.value?.files?.[0];
  if (!file) return;
  const item = await ask(() => $fetch<ImportItem>(`${base}/${props.item.id}/cover`, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: file }));
  if (item) coverVersion.value++;
  if (coverInput.value) coverInput.value.value = '';
}

async function discard() {
  if (!(await confirmAction({ title: t('admin.addMediaDiscardTitle'), message: t('admin.addMediaDiscardText', { name: props.item.fileName }), confirmLabel: t('admin.addMediaDiscard') }))) return;
  busy.value = true;
  try { await remove(props.item.id); } catch (err: any) { toast.error(err?.data?.statusMessage || t('admin.saveFailed')); } finally { busy.value = false; }
}
</script>

<style scoped>
.import-form {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 18px;
  margin-top: 14px;
  padding: 20px;
  border-radius: var(--border-radius-md);
}
.import-head { display: flex; gap: 16px; align-items: flex-start; }
.import-cover {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  width: 96px;
  aspect-ratio: 1;
  overflow: hidden;
  border-radius: var(--border-radius-sm);
  background: var(--bg-elevated-2);
  color: var(--text-muted);
}
.import-cover.wide { width: 150px; aspect-ratio: 16 / 9; }
.import-cover img { width: 100%; height: 100%; object-fit: cover; }
.import-file { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.import-name { font-weight: 600; overflow-wrap: anywhere; }
.import-length { font-size: 13px; color: var(--text-secondary); }
.import-why { font-size: 14px; color: var(--accent-primary); }
.import-why--error { color: #ff8080; overflow-wrap: anywhere; }
.import-cover-actions { margin-top: 6px; }
.import-kind { align-self: flex-start; }
.import-found { display: flex; flex-direction: column; gap: 8px; }
.candidate {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 10px 14px;
  border: 1px solid var(--border-color);
  border-radius: var(--border-radius-sm);
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.candidate:hover { border-color: var(--border-color-glow); background: var(--bg-surface-hover); }
.candidate:focus-visible { outline: 2px solid var(--accent-primary); outline-offset: 2px; }
.candidate-meta { font-size: 13px; color: var(--text-secondary); }
.import-search { display: flex; gap: 8px; }
.import-search .form-input { flex: 1; min-width: 0; }
.import-fields {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 14px;
}
.import-fields label { grid-column: span 3; display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.import-fields .wide-field { grid-column: 1 / -1; }
.import-fields .check-field { flex-direction: row; align-items: center; gap: 10px; }
.import-fields .missing .form-input { border-color: var(--accent-primary); }
.import-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 10px; }
@media (max-width: 640px) {
  .import-form { padding: 16px; }
  .import-fields label { grid-column: 1 / -1; }
  .import-fields .short-field { grid-column: span 3; }
  .import-cover.wide { width: 110px; }
}
</style>
