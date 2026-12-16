<template>
  <div class="retention-settings" data-testid="retention-settings">
    <span class="form-label">Keep on disk</span>
    <p class="section-desc">Limit what this channel keeps: the N last videos, or the videos less than X days old. Live recordings keep their own N. Both can be set; a video goes as soon as it exceeds either. Videos beyond these limits are not downloaded either. Videos in a personal playlist, added by hand, no longer on YouTube, or being watched are never removed.</p>
    <div class="retention-fields">
      <div class="form-group">
        <label class="form-label" for="retention-keep-last">Keep the last N videos</label>
        <input id="retention-keep-last" v-model="form.retentionKeepLast" type="number" min="1" max="10000" step="1" class="form-input" data-testid="retention-keep-last" placeholder="Off" />
      </div>
      <div class="form-group">
        <label class="form-label" for="retention-max-age">Keep videos less than X days old</label>
        <input id="retention-max-age" v-model="form.retentionMaxAgeDays" type="number" min="1" max="3650" step="1" class="form-input" data-testid="retention-max-age" placeholder="Off" />
      </div>
      <label class="checkbox-container">
        <input v-model="form.retentionShortsSeparate" type="checkbox" data-testid="retention-shorts-separate" /><span class="checkmark"></span>Count shorts separately
      </label>
    </div>

    <div v-if="channelId" class="retention-preview">
      <button type="button" class="btn btn-secondary-dark" :disabled="previewing" data-testid="retention-preview-btn" @click="runPreview">
        {{ previewing ? 'Checking...' : 'Preview what would be removed' }}
      </button>
      <p v-if="previewError" class="settings-error-msg" data-testid="retention-preview-error">{{ previewError }}</p>
      <ul v-else-if="previewItems" class="retention-preview-list" data-testid="retention-preview-list">
        <li v-if="previewItems.length === 0">Nothing would be removed with these settings.</li>
        <li v-for="item in previewItems" :key="item.id" data-testid="retention-preview-item">
          {{ item.title }} <span class="section-desc">({{ item.reason === 'max_age' ? 'older than the limit' : 'beyond the last N' }})</span>
        </li>
      </ul>
      <p v-if="previewItems" class="section-desc">Nothing has been removed yet — saving applies the limits, and the next sync (or the daily pass) does the cleaning.</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue';

interface RetentionFormState {
  retentionKeepLast: string;
  retentionMaxAgeDays: string;
  retentionShortsSeparate: boolean;
}

const props = defineProps<{ channelId: string | null; form: RetentionFormState }>();

interface PreviewItem { id: string; title: string; reason: 'keep_last' | 'max_age'; }
const previewing = ref(false);
const previewItems = ref<PreviewItem[] | null>(null);
const previewError = ref('');

async function runPreview() {
  if (!props.channelId || previewing.value) return;
  previewing.value = true;
  previewError.value = '';
  previewItems.value = null;
  try {
    const data = await $fetch<{ items: PreviewItem[] }>(`/api/admin/channels/${encodeURIComponent(props.channelId)}/retention-preview`, {
      // What the form says now, saved or not.
      query: { keepLast: String(props.form.retentionKeepLast ?? ''), maxAgeDays: String(props.form.retentionMaxAgeDays ?? ''), shortsSeparate: props.form.retentionShortsSeparate ? '1' : '0' },
    });
    previewItems.value = data?.items ?? [];
  } catch (err: any) {
    previewError.value = err?.data?.statusMessage || 'Could not run the preview.';
  } finally {
    previewing.value = false;
  }
}
</script>

<style scoped>
.retention-settings { display: flex; flex-direction: column; gap: 8px; }
.retention-fields { display: flex; flex-direction: column; gap: 10px; }
.retention-preview { display: flex; flex-direction: column; gap: 8px; margin-top: 4px; }
.retention-preview-list { margin: 0; padding-left: 18px; max-height: 160px; overflow-y: auto; font-size: 13px; }
</style>
