<template>
  <div class="tab-pane system-tab">
    <section class="config-section glass-panel" data-testid="system-modules">
      <div class="section-title-row">
      <div class="icon-orb bg-pink">
        <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7"></rect><rect x="14" y="3" width="7" height="7"></rect><rect x="14" y="14" width="7" height="7"></rect><rect x="3" y="14" width="7" height="7"></rect></svg>
      </div>
        <div>
          <h3>Modules</h3>
          <p class="section-desc">Turn each space on or off for everyone except admins. A space that is off disappears from the menus and stops downloading and syncing in the background; its files and data are kept. Admins can still open it.</p>
        </div>
      </div>
    <div class="mt-3" style="display: flex; flex-direction: column; gap: 12px;">
      <label
        v-for="m in moduleOptions"
        :key="m.id"
        style="display: flex; align-items: center; justify-content: space-between; gap: 12px; cursor: pointer;"
      >
        <span>
          <strong>{{ m.label }}</strong>
          <span class="section-desc" style="display: block; margin: 2px 0 0;">{{ m.description }}</span>
          <span v-if="isLastEnabledModule(m.id)" class="section-desc" style="display: block; margin: 2px 0 0;">At least one space must stay on.</span>
        </span>
        <span style="display: flex; align-items: center; gap: 8px; white-space: nowrap;">
          <input
            type="checkbox"
            :checked="modules[m.id]"
            :disabled="savingModuleId !== null || isLastEnabledModule(m.id)"
            @change="onModuleChange(m.id, $event)"
          />
          <span>{{ modules[m.id] ? 'On' : 'Off' }}</span>
        </span>
      </label>
    </div>
    </section>

    <section class="config-section glass-panel" data-testid="system-default-display">
      <div class="section-title-row">
      <div class="icon-orb bg-pink">
        <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect><line x1="3" y1="9" x2="21" y2="9"></line><line x1="9" y1="21" x2="9" y2="9"></line></svg>
      </div>
        <div>
          <h3>Default display</h3>
          <p class="section-desc">Starting display settings for the whole server, for guests and users. Each user can change them from their account.</p>
        </div>
      </div>
    <div class="mt-3">
      <DisplayPrefsForm mode="admin" />
    </div>
    </section>

    <section class="config-section glass-panel" data-testid="system-search">
      <div class="section-title-row">
      <div class="icon-orb bg-pink">
        <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
      </div>
        <div>
          <h3>Search providers</h3>
          <p class="section-desc">Optional API keys that give better results when you search for podcasts and YouTube channels to follow, and how the search bar at the top of the page works.</p>
        </div>
      </div>
    <div v-for="platform in searchPlatforms" :key="platform.id" class="mt-3 pt-3 border-t">
      <h4 class="results-header">{{ platformLabels[platform.id] }}</h4>
      <form @submit.prevent="handleSaveSearchPlatform(platform.id)" class="ingest-form mt-2" :data-testid="`platform-${platform.id}`">
        <div class="search-input-wrapper">
          <input
            type="password"
            v-model="platformDrafts[platform.id]!.apiKey"
            :placeholder="secretPlaceholder('API key', platform.apiKeyConfigured, platform.apiKeyHint)"
            :aria-label="`${platformLabels[platform.id]} API key`"
            autocomplete="off"
            class="form-input settings-search-input"
            data-testid="platform-api-key"
            :disabled="savingPlatformId === platform.id"
          />
        </div>
        <button
          v-if="platform.apiKeyConfigured"
          type="button"
          class="btn btn-secondary"
          data-testid="platform-clear-key"
          :disabled="savingPlatformId === platform.id"
          @click="clearPlatformSecret(platform.id, 'clearApiKey')"
        >Clear key</button>
        <div class="search-input-wrapper" v-if="platform.id === 'podcastindex'">
          <input
            type="password"
            v-model="platformDrafts[platform.id]!.apiSecret"
            :placeholder="secretPlaceholder('API secret', platform.apiSecretConfigured, platform.apiSecretHint)"
            :aria-label="`${platformLabels[platform.id]} API secret`"
            autocomplete="off"
            class="form-input settings-search-input"
            data-testid="platform-api-secret"
            :disabled="savingPlatformId === platform.id"
          />
        </div>
        <button
          v-if="platform.id === 'podcastindex' && platform.apiSecretConfigured"
          type="button"
          class="btn btn-secondary"
          data-testid="platform-clear-secret"
          :disabled="savingPlatformId === platform.id"
          @click="clearPlatformSecret(platform.id, 'clearApiSecret')"
        >Clear secret</button>
        <button type="submit" class="btn btn-secondary-dark" :disabled="savingPlatformId === platform.id">
          {{ savingPlatformId === platform.id ? 'Saving...' : 'Save' }}
        </button>
      </form>
    </div>
      <div class="mt-3 pt-3 border-t">
        <h4 class="results-header">Header search bar</h4>
        <p class="section-desc">Search inside the current space only, or search videos, music and podcasts together on one results page.</p>
        <div class="mt-2">
          <select v-model="contentSearchMode" class="form-select" :disabled="savingContentSearchMode" @change="handleSaveContentSearchMode">
            <option value="per_space">Current space only</option>
            <option value="global">All spaces together</option>
          </select>
        </div>
      </div>
    </section>

    <BackupsPanel />

    <ArchiveCheckPanel v-if="modules.video" />

    <details class="config-section glass-panel" data-testid="system-tools" @toggle="onToolsToggle">
      <summary class="system-summary">
        <span class="system-chevron" aria-hidden="true"></span>
        <span class="system-summary-text">
          <span class="system-summary-title">Tools &amp; logs</span>
          <span class="section-desc">Check and update the download engine (yt-dlp and FFmpeg), tidy the video files on disk, match music albums, see how responsive the server is and read its recent log.</span>
        </span>
      </summary>
      <div class="system-tools-body">
        <h4 class="results-header">Download engine</h4>
        <p class="section-desc">Check that yt-dlp and FFmpeg work on this server.</p>
    <div class="binary-path-box mt-3">
      <span class="path-label">yt-dlp path:</span>
      <code class="path-code">{{ diagnosticYtdlPath || 'Looking up...' }}</code>
    </div>

    <div class="btn-group mt-3" style="width: 100%; display: flex; gap: 10px;">
      <button @click="handleTestBinary" class="btn btn-secondary-dark flex-1" :disabled="diagnosticBinaryTesting">
        {{ diagnosticBinaryTesting ? 'Testing...' : 'Run check' }}
      </button>

      <button @click="handleUpdateYtdl" class="btn btn-secondary-dark flex-1" :disabled="updatingYtdl">
        {{ updatingYtdl ? 'Updating...' : 'Update yt-dlp' }}
      </button>
    </div>

    <!-- Diagnostics results panel -->
    <div v-if="diagnosticBinaryResult" class="test-result-box mt-3 border-t pt-3">
      <div class="diagnostic-status-item">
        <span class="diagnostic-label">yt-dlp:</span>
        <span :class="diagnosticBinaryResult.success ? 'badge-status badge-success' : 'badge-status badge-danger'">
          {{ diagnosticBinaryResult.success ? 'Working' : 'Error' }}
        </span>
        <div v-if="diagnosticBinaryResult.success" class="diagnostic-version-sub mt-1">
          Version: <code>{{ diagnosticBinaryResult.version }}</code>
        </div>
      </div>

      <div class="diagnostic-status-item mt-3">
        <span class="diagnostic-label">FFmpeg:</span>
        <span :class="diagnosticBinaryResult.ffmpegAvailable ? 'badge-status badge-success' : 'badge-status badge-warning'">
          {{ diagnosticBinaryResult.ffmpegAvailable ? 'Found' : 'Not detected' }}
        </span>
      </div>

      <div v-if="!diagnosticBinaryResult.ffmpegAvailable" class="ffmpeg-warning-box mt-3">
        <strong class="warning-title">Without FFmpeg, downloads are limited to 720p:</strong>
        <p class="warning-desc">FFmpeg was not detected in system execution paths. Thumbnails cannot be converted to JPG, and downloads will be capped at combined formats. Install <code>ffmpeg</code> on the host system to enable high-quality (1080p, 4K) downloads.</p>
      </div>

      <div v-if="diagnosticBinaryResult.stderr" class="diagnostic-stderr-box mt-3">
        <h5>Error output:</h5>
        <pre class="diagnostic-pre mt-1">{{ diagnosticBinaryResult.stderr }}</pre>
      </div>
    </div>

    <div v-if="updatingYtdl || updateConsoleOutput" class="test-result-box mt-3 border-t pt-3">
      <h4>Update output:</h4>
      <pre class="diagnostic-pre mt-2">{{ updateConsoleOutput || 'Updating yt-dlp...' }}</pre>
    </div>

    <TidyLibraryPanel class="mt-3" />

    <AlbumMatchPanel v-if="modules.music" class="mt-3" />

    <VideoCategoriesPanel v-if="modules.video" class="mt-3" />

    <ServerResponsivenessPanel class="mt-3" />

    <NotificationsPanel class="mt-3" />

  <div class="logs-container glass-panel">
    <div class="logs-header">
      <div class="flex-align-center gap-10">
        <span class="terminal-dot green"></span>
        <h3 style="margin: 0; font-size: 15px; font-weight: 700; color: white;">Server log</h3>
      </div>
      <button @click="fetchDiagnostics" class="btn btn-secondary-dark btn-icon-sm" title="Refresh log">
        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"></path></svg>
      </button>
    </div>
    <DownloadsBlockedBanner />
    <div class="logs-terminal" ref="terminalBody">
      <div v-if="diagnosticLogs.length === 0" class="log-line text-muted">
        The log is empty.
      </div>
      <div
        v-for="(log, idx) in diagnosticLogs"
        :key="idx"
        class="log-line"
        :class="getLogLineClass(log)"
      >
        {{ log }}
      </div>
    </div>
  </div>
      </div>
    </details>

    <div class="config-section glass-panel mt-3" data-testid="system-force-totp" style="padding: 16px;">
      <label class="advanced-switch" style="cursor: pointer;">
        <input type="checkbox" :checked="forceTotp" :disabled="savingForceTotp" data-testid="force-totp-toggle" @change="onForceTotpChange" />
        <span>
          <strong>Force two-factor authentication</strong><br />
          <span class="section-desc">Accounts without it are sent to their setup page after logging in.</span>
        </span>
      </label>
    </div>

    <div class="config-section glass-panel mt-3" data-testid="system-require-login" style="padding: 16px;">
      <label class="advanced-switch" style="cursor: pointer;">
        <input type="checkbox" :checked="requireLogin" :disabled="savingRequireLogin" data-testid="require-login-toggle" @change="onRequireLoginChange" />
        <span>
          <strong>Visitors must sign in</strong><br />
          <span class="section-desc">Without an account, nothing is shown, public channels included. Turn this on when you use child accounts: otherwise signing out is enough to see everything that is public. Links to public videos then ask to sign in; share links with a token keep working.</span>
        </span>
      </label>
    </div>

    <InternetExposurePanel :login-required="requireLogin" @login-required="requireLogin = $event" />

    <details class="config-section glass-panel" data-testid="system-security" @toggle="onSecurityToggle">
      <summary class="system-summary">
        <span class="system-chevron" aria-hidden="true"></span>
        <span class="system-summary-text">
          <span class="system-summary-title">Security log</span>
          <span class="section-desc">Recent sign-in failures, sign-ins from new addresses, and password, token and account changes.</span>
        </span>
      </summary>
      <SecurityLogPanel v-if="securityOpen" class="mt-3" />
    </details>

    <details class="config-section glass-panel danger-zone-panel" data-testid="system-danger">
      <summary class="system-summary">
        <span class="system-chevron" aria-hidden="true"></span>
        <span class="system-summary-text">
          <span class="system-summary-title">Danger zone</span>
          <span class="section-desc">Permanently delete every video, music track and podcast episode — files and database records. This cannot be undone.</span>
        </span>
      </summary>
  <div v-if="wipeInProgress" class="mt-3 danger-zone-progress">
    <p v-if="wipeCurrent">
      Deleting: {{ wipeCurrent.type }} "{{ wipeCurrent.name }}" ({{ wipeCurrent.index }}/{{ wipeCurrent.total }})
    </p>
    <p v-else>Starting...</p>
  </div>

  <div v-else-if="wipeReport" class="mt-3 danger-zone-report">
    <p class="settings-success-msg">{{ wipeReport.succeeded.length }} item(s) deleted successfully.</p>
    <div v-if="wipeReport.failed.length > 0" class="settings-error-msg mt-2">
      <p>{{ wipeReport.failed.length }} item(s) failed:</p>
      <ul>
        <li v-for="f in wipeReport.failed" :key="f.id">{{ f.type }} "{{ f.name }}": {{ f.error }}</li>
      </ul>
    </div>
    <button @click="resetDangerZone" class="btn btn-secondary-dark mt-3">Done</button>
  </div>

  <div v-else-if="!wipePreview" class="mt-3">
    <button @click="loadWipePreview" class="btn btn-secondary-dark" :disabled="loadingWipePreview">
      {{ loadingWipePreview ? 'Loading...' : 'Show what will be deleted' }}
    </button>
  </div>

  <div v-else class="mt-3 danger-zone-preview">
    <p class="danger-zone-summary">
      This will permanently delete
      <strong>{{ wipePreview.channelCount }}</strong> channel(s) ({{ wipePreview.videoCount }} video(s)),
      <strong>{{ wipePreview.artistCount }}</strong> artist(s) ({{ wipePreview.trackCount }} track(s)), and
      <strong>{{ wipePreview.showCount }}</strong> show(s) ({{ wipePreview.episodeCount }} episode(s)) —
      an estimated <strong>{{ formatBytes(wipePreview.estimatedBytes) }}</strong> of files.
    </p>
    <p class="danger-zone-hint">Type <code>{{ WIPE_CONFIRM_WORD }}</code> below to enable the button.</p>
    <input
      v-model="wipeConfirmText"
      type="text"
      class="form-input mt-2"
      :placeholder="WIPE_CONFIRM_WORD"
      :disabled="startingWipe"
    />
    <button
      @click="handleStartWipe"
      class="btn btn-danger mt-3"
      :disabled="wipeConfirmText !== WIPE_CONFIRM_WORD || startingWipe"
    >
      {{ startingWipe ? 'Starting...' : 'Delete everything' }}
    </button>
  </div>
    </details>
  </div>
