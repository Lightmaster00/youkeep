<template>
  <div class="tab-pane downloads-hub">
    <DownloadsBlockedBanner />
    <div class="downloads-header-panel glass-panel">
      <div class="header-text">
        <h2>{{ t('admin.downloads') }}</h2>
        <p>{{ t('admin.everythingThatIsQueuedDownloadingOr') }}</p>
      </div>
    </div>

    <AutoSyncCard />

    <div class="download-type-cards">
      <DownloadTypeCard v-for="kind in DOWNLOAD_KINDS" :key="kind" :kind="kind" :state="states[kind]" @changed="refreshAll" />
    </div>

    <div class="queue-box glass-panel">
      <div class="queue-filter" role="group" :aria-label="t('admin.filterTheQueue')">
        <button
          v-for="f in FILTERS"
          :key="f.key"
          type="button"
          class="queue-filter-btn"
          :class="{ active: filter === f.key }"
          :aria-pressed="filter === f.key"
          :data-testid="`filter-${f.key}`"
          @click="filter = f.key"
        >{{ at(f.label) }} <span class="queue-filter-count">{{ counts[f.key] }}</span></button>
      </div>

      <p v-if="notice" class="queue-truncated-notice" data-testid="queue-cap-notice">{{ notice }}</p>

      <DownloadQueueList :items="visible.items" :progress-for="progressFor" @action="onQueueAction" />
    </div>

    <ImportSubscriptionsPanel />

    <DownloadsAdvanced />
  </div>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue';
import DownloadTypeCard from '~/components/settings/DownloadTypeCard.vue';
import DownloadQueueList from '~/components/settings/DownloadQueueList.vue';
import DownloadsAdvanced from '~/components/settings/DownloadsAdvanced.vue';
import ImportSubscriptionsPanel from '~/components/settings/ImportSubscriptionsPanel.vue';
import DownloadsBlockedBanner from '~/components/settings/DownloadsBlockedBanner.vue';
import AutoSyncCard from '~/components/settings/AutoSyncCard.vue';
import { useAllDownloads } from '~/composables/useAllDownloads';
import { useToast } from '~/composables/useToast';
import { DOWNLOAD_KINDS, FILTERS, queueActionRequest, type QueueAction, type QueueItem } from '~/utils/allDownloads';

const { t } = useI18n();
const at = useAdminText();
const toast = useToast();
const { filter, states, counts, visible, notice, progressFor, refreshAll, startPolling, stopPolling } = useAllDownloads();

const ACTION_DONE: Record<QueueAction, string> = {
  prioritize: t('admin.movedToTheFrontOfThe'),
  cancel: t('admin.downloadCancelled'),
  retry: t('admin.queuedAgain'),
};

async function onQueueAction(item: QueueItem, action: QueueAction) {
  try {
    const request = queueActionRequest(item, action);
    await $fetch(request.url, { method: 'POST', ...(request.body ? { body: request.body } : {}) });
    toast.success(ACTION_DONE[action]);
  } catch (err: any) {
    toast.error(err?.data?.statusMessage || t('admin.thatActionFailed'));
  } finally {
    await refreshAll();
  }
}

onMounted(startPolling);
onUnmounted(stopPolling);
</script>

<style scoped>
.download-type-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(260px, 100%), 1fr)); gap: 16px; }
.queue-box { padding: 16px; }
.queue-filter { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
.queue-filter-btn { border: 1px solid rgba(255, 255, 255, 0.12); background: transparent; color: inherit; border-radius: 999px; padding: 6px 12px; font-size: 13px; cursor: pointer; }
.queue-filter-btn.active { background: rgba(255, 255, 255, 0.138); border-color: rgba(255, 255, 255, 0.33); }
.queue-filter-count { opacity: 0.7; margin-left: 4px; }
.queue-truncated-notice { margin: 0 0 10px; font-size: 12px; color: var(--text-secondary); }
</style>
