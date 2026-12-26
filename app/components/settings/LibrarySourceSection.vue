<template>
  <details
    :id="`library-${config.kind}`"
    class="library-section glass-panel"
    :data-testid="`library-section-${config.kind}`"
    :open="open"
  >
    <summary class="library-section-summary">
      <span class="library-chevron" aria-hidden="true" data-testid="library-chevron"></span>
      <span class="library-section-text">
        <span class="library-section-title">{{ at(config.title) }}</span>
        <span class="section-desc">{{ at(config.description) }}</span>
      </span>
    </summary>

    <form class="ingest-form mt-3" data-testid="follow-search-form" @submit.prevent="onSubmit">
      <div class="search-input-wrapper">
        <input
          v-model="query"
          type="text"
          class="form-input settings-search-input"
          :placeholder="at(config.searchPlaceholder)"
          :disabled="searching || adding"
          data-testid="follow-search-input"
        />
      </div>
      <button type="submit" class="btn btn-primary" :disabled="searching || adding" data-testid="follow-search-submit">
        {{ submitLabel }}
      </button>
    </form>

    <div v-if="results.length > 0" class="search-results-list mt-4">
      <h4 class="results-header">{{ t('admin.results') }}</h4>
      <div class="search-results-grid">
        <div v-for="(view, index) in resultViews" :key="index" class="search-channel-card">
          <img
            :src="view.imageUrl || FALLBACK_AVATAR"
            class="channel-avatar-thumb"
            referrerpolicy="no-referrer"
            alt=""
            @error="onImageError"
          />
          <div class="channel-search-info">
            <h5>{{ view.title }}</h5>
            <p v-if="view.meta" class="channel-search-meta">{{ view.meta }}</p>
            <p v-if="view.description" class="channel-search-desc">{{ view.description }}</p>
          </div>
          <button
            type="button"
            class="btn btn-primary btn-xs"
            :disabled="adding"
            :data-testid="`follow-result-${index}`"
            @click="followResult(results[index])"
          >{{ t('admin.follow') }}</button>
        </div>
      </div>
    </div>

    <details class="follow-options mt-3" data-testid="follow-options">
      <summary>{{ t('admin.optionsForNewFollows') }}</summary>
      <div class="follow-options-body">
        <label class="checkbox-container">
          <input v-model="options.autoSync" type="checkbox" data-testid="option-auto-sync" />
          <span class="checkmark"></span>
          {{ t('admin.syncAutomaticallyStartDownloadingRightAway') }}
        </label>
        <div class="form-group">
          <label class="form-label" :for="`follow-visibility-${config.kind}`">{{ t('admin.visibility') }}</label>
          <select :id="`follow-visibility-${config.kind}`" v-model="options.visibility" class="form-select" data-testid="option-visibility">
            <option v-if="!config.hasVideoOptions" value="">{{ t('admin.keepCurrentPublicIfNew') }}</option>
            <option value="public">{{ t('admin.publicEveryone2') }}</option>
            <option value="private">{{ t('admin.privateSignedInUsers') }}</option>
            <option value="ultra_private">{{ t('admin.ultraPrivateAdminsAndChosenUsers') }}</option>
          </select>
        </div>
        <template v-if="config.hasVideoOptions">
          <div class="form-group">
            <span class="form-label">{{ t('admin.download') }}</span>
            <div class="follow-options-checks">
              <label class="checkbox-container"><input v-model="options.downloadVideos" type="checkbox" data-testid="option-videos" /><span class="checkmark"></span>{{ t('admin.videos') }}</label>
              <label class="checkbox-container"><input v-model="options.downloadShorts" type="checkbox" data-testid="option-shorts" /><span class="checkmark"></span>{{ t('admin.shorts') }}</label>
              <label class="checkbox-container"><input v-model="options.downloadLives" type="checkbox" data-testid="option-lives" /><span class="checkmark"></span>{{ t('admin.liveRecordings') }}</label>
            </div>
          </div>
          <div class="form-group">
            <label class="form-label" for="follow-date-after">{{ t('admin.onlyVideosPublishedAfterOptional') }}</label>
            <input id="follow-date-after" v-model="options.dateAfter" type="date" class="form-input" data-testid="option-date-after" />
          </div>
          <div class="form-group">
            <label class="form-label" for="follow-save-folder">{{ t('admin.saveFolder') }}</label>
            <div class="input-action-row">
              <input id="follow-save-folder" v-model="options.saveFolder" type="text" class="form-input" data-testid="option-save-folder" />
              <button type="button" class="btn btn-secondary-dark btn-sm" :disabled="savingDefaultFolder" data-testid="save-default-folder" @click="saveDefaultFolder">
                {{ savingDefaultFolder ? t('admin.saving') : t('admin.saveAsDefault') }}
              </button>
            </div>
            <p class="section-desc">{{ t('admin.youkeepAddsAFolderPerChannel') }}</p>
          </div>
        </template>
      </div>
    </details>

    <div class="following-block mt-4">
      <div class="following-head">
        <h4 class="results-header">{{ t('admin.following2', { rows: rows.length }) }}</h4>
        <button
          type="button"
          class="btn btn-secondary-dark btn-sm"
          :disabled="syncingAll || rows.length === 0"
          data-testid="sync-all"
          @click="onSyncAll"
        >{{ syncingAll ? t('admin.starting') : t('admin.syncAll') }}</button>
      </div>
      <p class="section-desc" data-testid="sync-all-hint">{{ t('admin.alsoResumesPausedSources') }}</p>

      <p v-if="!loaded" class="section-desc mt-2" data-testid="following-loading">{{ t('admin.loading2') }}</p>
      <p v-else-if="listError" class="settings-error-msg mt-2" data-testid="following-error">{{ t('admin.couldnTLoadTheListReload') }}</p>
      <p v-else-if="rows.length === 0" class="section-desc mt-2" data-testid="following-empty">{{ at(config.emptyFollowingMessage) }}</p>
      <ul v-else class="following-list">
        <li v-for="row in rows" :key="row.id" class="following-row" :data-testid="`following-${row.id}`">
          <img
            :src="row.imageUrl || FALLBACK_AVATAR"
            class="channel-avatar-thumb"
            referrerpolicy="no-referrer"
            alt=""
            @error="onImageError"
          />
          <div class="following-info">
            <NuxtLink :to="row.href" class="following-name">{{ row.name }}</NuxtLink>
            <span class="section-desc">{{ countText(row.countLabel) }}</span>
            <span v-if="row.importStatus === 'importing'" class="import-state" :data-testid="`importing-${row.id}`">
              <span class="badge import-badge">{{ t('admin.importing') }}</span>
            </span>
            <span v-else-if="row.importStatus === 'failed'" class="import-state">
              <span class="badge import-failed-badge" :title="row.importError || undefined" :data-testid="`import-failed-${row.id}`">{{ t('admin.importFailed') }}</span>
              <button
                v-if="config.reimportUrl"
                type="button"
                class="btn btn-secondary-dark btn-xs"
                :disabled="isBusy(row.id)"
                :data-testid="`retry-import-${row.id}`"
                @click="onRetryImport(row)"
              >{{ t('admin.retry') }}</button>
            </span>
          </div>
          <label class="following-sync" :title="row.syncActive ? t('admin.newItemsDownloadAutomatically') : t('admin.nothingNewIsDownloaded')">
            <input
              type="checkbox"
              :checked="row.syncActive"
              :disabled="isBusy(row.id)"
              :data-testid="`sync-switch-${row.id}`"
              @change="onToggleSync(row, $event)"
            />
            <span>{{ row.syncActive ? t('admin.active') : t('admin.paused') }}</span>
          </label>
          <button
            type="button"
            class="btn btn-secondary-dark btn-xs"
            :disabled="isBusy(row.id)"
            :data-testid="`sync-now-${row.id}`"
            @click="onSyncNow(row)"
          >{{ t('admin.syncNow') }}</button>
          <select
            v-if="config.visibilityUrl"
            class="form-select following-visibility"
            :value="row.visibility"
            :disabled="isBusy(row.id)"
            :data-testid="`visibility-${row.id}`"
            @change="onVisibilityChange(row, $event)"
          >
            <option value="public">{{ t('admin.public') }}</option>
            <option value="private">{{ t('admin.private') }}</option>
            <option value="ultra_private">{{ t('admin.ultraPrivate') }}</option>
          </select>
          <span v-else class="badge visibility-badge" :data-testid="`visibility-${row.id}`">{{ at(visibilityLabel(row.visibility)) }}</span>
          <button
            v-if="config.hasVideoOptions"
            type="button"
            class="btn btn-secondary-dark btn-xs"
            :data-testid="`edit-options-${row.id}`"
            @click="editingRow = row"
          >{{ t('admin.editOptions') }}</button>
        </li>
      </ul>
    </div>

    <ChannelOptionsModal
      v-if="config.hasVideoOptions"
      :channel-id="editingRow?.id ?? null"
      :channel-name="editingRow?.name ?? ''"
      @close="editingRow = null"
      @saved="loadFollowing"
    />
  </details>