</template>

<script setup lang="ts">
import { ref, reactive, computed, watch, onUnmounted, onMounted } from 'vue';
import { useToast } from '~/composables/useToast';
import { useDownloadsQueue } from '~/composables/useDownloadsQueue';
import TidyLibraryPanel from '~/components/settings/TidyLibraryPanel.vue';
import AlbumMatchPanel from '~/components/settings/AlbumMatchPanel.vue';
import VideoCategoriesPanel from '~/components/settings/VideoCategoriesPanel.vue';
import ServerResponsivenessPanel from '~/components/settings/ServerResponsivenessPanel.vue';
import NotificationsPanel from '~/components/settings/NotificationsPanel.vue';
import ArchiveCheckPanel from '~/components/settings/ArchiveCheckPanel.vue';
import BackupsPanel from '~/components/settings/BackupsPanel.vue';
import SecurityLogPanel from '~/components/settings/SecurityLogPanel.vue';
import InternetExposurePanel from '~/components/settings/InternetExposurePanel.vue';
import DownloadsBlockedBanner from '~/components/settings/DownloadsBlockedBanner.vue';

const toast = useToast();
const WIPE_CONFIRM_WORD = 'DELETE';
const { diagnosticLogs, diagnosticYtdlPath, fetchDiagnostics } = useDownloadsQueue();

