<template>
  <details class="config-section glass-panel" data-testid="system-backups" @toggle="onToggle">
    <summary class="system-summary">
      <span class="system-chevron" aria-hidden="true"></span>
      <span class="system-summary-text">
        <span class="system-summary-title">Database backups</span>
        <span class="section-desc">A copy of the database every night: users, settings, history, playlists and the list of your media (not the media files).</span>
      </span>
    </summary>

    <p v-if="loadFailed" class="settings-error-msg mt-3" data-testid="backups-load-error">
      Could not load the backups.
      <button type="button" class="btn btn-secondary-dark" @click="load">Retry</button>
    </p>

    <div v-if="data" class="backups-body">
      <div v-if="data.restorePreparedAt" class="ffmpeg-warning-box" data-testid="backups-pending">
        <strong class="warning-title">A restore is ready: restart YouKeep to apply it.</strong>
        <p class="warning-desc">Until then nothing changes. What happens between that backup and the restart will not be in the restored database. Everyone will have to sign in again.</p>
        <button type="button" class="btn btn-secondary-dark mt-2" :disabled="busy" data-testid="backups-cancel-restore" @click="cancelRestore">Cancel the restore</button>
      </div>

      <p v-if="data.lastError" class="settings-error-msg" data-testid="backups-last-error">The last backup failed: {{ data.lastError }}</p>

      <form class="backups-form" data-testid="backups-form" @submit.prevent="saveSettings">
        <label class="backups-switch">
          <input v-model="form.enabled" type="checkbox" data-testid="backups-enabled" />
          <span>Back up every night at 2:10 AM</span>
        </label>
        <div class="form-group">
          <label class="form-label" for="backups-keep">Copies to keep</label>
          <input id="backups-keep" v-model.number="form.keep" type="number" min="1" max="90" step="1" class="form-input" data-testid="backups-keep" />
        </div>
        <div class="form-group">
          <label class="form-label" for="backups-dir">Folder (as the server sees it)</label>
          <input id="backups-dir" v-model="form.dir" type="text" class="form-input" :placeholder="data.defaultDir" autocomplete="off" spellcheck="false" data-testid="backups-dir" />
          <p class="section-desc">Leave empty for the data folder. Another disk protects you from losing this one.</p>
        </div>
        <div class="backups-actions">
          <button type="submit" class="btn btn-secondary-dark" :disabled="busy">Save</button>
          <button type="button" class="btn btn-secondary-dark" :disabled="busy || data.running" data-testid="backups-run" @click="backUpNow">{{ running || data.running ? 'Backing up...' : 'Back up now' }}</button>
        </div>
      </form>

      <p v-if="data.backups.length === 0" class="section-desc" data-testid="backups-empty">No backup yet. The first one is made a few minutes after YouKeep starts.</p>
      <ul v-else class="backups-list">
        <li v-for="file in data.backups" :key="file.name" data-testid="backup-row">
          <span class="backups-file">
            <strong>{{ formatDate(file.createdAt) }}</strong>
            <span class="section-desc">{{ formatSize(file.size) }}<template v-if="file.beforeRestore"> · database replaced by a restore</template></span>
          </span>
          <a class="btn btn-secondary-dark" :href="`/api/admin/backups/${file.name}`" :download="file.name">Download</a>
          <button type="button" class="btn btn-secondary-dark" :disabled="busy" data-testid="backup-restore" @click="restore(file)">Restore</button>
        </li>
      </ul>
    </div>
  </details>
</template>

<script setup lang="ts">
import { reactive, ref } from 'vue';
import { confirmAction } from '~/composables/useConfirm';
import { useToast } from '~/composables/useToast';

interface BackupFile { name: string; size: number; createdAt: number; beforeRestore: boolean }
interface Backups {
  settings: { enabled: boolean; keep: number; dir: string };
  defaultDir: string;
  backups: BackupFile[];
  running: boolean;
  lastError: string | null;
  restorePreparedAt: number | null;
}