</template>

<script setup lang="ts">
import { FALLBACK_AVATAR, setImageFallback } from '~/utils/imageFallback';
import { ref, reactive, computed, onMounted, onBeforeUnmount } from 'vue';
import { useToast } from '~/composables/useToast';
import ChannelOptionsModal from '~/components/settings/ChannelOptionsModal.vue';
import {
  DEFAULT_SAVE_FOLDER, IMPORT_POLL_MS, defaultFollowOptions, visibilityLabel,
  type FollowedSource, type FollowOptions, type LibrarySourceConfig,
} from '~/utils/librarySources';
const { t } = useI18n();
const at = useAdminText();
// "3 tracks" from the library config, in the reader's language.
const countText = (label: string): string => {
  const m = /^(\d+) (track|episode|video)s?$/.exec(label);
  if (!m) return label;
  const count = Number(m[1]);
  return t(`admin.count.${m[2]}`, { count }, count);
};

const props = withDefaults(defineProps<{ config: LibrarySourceConfig; open?: boolean }>(), { open: true });

const toast = useToast();

const query = ref('');
const searching = ref(false);
const results = ref<any[]>([]);
const adding = ref(false);
const options = reactive<FollowOptions>(defaultFollowOptions(props.config.kind));
const rows = ref<FollowedSource[]>([]);
const listError = ref(false);
const busyRows = reactive(new Set<string>());
const loaded = ref(false);
const isBusy = (id: string) => busyRows.has(id);
const syncingAll = ref(false);
const editingRow = ref<FollowedSource | null>(null);
const savingDefaultFolder = ref(false);

