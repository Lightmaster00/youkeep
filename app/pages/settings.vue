<template>
  <div class="settings-container">
    <h1 class="page-title text-gradient">{{ t('settingsPage.title') }}</h1>

    <div v-if="adminClosed" class="glass-panel settings-closed" role="status" data-testid="settings-closed">
      <strong>{{ t('settingsPage.closedTitle') }}</strong>
      <p>{{ t('settingsPage.closedText') }}</p>
    </div>
    <div v-else class="settings-layout">
      <!-- Tabs Sidebar -->
      <div
        v-if="isAdmin"
        ref="tabsEl"
        class="settings-tabs glass-panel"
        :class="{ 'fade-start': tabsFadeStart, 'fade-end': tabsFadeEnd }"
        role="tablist"
        :aria-label="t('settingsPage.sections')"
        data-testid="settings-tabs"
        @scroll.passive="updateTabsFade"
      >
        <template v-if="showTabs">
          <button type="button" role="tab" class="tab-btn" :class="{ active: activeTab === 'overview' }" :aria-selected="activeTab === 'overview' ? 'true' : 'false'" data-testid="settings-tab-overview" @click="selectTab('overview')">
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="20" x2="18" y2="10"></line><line x1="12" y1="20" x2="12" y2="4"></line><line x1="6" y1="20" x2="6" y2="14"></line></svg>
            <span>{{ t('settingsPage.overview') }}</span>
          </button>

          <button type="button" role="tab" class="tab-btn" :class="{ active: activeTab === 'library' }" :aria-selected="activeTab === 'library' ? 'true' : 'false'" data-testid="settings-tab-library" @click="selectTab('library')">
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"></path><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"></path></svg>
            <span>{{ t('settingsPage.library') }}</span>
          </button>

          <button type="button" role="tab" class="tab-btn" :class="{ active: activeTab === 'add' }" :aria-selected="activeTab === 'add' ? 'true' : 'false'" data-testid="settings-tab-add" @click="selectTab('add')">
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="17 8 12 3 7 8"></polyline><line x1="12" y1="3" x2="12" y2="15"></line></svg>
            <span>{{ t('settingsPage.addMedia') }}</span>
          </button>

          <button type="button" role="tab" class="tab-btn" :class="{ active: activeTab === 'downloads' }" :aria-selected="activeTab === 'downloads' ? 'true' : 'false'" data-testid="settings-tab-downloads" @click="selectTab('downloads')">
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>
            <span>{{ t('settingsPage.downloads') }}</span>
            <span v-if="downloadingTotal > 0" class="tab-badge" data-testid="downloads-tab-badge">{{ downloadingTotal }}</span>
          </button>

          <button type="button" role="tab" class="tab-btn" :class="{ active: activeTab === 'users' }" :aria-selected="activeTab === 'users' ? 'true' : 'false'" data-testid="settings-tab-users" @click="selectTab('users')">
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M23 21v-2a4 4 0 0 0-3-3.87"></path><path d="M16 3.13a4 4 0 0 1 0 7.75"></path></svg>
            <span>{{ t('settingsPage.users') }}</span>
          </button>

          <button type="button" role="tab" class="tab-btn" :class="{ active: activeTab === 'system' }" :aria-selected="activeTab === 'system' ? 'true' : 'false'" data-testid="settings-tab-system" @click="selectTab('system')">
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12h-4l-3 9L9 3l-3 9H2"></path></svg>
            <span>{{ t('settingsPage.system') }}</span>
          </button>
        </template>
      </div>

      <!-- Tab Content Area -->
      <div class="settings-content">
        <SettingsStatsTab v-if="activeTab === 'overview' && isAdmin" />
        <LibraryTab v-if="activeTab === 'library' && isAdmin" :section="librarySection" />
        <AddMediaTab v-if="activeTab === 'add' && isAdmin" />
        <DownloadsTab v-if="activeTab === 'downloads' && isAdmin" />
        <SettingsSystemTab v-if="activeTab === 'system' && isAdmin" />
        <SettingsUsersTab v-if="activeTab === 'users' && isAdmin" />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch, nextTick } from 'vue';