const ENDPOINT = '/api/admin/backups';
const toast = useToast();
const data = ref<Backups | null>(null);
const form = reactive({ enabled: true, keep: 7, dir: '' });
const loadFailed = ref(false);
const busy = ref(false);
const running = ref(false);

function formatDate(ms: number): string {
  return new Date(ms).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.ceil(bytes / 1024)} KB`;
}

async function load() {
  try {
    const answer = await $fetch<Backups>(ENDPOINT);
    if (!answer?.settings) throw new Error('unexpected answer');
    data.value = answer;
    Object.assign(form, answer.settings);
    loadFailed.value = false;
  } catch {
    loadFailed.value = true;
  }
}

// Read when the section opens, and again each time.
function onToggle(event: Event) {
  if ((event.target as HTMLDetailsElement).open) load();
}

async function act(request: () => Promise<Backups>, done: string, failed: string): Promise<boolean> {
  if (busy.value) return false;
  busy.value = true;
  try {
    data.value = await request();
    toast.success(done);
    return true;
  } catch (err: any) {
    toast.error(err?.data?.statusMessage || failed);
    return false;
  } finally {
    busy.value = false;
  }
}

async function saveSettings() {
  const body = { enabled: form.enabled, keep: Number(form.keep) || 0, dir: form.dir.trim() };
  const saved = await act(() => $fetch<Backups>(`${ENDPOINT}/settings`, { method: 'POST', body }), 'Backup settings saved.', 'Could not save the backup settings.');
  if (saved && data.value) Object.assign(form, data.value.settings);
}

async function backUpNow() {
  running.value = true;
  const done = await act(() => $fetch<Backups>(ENDPOINT, { method: 'POST' }), 'Database saved.', 'The backup failed.');
  running.value = false;
  if (!done) {
    // The reason is in the list's answer; what was typed in the form stays.
    data.value = await $fetch<Backups>(ENDPOINT).catch(() => data.value);
  }
}

async function restore(file: BackupFile) {
  const ok = await confirmAction({
    title: 'Restore this backup?',
    message: `The database of ${formatDate(file.createdAt)} will replace the current one the next time YouKeep restarts. Anything added since (videos, history, playlists, accounts) will be missing from the app; the media files stay on disk. The current database is kept, so you can go back.`,
    confirmLabel: 'Prepare the restore',
  });
  if (!ok) return;
  await act(() => $fetch<Backups>(`${ENDPOINT}/restore`, { method: 'POST', body: { name: file.name } }), 'Restore ready. Restart YouKeep to apply it.', 'Could not prepare the restore.');
}

async function cancelRestore() {
  await act(() => $fetch<Backups>(`${ENDPOINT}/restore`, { method: 'DELETE' }), 'Restore cancelled.', 'Could not cancel the restore.');
}
</script>

<style scoped>
/* The same summary line as the other sections of SettingsSystemTab.vue. */
.system-summary { cursor: pointer; display: flex; align-items: flex-start; gap: 10px; list-style: none; }
.system-summary::-webkit-details-marker { display: none; }
.system-summary-text { display: flex; flex-direction: column; gap: 4px; }
.system-summary-title { font-size: 16px; font-weight: 700; }
.system-chevron { flex: none; width: 8px; height: 8px; margin-top: 7px; border-right: 2px solid currentColor; border-bottom: 2px solid currentColor; transform: rotate(-45deg); transition: transform 0.15s; }
details[open] > .system-summary > .system-chevron { transform: rotate(45deg); }
.backups-body { display: flex; flex-direction: column; gap: 16px; margin-top: 16px; }
.backups-form { display: flex; flex-direction: column; gap: 12px; max-width: 420px; }
.backups-switch { display: inline-flex; align-items: center; gap: 8px; cursor: pointer; }
.backups-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.backups-list { display: flex; flex-direction: column; gap: 8px; list-style: none; margin: 0; padding: 0; }
.backups-list li { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 10px 0; border-top: 1px solid rgba(255, 255, 255, 0.08); }
.backups-file { display: flex; flex: 1 1 200px; flex-direction: column; }
</style>