const terminalBody = ref<HTMLElement | null>(null);

watch(diagnosticLogs, () => {
  setTimeout(() => {
    if (terminalBody.value) {
      terminalBody.value.scrollTop = terminalBody.value.scrollHeight;
    }
  }, 50);
});

const getLogLineClass = (log: string) => {
  const l = log.toLowerCase();
  if (l.includes('[error]') || l.includes('error') || l.includes('failed')) return 'log-error';
  if (l.includes('[warning]') || l.includes('warning')) return 'log-warning';
  if (l.includes('success') || l.includes('completed') || l.includes('finished')) return 'log-success';
  if (l.includes('starting') || l.includes('started') || l.includes('info')) return 'log-info';
  return 'log-default';
};

const diagnosticBinaryTesting = ref(false);
const diagnosticBinaryResult = ref<any>(null);
const updatingYtdl = ref(false);
const updateConsoleOutput = ref('');

const handleTestBinary = async () => {
  diagnosticBinaryTesting.value = true;
  diagnosticBinaryResult.value = null;
  try {
    const res = await $fetch<any>('/api/admin/downloader/test-binary', { method: 'POST' });
    diagnosticBinaryResult.value = res;
    toast.success('Check finished.');
  } catch (err: any) {
    diagnosticBinaryResult.value = {
      success: false,
      stderr: err.data?.statusMessage || err.message || 'Unknown error'
    };
    toast.error('Check failed.');
  } finally {
    diagnosticBinaryTesting.value = false;
  }
};

