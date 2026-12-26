<template>
  <BaseModal :show="!!channelId" :title="t('admin.optionsFor', { channelName })" @close="$emit('close')">
    <p v-if="loading" class="section-desc">{{ t('admin.loading') }}</p>
    <p v-else-if="loadError" class="settings-error-msg">{{ t('admin.couldnTLoadThisChannelS') }}</p>
    <form v-else class="channel-options-form" data-testid="channel-options-form" @submit.prevent="save">
      <span class="form-label">{{ t('admin.download') }}</span>
      <div class="channel-options-checks">
        <label class="checkbox-container"><input v-model="form.downloadVideos" type="checkbox" data-testid="opt-videos" /><span class="checkmark"></span>{{ t('admin.videos') }}</label>
        <label class="checkbox-container"><input v-model="form.downloadShorts" type="checkbox" data-testid="opt-shorts" /><span class="checkmark"></span>{{ t('admin.shorts') }}</label>
        <label class="checkbox-container"><input v-model="form.downloadLives" type="checkbox" data-testid="opt-lives" /><span class="checkmark"></span>{{ t('admin.liveRecordings') }}</label>
      </div>
      <p class="section-desc">{{ t('admin.turningATypeOffAlsoRemoves') }}</p>

      <div class="form-group">
        <label class="form-label" for="channel-opt-date">{{ t('admin.onlyVideosPublishedAfterOptional') }}</label>
        <input id="channel-opt-date" v-model="form.dateAfter" type="date" class="form-input" data-testid="opt-date" />
      </div>

      <div class="form-group">
        <label class="form-label" for="channel-opt-quality">{{ t('admin.downloadQuality') }}</label>
        <select id="channel-opt-quality" v-model="form.downloadQuality" class="form-select" data-testid="opt-quality">
          <option value="">{{ t('admin.channelDefault', { globalQualityLabel }) }}</option>
          <option v-for="q in QUALITIES" :key="q" :value="q" :disabled="q === 'audio' && !ffmpegAvailable" :title="q === 'audio' && !ffmpegAvailable ? t('admin.audioOnlyNeedsFfmpegOnThe') : undefined">
            {{ q === 'best' ? t('admin.bestAvailable') : q === 'audio' ? t('admin.audioOnly') : `${q}p max` }}{{ q === 'audio' && !ffmpegAvailable ? t('admin.needsFfmpeg') : '' }}
          </option>
        </select>
        <p class="section-desc">{{ t('admin.appliesToFutureDownloadsOnlyExisting') }}</p>
      </div>

      <div class="form-group">
        <label class="form-label" for="channel-opt-folder">{{ t('admin.saveFolderLeaveEmptyForThe') }}</label>
        <input id="channel-opt-folder" v-model="form.customSavePath" type="text" class="form-input" data-testid="opt-folder" />
        <p class="section-desc">{{ t('admin.youkeepAddsAFolderPerChannel') }}</p>
      </div>

      <RetentionSettings :channel-id="channelId" :form="form" />

      <div class="channel-options-actions">
        <button type="button" class="btn btn-secondary" @click="$emit('close')">{{ t('admin.cancel') }}</button>
        <button type="submit" class="btn btn-primary" :disabled="saving" data-testid="opt-save">{{ saving ? t('admin.saving') : t('admin.save') }}</button>
      </div>
    </form>
  </BaseModal>
</template>

<script setup lang="ts">
import { ref, reactive, watch } from 'vue';
import BaseModal from '~/components/BaseModal.vue';
import RetentionSettings from '~/components/settings/RetentionSettings.vue';
import { useToast } from '~/composables/useToast';

const { t } = useI18n();
const props = defineProps<{ channelId: string | null; channelName: string }>();
const emit = defineEmits<{ close: []; saved: [] }>();

const toast = useToast();
const loading = ref(false);
const loadError = ref(false);
const saving = ref(false);
const form = reactive({ downloadVideos: true, downloadShorts: false, downloadLives: false, dateAfter: '', customSavePath: '', downloadQuality: '', retentionKeepLast: '', retentionMaxAgeDays: '', retentionShortsSeparate: true });

const QUALITIES = ['best', '2160', '1440', '1080', '720', '480', '360', 'audio'] as const;
const ffmpegAvailable = ref(true);
const globalQualityLabel = ref('best');

async function loadQualityDefaults() {
  try {
    const data = await $fetch<{ quality: string; ffmpegAvailable: boolean }>('/api/admin/settings/download-quality');
    globalQualityLabel.value = data?.quality || 'best';
    ffmpegAvailable.value = !!data?.ffmpegAvailable;
  } catch {
    // Keep the defaults: audio stays selectable, the server falls back safely.
  }
}

function toInputDate(value: unknown): string {
  return typeof value === 'string' && /^\d{8}$/.test(value)
    ? `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`
    : '';
}

async function load(id: string) {
  loading.value = true;
  loadError.value = false;
  try {
    const data = await $fetch<any>(`/api/channels/${encodeURIComponent(id)}`);
    const c = data?.channel ?? {};
    form.downloadVideos = Number(c.download_videos) === 1;
    form.downloadShorts = Number(c.download_shorts) === 1;
    form.downloadLives = Number(c.download_lives) === 1;
    form.dateAfter = toInputDate(c.date_after);
    form.customSavePath = c.custom_save_path || '';
    form.downloadQuality = typeof c.download_quality === 'string' ? c.download_quality : '';
    form.retentionKeepLast = c.retention_keep_last != null ? String(c.retention_keep_last) : '';
    form.retentionMaxAgeDays = c.retention_max_age_days != null ? String(c.retention_max_age_days) : '';
    form.retentionShortsSeparate = c.retention_shorts_separate == null || Number(c.retention_shorts_separate) === 1;
  } catch {
    loadError.value = true;
  } finally {
    loading.value = false;
  }
}

watch(() => props.channelId, (id) => { if (id) { load(id); loadQualityDefaults(); } }, { immediate: true });

async function save() {
  const id = props.channelId;
  if (!id) return;
  saving.value = true;
  try {
    await $fetch(`/api/admin/channels/${encodeURIComponent(id)}/options`, {
      method: 'PUT',
      body: {
        downloadVideos: form.downloadVideos,
        downloadShorts: form.downloadShorts,
        downloadLives: form.downloadLives,
        dateAfter: form.dateAfter || null,
        customSavePath: form.customSavePath.trim() || null,
        downloadQuality: form.downloadQuality || null,
        retentionKeepLast: form.retentionKeepLast === '' ? null : Number(form.retentionKeepLast),
        retentionMaxAgeDays: form.retentionMaxAgeDays === '' ? null : Number(form.retentionMaxAgeDays),
        retentionShortsSeparate: form.retentionShortsSeparate,
      },
    });
    toast.success(t('admin.channelOptionsSaved'));
    emit('saved');
    emit('close');
  } catch (err: any) {
    toast.error(err?.data?.statusMessage || t('admin.couldNotSaveTheChannelOptions'));
    // Show what the server actually kept.
    await load(id);
  } finally {
    saving.value = false;
  }
}
</script>

<style scoped>
.channel-options-form { display: flex; flex-direction: column; gap: 12px; }
.channel-options-checks { display: flex; gap: 16px; flex-wrap: wrap; }
.channel-options-actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 8px; }
</style>
