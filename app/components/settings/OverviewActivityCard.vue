<template>
  <div class="activity-card glass-panel" data-testid="overview-activity">
    <div class="activity-head">
      <h3>{{ t('admin.activity') }}</h3>
      <NuxtLink to="/settings?tab=downloads" class="btn btn-secondary-dark btn-sm" data-testid="activity-open-downloads">{{ t('admin.openDownloads') }}</NuxtLink>
    </div>
    <p v-if="!counts" class="section-desc">{{ t('admin.loading') }}</p>
    <template v-else>
      <p class="activity-summary" data-testid="activity-summary">{{ summary }}</p>
      <p v-if="pausedTotal > 0" class="activity-paused" data-testid="activity-paused">{{ t('admin.waitingOnPausedSourcesResumeA', { pausedTotal }) }}</p>
      <ul class="activity-list">
        <li v-for="row in rows" :key="row.key" :data-testid="`activity-${row.key}`">
          <span class="activity-label">{{ row.label }}</span>
          <span>
            {{ t('admin.downloadingQueued2', { downloading: row.downloading, pending: row.pending }) }}
            <span v-if="row.pausedPending" class="activity-paused" :data-testid="`activity-${row.key}-paused`">{{ t('admin.waitingOnPausedSources', { pausedPending: row.pausedPending }) }}</span>
          </span>
        </li>
      </ul>
    </template>
    <div class="activity-sync">
      <h4 class="activity-sync-title">{{ t('admin.automaticSync') }}</h4>
      <AutoSyncCard compact />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted } from 'vue';
import { useActiveCounts } from '~/composables/useActiveCounts';
import AutoSyncCard from '~/components/settings/AutoSyncCard.vue';

const { t } = useI18n();
const { counts, downloadingTotal, queuedTotal, pausedTotal, fetchActiveCounts } = useActiveCounts();

const rows = computed(() => {
  const c = counts.value;
  if (!c) return [];
  return [
    { key: 'video', label: t('admin.videos'), ...c.video },
    { key: 'music', label: t('admin.music'), ...c.music },
    { key: 'podcasts', label: t('admin.podcasts'), ...c.podcasts },
  ];
});

const summary = computed(() =>
  downloadingTotal.value === 0 && queuedTotal.value === 0
    ? t('admin.nothingIsDownloading')
    : `${downloadingTotal.value} downloading now, ${queuedTotal.value} queued`,
);

onMounted(fetchActiveCounts);
</script>

<style scoped>
.activity-card { padding: 20px; display: flex; flex-direction: column; gap: 10px; }
.activity-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.activity-head h3 { margin: 0; font-size: 18px; font-weight: 700; }
.activity-summary { margin: 0; font-size: 15px; font-weight: 600; }
.activity-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: var(--text-secondary); }
.activity-list li { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.activity-paused { margin: 0; color: var(--text-muted); font-size: 12px; font-weight: 400; }
.activity-label { font-weight: 600; color: var(--text-primary, inherit); }
.activity-sync { border-top: 1px solid rgba(255, 255, 255, 0.08); padding-top: 10px; display: flex; flex-direction: column; gap: 6px; }
.activity-sync-title { margin: 0; font-size: 14px; font-weight: 700; }
</style>