async function loadDefaultFolder() {
  try {
    const data = await $fetch<{ path?: string }>('/api/admin/downloader/default-dir');
    options.saveFolder = data?.path || DEFAULT_SAVE_FOLDER;
  } catch {
    options.saveFolder = DEFAULT_SAVE_FOLDER;
  }
  options.defaultFolder = options.saveFolder;
}

async function saveDefaultFolder() {
  const path = options.saveFolder.trim();
  if (!path) {
    toast.error(t('admin.enterAFolderFirst'));
    return;
  }
  savingDefaultFolder.value = true;
  try {
    await $fetch('/api/admin/downloader/default-dir', { method: 'POST', body: { path } });
    options.defaultFolder = path;
    toast.success(t('admin.defaultSaveFolderUpdated'));
  } catch (err: any) {
    toast.error(err?.data?.statusMessage || t('admin.couldNotSaveTheDefaultFolder'));
    await loadDefaultFolder();
  } finally {
    savingDefaultFolder.value = false;
  }
}

async function onVisibilityChange(row: FollowedSource, event: Event) {
  const select = event.target as HTMLSelectElement;
  const visibility = select.value;
  const url = props.config.visibilityUrl;
  if (!url) return;
  if (busyRows.has(row.id)) {
    select.value = rowAfterReload(row).visibility;
    return;
  }
  busyRows.add(row.id);
  try {
    await $fetch(url(row.id), { method: 'PUT', body: { visibility } });
    toast.success(t('admin.nameIsNowVisibility', { name: row.name, visibility: at(visibilityLabel(visibility)).toLowerCase() }));
  } catch (err: any) {
    toast.error(err?.data?.statusMessage || t('admin.couldNotChangeTheVisibility'));
  } finally {
    await loadFollowing();
    // Defensive redundancy: Vue re-patches a select's value on re-render, so tests cannot prove this line.
    // One-way binding: put the select back to what the server kept.
    select.value = rowAfterReload(row).visibility;
    busyRows.delete(row.id);
  }
}

