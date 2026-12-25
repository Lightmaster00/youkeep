<template>
  <div>
    <!-- Backdrop Overlay for Drawer -->
    <div
      v-if="isAdmin"
      class="drawer-backdrop"
      :class="{ active: showDrawer }"
      aria-hidden="true"
      @click="close"
    ></div>

    <!-- Admin Settings Drawer -->
    <div
      v-if="isAdmin && channel"
      ref="drawerEl"
      class="settings-drawer"
      :class="{ open: showDrawer }"
      role="dialog"
      aria-modal="true"
      aria-labelledby="channel-drawer-title"
      tabindex="-1"
      :inert="!showDrawer"
      :aria-hidden="showDrawer ? undefined : 'true'"
      data-testid="channel-settings-drawer"
      @keydown="onDrawerKeydown"
    >
      <div class="drawer-header">
        <h3 id="channel-drawer-title" class="drawer-title">{{ t('admin.trackingOptions') }}</h3>
        <button type="button" class="drawer-close-btn" :aria-label="t('admin.close')" @click="close">&times;</button>
      </div>

      <div class="drawer-body">
        <!-- Visibility -->
        <div class="form-group-item">
          <label class="form-label" for="drawerChannelVisibility" style="margin-bottom: 8px; font-weight: 600;">{{ t('admin.channelVisibility') }}</label>
          <select id="drawerChannelVisibility" :value="channel.visibility || 'public'" @change="handleUpdateChannelVisibility" class="form-input">
            <option value="public">{{ t('admin.publicEveryone') }}</option>
            <option value="private">{{ t('admin.privateLoggedInUsers') }}</option>
            <option value="ultra_private">{{ t('admin.ultraPrivateAdminsOnly') }}</option>
          </select>
        </div>

        <hr style="border: 0; border-top: 1px solid rgba(255, 255, 255, 0.08); margin: 8px 0;" />

        <!-- Categories -->
        <ChannelCategoryEditor
          :channel-id="channel.id"
          :categories="channel.categories ?? []"
          :override="channel.categories_override ?? null"
          @saved="onCategoriesSaved"
        />

        <hr style="border: 0; border-top: 1px solid rgba(255, 255, 255, 0.08); margin: 8px 0;" />

        <!-- Archiving Preferences -->
        <div style="display: flex; flex-direction: column; gap: 16px;">
          <h4 style="font-size: 14px; font-weight: 600; color: white; margin: 0;">{{ t('admin.archivingPreferences') }}</h4>
          <form data-testid="channel-prefs-form" @submit.prevent="handleSavePreferences" style="display: flex; flex-direction: column; gap: 16px;">
            <div style="display: flex; gap: 24px;">
              <!-- Toggle switch Videos -->
              <label class="toggle-switch">
                <input type="checkbox" v-model="formPref.downloadVideos" class="toggle-input" />
                <div class="toggle-slider"></div>
                <span>{{ t('admin.regularVideos') }}</span>
              </label>

              <!-- Toggle switch Shorts -->
              <label class="toggle-switch">
                <input type="checkbox" v-model="formPref.downloadShorts" class="toggle-input" />
                <div class="toggle-slider"></div>
                <span>{{ t('admin.shorts') }}</span>
              </label>

              <!-- Toggle switch Live recordings -->
              <label class="toggle-switch">
                <input type="checkbox" v-model="formPref.downloadLives" class="toggle-input" data-testid="drawer-lives" />
                <div class="toggle-slider"></div>
                <span>{{ t('admin.liveRecordings') }}</span>
              </label>
            </div>

            <!-- Custom save path -->
            <div class="pref-path-picker">
              <label class="form-label" for="drawerCustomSavePath" style="font-size: 12px; color: var(--text-secondary); margin-bottom: 6px;">{{ t('admin.customSaveFolderLeaveEmptyFor') }}</label>
              <input
                type="text"
                id="drawerCustomSavePath"
                v-model="formPref.customSavePath"
                placeholder="/path/to/folder"
                class="form-input"
              />
            </div>

            <RetentionSettings :channel-id="channelId" :form="formPref" />

            <button type="submit" class="btn btn-primary" style="width: 100%; justify-content: center; margin-top: 8px;" :disabled="savingPref">
              <span v-if="savingPref" class="spinner-sm mr-2"></span>
              <span>{{ t('admin.savePreferences') }}</span>
            </button>
          </form>
          <p v-if="prefMessage" class="pref-msg success-msg" style="text-align: center; color: #4ade80; font-size: 13px;">{{ prefMessage }}</p>
        </div>

        <hr style="border: 0; border-top: 1px solid rgba(255, 255, 255, 0.08); margin: 8px 0;" />

        <!-- Delete -->
        <div style="margin-top: 8px; border-top: 1px solid rgba(255, 255, 255, 0.06); padding-top: 16px;">
          <button
            @click="handleDeleteChannel"
            class="btn critical-delete-btn btn-sm"
            style="width: 100%; justify-content: center;"
          >
            <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="mr-1"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
            {{ t('admin.deleteFromArchive') }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { confirmAction } from '~/composables/useConfirm';
import { reactive, ref, watch, nextTick } from 'vue';
import { useAuth } from '~/composables/useAuth';
import { useToast } from '~/composables/useToast';
import { useChannelDetail } from '~/composables/useChannelDetail';
import { useChannelsList } from '~/composables/useChannelsList';
import ChannelCategoryEditor from '~/components/channels/ChannelCategoryEditor.vue';
import RetentionSettings from '~/components/settings/RetentionSettings.vue';

const { t } = useI18n();
const props = defineProps<{ showDrawer: boolean }>();
const emit = defineEmits<{ 'update:showDrawer': [value: boolean] }>();

// A modal dialog while open: Escape closes, Tab stays inside, the focus goes
// in on open and back to the opener on close. Closed, it is inert.
const drawerEl = ref<HTMLElement | null>(null);
let openerEl: HTMLElement | null = null;
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function close() {
  emit('update:showDrawer', false);
}

function onDrawerKeydown(e: KeyboardEvent) {
  if (!props.showDrawer) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    close();
    return;
  }
  if (e.key !== 'Tab' || !drawerEl.value) return;
  const items = Array.from(drawerEl.value.querySelectorAll<HTMLElement>(FOCUSABLE));
  if (items.length === 0) return;
  const first = items[0]!;
  const last = items[items.length - 1]!;
  if (e.shiftKey && (document.activeElement === first || document.activeElement === drawerEl.value)) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

watch(() => props.showDrawer, async (open) => {
  if (!import.meta.client) return;
  if (open) {
    openerEl = document.activeElement as HTMLElement | null;
    await nextTick();
    drawerEl.value?.querySelector<HTMLElement>('.drawer-close-btn')?.focus();
  } else if (openerEl && document.contains(openerEl)) {
    openerEl.focus();
    openerEl = null;
  }
});

const { isAdmin } = useAuth();
const toast = useToast();
const router = useRouter();

const { channelId, channel, refreshSingleChannel } = await useChannelDetail();
const { refreshChannels } = await useChannelsList();

const formPref = reactive({
  downloadVideos: true,
  downloadShorts: false,
  downloadLives: false,
  customSavePath: '',
  retentionKeepLast: '',
  retentionMaxAgeDays: '',
  retentionShortsSeparate: true
});
const savingPref = ref(false);
const prefMessage = ref('');

// Populate preferences state when channel details load
let lastLoadedChannelId = '';

watch(channel, (newVal) => {
  if (newVal && newVal.id !== lastLoadedChannelId) {
    // Only populate formPref if the channel ID has changed, preventing polling resets
    lastLoadedChannelId = newVal.id;
    formPref.downloadVideos = newVal.download_videos === 1;
    formPref.downloadShorts = newVal.download_shorts === 1;
    formPref.downloadLives = newVal.download_lives === 1;
    formPref.customSavePath = newVal.custom_save_path || '';
    formPref.retentionKeepLast = newVal.retention_keep_last != null ? String(newVal.retention_keep_last) : '';
    formPref.retentionMaxAgeDays = newVal.retention_max_age_days != null ? String(newVal.retention_max_age_days) : '';
    formPref.retentionShortsSeparate = newVal.retention_shorts_separate == null || Number(newVal.retention_shorts_separate) === 1;

    // date_after is deprecated
  }
}, { immediate: true });

function onCategoriesSaved() {
  refreshSingleChannel();
  // The directory's chip counts and filters use them too.
  clearNuxtData(['channel-categories', 'channel-directory']);
}

const handleUpdateChannelVisibility = async (event: Event) => {
  const select = event.target as HTMLSelectElement;
  const visibility = select.value;
  try {
    await $fetch(`/api/admin/channels/${channelId.value}/visibility`, {
      method: 'PUT',
      body: { visibility }
    });
    toast.success(t('admin.channelVisibilityUpdated'));
    refreshSingleChannel();
  } catch (err: any) {
    toast.error(err.data?.statusMessage || t('admin.updateFailed'));
  }
};

const handleSavePreferences = async () => {
  savingPref.value = true;
  prefMessage.value = '';
  try {
    await $fetch(`/api/admin/channels/${channelId.value}/options`, {
      method: 'PUT',
      body: {
        downloadVideos: formPref.downloadVideos,
        downloadShorts: formPref.downloadShorts,
        downloadLives: formPref.downloadLives,
        // The PUT is partial: the date filter (set from Settings > Library) is
        // not part of this form and is left untouched.
        customSavePath: formPref.customSavePath || null,
        retentionKeepLast: formPref.retentionKeepLast === '' ? null : Number(formPref.retentionKeepLast),
        retentionMaxAgeDays: formPref.retentionMaxAgeDays === '' ? null : Number(formPref.retentionMaxAgeDays),
        retentionShortsSeparate: formPref.retentionShortsSeparate
      }
    });
    toast.success(t('admin.downloadOptionsSaved'));
    lastLoadedChannelId = ''; // Allow the watch handler to re-sync state on successful save refresh
    refreshSingleChannel();
  } catch (err: any) {
    toast.error(err.data?.statusMessage || t('admin.saveFailed'));
  } finally {
    savingPref.value = false;
  }
};

const handleDeleteChannel = async () => {
  if (!(await confirmAction({
    title: t('admin.deleteChannel'),
    message: t('admin.permanentlyDeleteTheChannelFromThe', { title: channel.value.title }),
    confirmLabel: t('admin.deleteChannel2'),
  }))) {
    return;
  }

  try {
    await $fetch(`/api/admin/channels/${channelId.value}`, { method: 'DELETE' });
    toast.success(t('admin.channelDeleted'));
    router.push({ path: '/channels' });
    refreshChannels();
  } catch (err: any) {
    toast.error(err.data?.statusMessage || t('admin.failedToDeleteTheChannel'));
  }
};
</script>