import { useAuth } from '~/composables/useAuth';
import { useActiveCounts, startActiveCountsPolling } from '~/composables/useActiveCounts';
import { normalizeSettingsTab, type SettingsTab, type LibrarySection } from '~/utils/settingsTabs';
import LibraryTab from '~/components/settings/LibraryTab.vue';
import AddMediaTab from '~/components/settings/AddMediaTab.vue';
import DownloadsTab from '~/components/settings/DownloadsTab.vue';

const { t } = useI18n();
useHead({ title: () => t('settingsPage.title') });

const { user: currentUser, isAdmin } = useAuth();
const { adminClosed } = useModules();
const route = useRoute();
const router = useRouter();

if (!isAdmin.value) {
  navigateTo('/account');
}

const showTabs = computed(() => isAdmin.value && !currentUser.value?.mustChangePassword);

const initial = normalizeSettingsTab(route.query);
const activeTab = ref<SettingsTab>(initial.tab);
const librarySection = ref<LibrarySection | null>(initial.section);

// Legacy links (?tab=stats|music|podcasts) and unknown values are normalised
// on load and on every query change.
watch(() => [route.query.tab, route.query.section], () => {
  const next = normalizeSettingsTab(route.query);
  activeTab.value = next.tab;
  librarySection.value = next.section;
});

// On narrow screens the tabs scroll sideways: fades show there is more on
// either side, and the active tab is scrolled into view.
const tabsEl = ref<HTMLElement | null>(null);
const tabsFadeStart = ref(false);
const tabsFadeEnd = ref(false);

function updateTabsFade() {
  const el = tabsEl.value;
  if (!el) return;
  const max = el.scrollWidth - el.clientWidth;
  tabsFadeStart.value = max > 1 && el.scrollLeft > 1;
  tabsFadeEnd.value = max > 1 && el.scrollLeft < max - 1;
}

async function revealActiveTab() {
  await nextTick();
  const el = tabsEl.value;
  const active = el?.querySelector<HTMLElement>('.tab-btn.active');
  if (el && active && el.scrollWidth > el.clientWidth) {
    const left = active.offsetLeft - el.offsetLeft;
    const target = left - (el.clientWidth - active.offsetWidth) / 2;
    el.scrollTo?.({ left: Math.max(0, target), behavior: 'smooth' });
  }
  updateTabsFade();
}

watch(activeTab, revealActiveTab);
onMounted(() => {
  revealActiveTab();
  window.addEventListener('resize', updateTabsFade, { passive: true });
});
onUnmounted(() => window.removeEventListener('resize', updateTabsFade));

function selectTab(tab: SettingsTab) {
  activeTab.value = tab;
  librarySection.value = null;
  router.replace({ query: { ...route.query, tab, section: undefined } });
}

// Badge on the Downloads tab and the Overview Activity card. The queue itself
// is polled only by the Downloads tab (one loop, see useAllDownloads).
// One shared loop with the layout's badge (startActiveCountsPolling), not a
// second interval of its own.
const { downloadingTotal } = useActiveCounts();
let releaseActiveCounts: (() => void) | null = null;

onMounted(() => {
  if (isAdmin.value) releaseActiveCounts = startActiveCountsPolling();
});

onUnmounted(() => {
  releaseActiveCounts?.();
  releaseActiveCounts = null;
});
</script>

<!-- The settings tabs share these styles. Their order matters: later files override earlier ones. -->
<style src="~/assets/css/settings/01-layout.css"></style>
<style src="~/assets/css/settings/02-overview.css"></style>
<style src="~/assets/css/settings/03-downloads.css"></style>
<style src="~/assets/css/settings/04-forms-diagnostics.css"></style>
<style src="~/assets/css/settings/05-users.css"></style>
<style src="~/assets/css/settings/06-modals-search.css"></style>
<style src="~/assets/css/settings/07-dashboard.css"></style>
<style src="~/assets/css/settings/08-controls.css"></style>
<style src="~/assets/css/settings/09-queue.css"></style>
<style src="~/assets/css/settings/10-system.css"></style>
<style src="~/assets/css/settings/11-users-cards.css"></style>