const resultViews = computed(() => results.value.map((raw) => props.config.toResultView(raw)));
const submitLabel = computed(() => {
  if (searching.value) return t('admin.searching');
  if (adding.value) return t('admin.following');
  return props.config.directTarget(query.value) ? t('admin.follow') : t('admin.search');
});

// Sets the fallback at most once (the old fallback file did not exist and looped).
function onImageError(event: Event) {
  setImageFallback(event, FALLBACK_AVATAR);
}

// While a source is still being imported in the background, the list is
// reloaded every IMPORT_POLL_MS so its count and state update by themselves.
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let unmounted = false;

function schedulePoll() {
  if (unmounted || pollTimer || !rows.value.some((r) => r.importStatus === 'importing')) return;
  pollTimer = setTimeout(() => {
    pollTimer = null;
    loadFollowing();
  }, IMPORT_POLL_MS);
}

async function loadFollowing() {
  try {
    const data = await $fetch<any>(props.config.listEndpoint);
    rows.value = props.config.readFollowing(data);
    listError.value = false;
  } catch {
    listError.value = true;
  } finally {
    loaded.value = true;
    schedulePoll();
  }
}

async function onRetryImport(row: FollowedSource) {
  const url = props.config.reimportUrl;
  if (!url || busyRows.has(row.id)) return;
  busyRows.add(row.id);
  try {
    await $fetch(url(row.id), { method: 'POST' });
    toast.success(t('admin.importingAgain', { name: row.name }));
  } catch (err: any) {
    toast.error(err?.data?.statusMessage || t('admin.couldNotImportAgain', { name: row.name }));
  } finally {
    busyRows.delete(row.id);
    await loadFollowing();
  }
}

async function onSubmit() {
  const q = query.value.trim();
  if (!q) return;

  const direct = props.config.directTarget(q);
  if (direct) {
    if (await follow(direct, null)) query.value = '';
    return;
  }

  searching.value = true;
  results.value = [];
  try {
    const data = await $fetch<any>(props.config.searchEndpoint, { params: { q } });
    results.value = props.config.readSearchResults(data);
    if (results.value.length === 0) toast.info(at(props.config.noResultsMessage));
  } catch (err: any) {
    toast.error(err?.data?.statusMessage || t('admin.searchFailed'));
  } finally {
    searching.value = false;
  }
}

async function followResult(raw: any) {
  if (adding.value) return;
  const target = props.config.followTarget(raw);
  if (!target) {
    toast.error(at(props.config.noTargetMessage));
    return;
  }
  // Results stay on screen when the add fails, so Follow can be retried.
  if (await follow(target, raw)) results.value = [];
}

// Re-entrancy guard: `adding` is set synchronously, before the first await,
// so a second click in the same tick is ignored.
async function follow(target: string, raw: any | null): Promise<boolean> {
  if (adding.value) return false;
  adding.value = true;
  try {
    const result = await $fetch<{ savePathKept?: boolean } | null>(props.config.ingestEndpoint, {
      method: 'POST',
      body: props.config.buildIngestBody(target, options, raw),
    });
    toast.success(t('admin.nowFollowing', { target: raw ? props.config.toResultView(raw).title : target }));
    if (result?.savePathKept) {
      toast.info(t('admin.channelAlreadyFollowedItsSaveFolder'), 8000);
    }
    await loadFollowing();
    return true;
  } catch (err: any) {
    toast.error(err?.data?.statusMessage || t('admin.couldNotFollowCheckTheAddress'));
    return false;
  } finally {
    adding.value = false;
  }
}

