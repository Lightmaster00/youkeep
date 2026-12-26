<template>
  <form class="policy-form-block schedule-form" :data-testid="`schedule-${idPrefix}`" @submit.prevent="save">
    <h4 class="results-header">{{ title }}</h4>
    <p v-if="loadFailed" class="section-desc" data-testid="load-error">
      {{ t('admin.couldNotLoadTheCurrentSettings') }}
      <button type="button" class="btn btn-secondary-dark" data-testid="load-retry" @click="load">{{ t('admin.retry') }}</button>
    </p>
    <p v-else-if="!loaded" class="section-desc" data-testid="loading">{{ t('admin.loading2') }}</p>
    <label class="checkbox-container">
      <input v-model="form.enabled" type="checkbox" :data-testid="`schedule-${idPrefix}-enabled`" />
      <span class="checkmark"></span>
      {{ t('admin.syncAutomaticallyOnASchedule') }}
    </label>

    <div v-if="form.enabled" class="schedule-settings-row mt-2">
      <div class="form-group flex-1">
        <label class="form-label" :for="`${idPrefix}-preset`">{{ t('admin.howOften') }}</label>
        <select :id="`${idPrefix}-preset`" v-model="form.preset" class="form-select" @change="applyPreset">
          <option value="hourly">{{ t('admin.everyHour') }}</option>
          <option value="six_hours">{{ t('admin.every6HoursDefault') }}</option>
          <option value="twelve_hours">{{ t('admin.every12Hours') }}</option>
          <option value="daily">{{ dailyLabel }}</option>
          <option value="weekly">{{ weeklyLabel }}</option>
          <option value="custom">{{ t('admin.customCronExpression') }}</option>
        </select>
      </div>
      <div v-if="form.preset === 'custom'" class="form-group flex-1">
        <label class="form-label" :for="`${idPrefix}-cron`">{{ t('admin.cronExpression') }}</label>
        <input :id="`${idPrefix}-cron`" v-model="form.schedule" type="text" class="form-input" placeholder="*/30 * * * *" />
      </div>
    </div>

    <div class="form-actions mt-3">
      <button type="submit" class="btn btn-secondary-dark" :disabled="saving || !loaded">{{ saving ? t('admin.saving') : t('admin.saveSchedule') }}</button>
    </div>
  </form>
</template>

<script setup lang="ts">
import { reactive, ref, onMounted } from 'vue';
import { useToast } from '~/composables/useToast';
import { presetForSchedule, type ScheduleKey, type SchedulePresets } from '~/utils/schedulePresets';

const { t } = useI18n();
const props = defineProps<{
  title: string;
  endpoint: string;
  presets: SchedulePresets;
  dailyLabel: string;
  weeklyLabel: string;
  idPrefix: string;
}>();

const toast = useToast();
const saving = ref(false);
const loaded = ref(false);
const loadFailed = ref(false);
const form = reactive<{ enabled: boolean; preset: ScheduleKey | 'custom'; schedule: string }>({
  enabled: false,
  preset: 'six_hours',
  schedule: props.presets.six_hours,
});

function applyPreset() {
  if (form.preset !== 'custom') form.schedule = props.presets[form.preset];
}

async function load() {
  try {
    const data = await $fetch<{ enabled?: boolean; schedule?: string }>(props.endpoint);
    form.enabled = !!data?.enabled;
    form.schedule = data?.schedule || props.presets.six_hours;
    form.preset = presetForSchedule(props.presets, form.schedule);
    loaded.value = true;
    loadFailed.value = false;
  } catch (err) {
    console.error(`Failed to load ${props.endpoint}:`, err);
    loaded.value = false;
    loadFailed.value = true;
  }
}

async function save() {
  if (saving.value || !loaded.value) return;
  // Validated here: the browser's `required` would silently block the submit.
  if (form.enabled && form.preset === 'custom' && !form.schedule.trim()) {
    toast.error(t('admin.enterACronExpression'));
    return;
  }
  saving.value = true;
  try {
    await $fetch(props.endpoint, { method: 'POST', body: { enabled: form.enabled, schedule: form.schedule.trim() } });
    toast.success(`${props.title}: schedule saved.`);
  } catch (err: any) {
    toast.error(err?.data?.statusMessage || t('admin.couldNotSaveTheSchedule'));
    await load();
  } finally {
    saving.value = false;
  }
}

onMounted(load);
</script>