const handleUpdateYtdl = async () => {
  updatingYtdl.value = true;
  updateConsoleOutput.value = 'Launching update...';
  try {
    const res = await $fetch<any>('/api/admin/downloader/update-ytdl', { method: 'POST' });
    updateConsoleOutput.value = res.output || 'Update completed successfully.';
    toast.success('yt-dlp updated.');
  } catch (err: any) {
    updateConsoleOutput.value = err.data?.statusMessage || err.message || 'Update failed.';
    toast.error('Update failed.');
  } finally {
    updatingYtdl.value = false;
  }
};

const wipePreview = ref<{
  channelCount: number; videoCount: number;
  artistCount: number; trackCount: number;
  showCount: number; episodeCount: number;
  estimatedBytes: number;
} | null>(null);
const loadingWipePreview = ref(false);
const wipeConfirmText = ref('');
const startingWipe = ref(false);
const wipeInProgress = ref(false);
const wipeCurrent = ref<{ type: string; name: string; index: number; total: number } | null>(null);
const wipeReport = ref<{ succeeded: any[]; failed: any[] } | null>(null);
let wipePollTimeout: any = null;

async function loadWipePreview() {
  loadingWipePreview.value = true;
  try {
    // The explicit type keeps TypeScript from expanding the whole route table here.
    wipePreview.value = await $fetch<NonNullable<typeof wipePreview.value>>('/api/admin/system/wipe-preview');
  } catch (e: any) {
    toast.error(e?.data?.statusMessage || 'Failed to load the wipe preview.');
  } finally {
    loadingWipePreview.value = false;
  }
}