function rowAfterReload(row: FollowedSource): FollowedSource {
  return rows.value.find((r) => r.id === row.id) ?? row;
}

async function onToggleSync(row: FollowedSource, event: Event) {
  const input = event.target as HTMLInputElement;
  if (busyRows.has(row.id)) {
    input.checked = rowAfterReload(row).syncActive;
    return;
  }
  const wantActive = input.checked;
  busyRows.add(row.id);
  try {
    await $fetch(wantActive ? props.config.syncUrl(row.id) : props.config.pauseUrl(row.id), { method: 'POST' });
    toast.success(wantActive ? `${row.name} is active.` : `${row.name} is paused.`);
  } catch (err: any) {
    toast.error(err?.data?.statusMessage || t('admin.couldNotChangeTheSyncState'));
  } finally {
    await loadFollowing();
    // One-way binding: the browser already flipped the box, force it back to server truth.
    input.checked = rowAfterReload(row).syncActive;
    busyRows.delete(row.id);
  }
}

async function onSyncNow(row: FollowedSource) {
  if (busyRows.has(row.id)) return;
  busyRows.add(row.id);
  try {
    await $fetch(props.config.syncUrl(row.id), { method: 'POST' });
    toast.success(t('admin.syncStartedFor', { name: row.name }));
  } catch (err: any) {
    toast.error(err?.data?.statusMessage || t('admin.couldNotSync', { name: row.name }));
  } finally {
    busyRows.delete(row.id);
    await loadFollowing();
  }
}

async function onSyncAll() {
  syncingAll.value = true;
  try {
    const res = await $fetch<{ success?: boolean }>(props.config.syncAllEndpoint, { method: 'POST' });
    if (res?.success === false) toast.info(t('admin.aSyncIsAlreadyRunning'));
    else toast.success(at(props.config.syncAllStartedMessage));
  } catch (err: any) {
    toast.error(err?.data?.statusMessage || t('admin.couldNotStartTheSync'));
  } finally {
    syncingAll.value = false;
    await loadFollowing();
  }
}

onMounted(() => {
  loadFollowing();
  if (props.config.hasVideoOptions) loadDefaultFolder();
});

onBeforeUnmount(() => {
  unmounted = true;
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
});

defineExpose({ loadFollowing });
</script>

<style scoped>
.library-section { padding: 20px; display: flex; flex-direction: column; }
.library-section-summary { cursor: pointer; display: flex; align-items: flex-start; gap: 12px; list-style: none; }
.library-section-summary::-webkit-details-marker { display: none; }
.library-section-text { display: flex; flex-direction: column; gap: 4px; }
.library-chevron { flex: none; width: 8px; height: 8px; margin-top: 9px; border-right: 2px solid currentColor; border-bottom: 2px solid currentColor; transform: rotate(-45deg); transition: transform 0.15s; }
details[open] > .library-section-summary > .library-chevron { transform: rotate(45deg); }
.library-section-title { font-size: 18px; font-weight: 700; }
.follow-options { border-top: 1px solid rgba(255, 255, 255, 0.06); padding-top: 12px; }
.follow-options > summary { cursor: pointer; font-weight: 600; font-size: 14px; }
.follow-options-body { display: flex; flex-direction: column; gap: 12px; margin-top: 12px; }
.following-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.following-list { list-style: none; margin: 12px 0 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.following-row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 8px 0; border-bottom: 1px solid rgba(255, 255, 255, 0.05); }
.following-info { display: flex; flex-direction: column; flex: 1 1 160px; min-width: 0; }
.following-name { font-weight: 600; color: inherit; text-decoration: none; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.following-name:hover { text-decoration: underline; }
.following-sync { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; font-size: 13px; }
.visibility-badge { font-size: 12px; }
.import-state { display: inline-flex; align-items: center; gap: 8px; margin-top: 4px; }
.import-badge, .import-failed-badge { font-size: 12px; align-self: flex-start; }
.import-failed-badge { color: #f87171; background: rgba(239, 68, 68, 0.1); }
.follow-options-checks { display: flex; gap: 16px; flex-wrap: wrap; }
.following-visibility { width: auto; min-width: 120px; }
</style>