async function handleStartWipe() {
  if (wipeConfirmText.value !== WIPE_CONFIRM_WORD) return;
  startingWipe.value = true;
  try {
    await $fetch('/api/admin/system/wipe-all', { method: 'POST' });
    wipeInProgress.value = true;
    wipeConfirmText.value = '';
    pollWipeStatus();
  } catch (e: any) {
    toast.error(e?.data?.statusMessage || 'Failed to start the wipe.');
  } finally {
    startingWipe.value = false;
  }
}

// Set on unmount so a poll still awaiting its request does not re-arm.
let unmounted = false;

async function pollWipeStatus() {
  wipePollTimeout = null;
  if (unmounted) return;
  try {
    const status = await $fetch<{ inProgress: boolean; current: any; report: any }>('/api/admin/system/wipe-status');
    wipeInProgress.value = status.inProgress;
    wipeCurrent.value = status.current;
    if (!status.inProgress && status.report) {
      wipeReport.value = status.report;
      return;
    }
  } catch (e) {
    // Keep polling even on a transient fetch error: a single failed request
    // must not leave the wipe progress frozen.
  }
  if (unmounted) return;
  wipePollTimeout = setTimeout(pollWipeStatus, 1000);
}

onUnmounted(() => {
  unmounted = true;
  if (wipePollTimeout) clearTimeout(wipePollTimeout);
  wipePollTimeout = null;
});

function resetDangerZone() {
  wipeReport.value = null;
  wipePreview.value = null;
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(1)} ${units[unitIndex]}`;
}

// Stored secrets never come back from the server: only whether one is set and
// a short hint. The inputs start empty and only what the admin types is sent.
interface SearchPlatformStatus {
  id: string;
  apiKeyConfigured: boolean;
  apiKeyHint: string;
  apiSecretConfigured: boolean;
  apiSecretHint: string;
}
const searchPlatforms = ref<SearchPlatformStatus[]>([]);
const platformDrafts = reactive<Record<string, { apiKey: string; apiSecret: string }>>({});
const savingPlatformId = ref<string | null>(null);
const platformLabels: Record<string, string> = {
  podcastindex: 'PodcastIndex',
  listennotes: 'Listen Notes',
  youtube_data_api: 'YouTube Data API'
};

const secretPlaceholder = (label: string, configured: boolean, hint: string) => {
  if (!configured) return label;
  return hint ? `Configured (…${hint})` : 'Configured';
};

const fetchSearchPlatforms = async () => {
  try {
    const data = await $fetch<any>('/api/admin/system/search-platforms');
    searchPlatforms.value = (data.platforms || []).map((p: any) => ({
      id: p.id,
      apiKeyConfigured: !!p.apiKeyConfigured,
      apiKeyHint: typeof p.apiKeyHint === 'string' ? p.apiKeyHint : '',
      apiSecretConfigured: !!p.apiSecretConfigured,
      apiSecretHint: typeof p.apiSecretHint === 'string' ? p.apiSecretHint : ''
    }));
    for (const p of searchPlatforms.value) platformDrafts[p.id] = { apiKey: '', apiSecret: '' };
  } catch (err) {
    console.error('Failed to fetch search platforms:', err);
  }
};

const postSearchPlatform = async (id: string, body: Record<string, unknown>, success: string) => {
  savingPlatformId.value = id;
  try {
    await $fetch('/api/admin/system/search-platforms', { method: 'POST', body: { id, ...body } });
    toast.success(success);
    await fetchSearchPlatforms();
  } catch (err: any) {
    toast.error(err.data?.statusMessage || `Failed to save ${platformLabels[id]} credentials.`);
  } finally {
    savingPlatformId.value = null;
  }
};

const handleSaveSearchPlatform = async (id: string) => {
  const draft = platformDrafts[id];
  if (!draft) return;
  const body: Record<string, string> = {};
  if (draft.apiKey.trim()) body.apiKey = draft.apiKey.trim();
  if (draft.apiSecret.trim()) body.apiSecret = draft.apiSecret.trim();
  if (Object.keys(body).length === 0) {
    toast.error('Type a new value to save, or use Clear to remove the stored one.');
    return;
  }
  await postSearchPlatform(id, body, `${platformLabels[id]} credentials saved.`);
};

const clearPlatformSecret = async (id: string, flag: 'clearApiKey' | 'clearApiSecret') => {
  const what = flag === 'clearApiKey' ? 'API key' : 'API secret';
  await postSearchPlatform(id, { [flag]: true }, `${platformLabels[id]} ${what} removed.`);
};

const contentSearchMode = ref('per_space');
const savingContentSearchMode = ref(false);

const fetchContentSearchMode = async () => {
  try {
    const data = await $fetch<any>('/api/settings/content-search-mode');
    contentSearchMode.value = data.mode || 'per_space';
  } catch (err) {
    console.error('Failed to fetch content search mode:', err);
  }
};

const handleSaveContentSearchMode = async () => {
  savingContentSearchMode.value = true;
  try {
    await $fetch('/api/admin/settings/content-search-mode', {
      method: 'POST',
      body: { mode: contentSearchMode.value }
    });
    toast.success('Search mode updated.');
  } catch (err: any) {
    toast.error(err.data?.statusMessage || 'Could not update the search mode.');
  } finally {
    savingContentSearchMode.value = false;
  }
};

type ModuleKey = 'video' | 'music' | 'podcasts';

const { modules, refresh: refreshModules } = useModules();
const savingModuleId = ref<ModuleKey | null>(null);

const moduleOptions: { id: ModuleKey; label: string; description: string }[] = [
  { id: 'video', label: 'Videos', description: 'Home, Shorts, Channels, Subscriptions, Playlists and the video player.' },
  { id: 'music', label: 'Music', description: 'Music library, artists and the audio player.' },
  { id: 'podcasts', label: 'Podcasts', description: 'Podcast library and player.' },
];

const enabledModuleCount = computed(() => moduleOptions.filter((m) => modules.value[m.id]).length);
const isLastEnabledModule = (id: ModuleKey) => modules.value[id] && enabledModuleCount.value === 1;

const onModuleChange = async (id: ModuleKey, event: Event) => {
  const input = event.target as HTMLInputElement;
  const enabled = input.checked;
  savingModuleId.value = id;
  try {
    await $fetch('/api/admin/settings/modules', { method: 'POST', body: { [id]: enabled } });
    toast.success(enabled ? 'Space turned on.' : 'Space turned off.');
  } catch (err: any) {
    toast.error(err.data?.statusMessage || 'Could not update this space.');
  } finally {
    // Always re-read the truth from the server so the switches and the space
    // switcher reflect what was actually saved (e.g. after a refused change).
    await refreshModules();
    // The browser already flipped the box natively; force it back to server truth.
    input.checked = !!modules.value[id];
    savingModuleId.value = null;
  }
};

// "Force two-factor authentication": accounts without TOTP set it up at once.
const forceTotp = ref(false);
const savingForceTotp = ref(false);

async function loadForceTotp() {
  try {
    const data = await $fetch<{ enabled: boolean }>('/api/admin/settings/force-totp');
    forceTotp.value = !!data?.enabled;
  } catch { /* keep the default */ }
}

async function onForceTotpChange(event: Event) {
  const desired = (event.target as HTMLInputElement).checked;
  savingForceTotp.value = true;
  try {
    await $fetch('/api/admin/settings/force-totp', { method: 'POST', body: { enabled: desired } });
    forceTotp.value = desired;
  } catch (err: any) {
    toast.error(err?.data?.statusMessage || 'Could not save the two-factor setting.');
    // One-way binding: make the box match the saved value.
    (event.target as HTMLInputElement).checked = forceTotp.value;
  } finally {
    savingForceTotp.value = false;
  }
}

// "Visitors must sign in": no public page without an account.
const requireLogin = ref(false);
const savingRequireLogin = ref(false);

async function loadRequireLogin() {
  try {
    requireLogin.value = !!(await $fetch<{ enabled: boolean }>('/api/admin/settings/require-login'))?.enabled;
  } catch { /* keep the default */ }
}

async function onRequireLoginChange(event: Event) {
  const input = event.target as HTMLInputElement;
  savingRequireLogin.value = true;
  try {
    requireLogin.value = (await $fetch<{ enabled: boolean }>('/api/admin/settings/require-login', { method: 'POST', body: { enabled: input.checked } })).enabled;
  } catch (err: any) {
    toast.error(err?.data?.statusMessage || 'Could not save the sign-in setting.');
  } finally {
    input.checked = requireLogin.value;
    savingRequireLogin.value = false;
  }
}

// The security log is read only once its section is opened.
const securityOpen = ref(false);
function onSecurityToggle(event: Event) {
  if ((event.target as HTMLDetailsElement).open) securityOpen.value = true;
}

function onToolsToggle(event: Event) {
  if ((event.target as HTMLDetailsElement).open) fetchDiagnostics();
}

onMounted(() => {
  refreshModules();
  fetchSearchPlatforms();
  fetchContentSearchMode();
  fetchDiagnostics();
  loadForceTotp();
  loadRequireLogin();
});
</script>

<style scoped>
.system-tab { display: flex; flex-direction: column; gap: 16px; }
.system-summary { cursor: pointer; display: flex; align-items: flex-start; gap: 10px; list-style: none; }
.system-summary::-webkit-details-marker { display: none; }
.system-summary-text { display: flex; flex-direction: column; gap: 4px; }
.system-summary-title { font-size: 16px; font-weight: 700; }
.system-chevron { flex: none; width: 8px; height: 8px; margin-top: 7px; border-right: 2px solid currentColor; border-bottom: 2px solid currentColor; transform: rotate(-45deg); transition: transform 0.15s; }
details[open] > .system-summary > .system-chevron { transform: rotate(45deg); }
.system-tools-body { display: flex; flex-direction: column; gap: 12px; margin-top: 16px; }
</style>
