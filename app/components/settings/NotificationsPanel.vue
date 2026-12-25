<template>
  <details class="glass-panel notifications-panel" data-testid="notifications-panel">
    <summary class="notifications-summary">
      <span class="notifications-title">{{ t('admin.notifications') }}</span>
      <span class="section-desc">{{ t('admin.ntfyDiscordOrAGenericWebhook') }}</span>
    </summary>

    <div class="notifications-body">
      <!-- Global settings -->
      <div class="form-group" style="max-width: 420px;">
        <label class="form-label" for="notif-public-url">{{ t('admin.publicAddressOfYoukeepUsedFor') }}</label>
        <input id="notif-public-url" v-model="publicUrl" type="text" class="form-input" placeholder="https://youkeep.example.org" data-testid="notif-public-url" />
      </div>
      <div class="form-group" style="max-width: 420px;">
        <label class="form-label" for="notif-disk-gb">{{ t('admin.notifyWhenTheDownloadDiskHas') }}</label>
        <input id="notif-disk-gb" v-model.number="diskLowGb" type="number" min="1" max="10000" class="form-input" data-testid="notif-disk-gb" />
      </div>
      <button type="button" class="btn btn-secondary-dark" :disabled="savingSettings" data-testid="notif-save-settings" @click="saveSettings">
        {{ savingSettings ? t('admin.saving') : t('admin.saveSettings') }}
      </button>

      <!-- Destinations -->
      <h3>{{ t('admin.destinations') }}</h3>
      <p v-if="loadFailed" class="settings-error-msg" data-testid="notif-load-error">{{ t('admin.couldNotLoadTheDestinationsReload') }}</p>
      <ul class="notifications-list">
        <li v-for="target in targets" :key="target.id" class="notification-row" data-testid="notification-target">
          <div class="notification-row-head">
            <strong>{{ target.name }}</strong>
            <span class="section-desc">{{ target.type }} — {{ target.events.length ? target.events.join(', ') : t('admin.noEvents') }}</span>
            <label class="advanced-switch" style="margin-left: auto;">
              <input type="checkbox" :checked="target.enabled" data-testid="notification-enabled" @change="toggleEnabled(target, ($event.target as HTMLInputElement).checked)" />
              <span>{{ target.enabled ? t('admin.on') : t('admin.off') }}</span>
            </label>
          </div>
          <div class="notification-row-actions">
            <button type="button" class="btn btn-secondary-dark btn-sm" data-testid="notification-test" @click="sendTest(target)">{{ t('admin.sendATest') }}</button>
            <span v-if="testResults[target.id]" class="section-desc" data-testid="notification-test-result">{{ testResults[target.id] }}</span>
            <button type="button" class="btn btn-secondary-dark btn-sm critical-delete-btn" style="margin-left: auto;" @click="removeTarget(target)">{{ t('admin.delete') }}</button>
          </div>
        </li>
      </ul>

      <!-- Add a destination -->
      <form data-testid="notification-add-form" @submit.prevent="addTarget">
        <h3>{{ t('admin.addADestination') }}</h3>
        <div class="form-group" style="max-width: 420px;">
          <label class="form-label" for="notif-new-type">{{ t('admin.type') }}</label>
          <select id="notif-new-type" v-model="newTarget.type" class="form-select" data-testid="notif-new-type">
            <option value="ntfy">ntfy</option>
            <option value="discord">{{ t('admin.discordWebhook') }}</option>
            <option value="webhook">{{ t('admin.genericWebhook') }}</option>
          </select>
        </div>
        <div class="form-group" style="max-width: 420px;">
          <label class="form-label" for="notif-new-name">{{ t('admin.name') }}</label>
          <input id="notif-new-name" v-model="newTarget.name" type="text" class="form-input" data-testid="notif-new-name" />
        </div>

        <template v-if="newTarget.type === 'ntfy'">
          <div class="form-group" style="max-width: 420px;">
            <label class="form-label" for="notif-ntfy-server">{{ t('admin.serverUrlASelfHostedOne') }}</label>
            <input id="notif-ntfy-server" v-model="newTarget.serverUrl" type="text" class="form-input" placeholder="https://ntfy.sh or http://192.168.1.5:8090" data-testid="notif-ntfy-server" />
          </div>
          <div class="form-group" style="max-width: 420px;">
            <label class="form-label" for="notif-ntfy-topic">{{ t('admin.topic') }}</label>
            <input id="notif-ntfy-topic" v-model="newTarget.topic" type="text" class="form-input" data-testid="notif-ntfy-topic" />
          </div>
          <div class="form-group" style="max-width: 420px;">
            <label class="form-label" for="notif-ntfy-token">{{ t('admin.accessTokenOptional') }}</label>
            <input id="notif-ntfy-token" v-model="newTarget.token" type="password" class="form-input" data-testid="notif-ntfy-token" />
          </div>
        </template>
        <template v-else-if="newTarget.type === 'discord'">
          <div class="form-group" style="max-width: 420px;">
            <label class="form-label" for="notif-discord-url">{{ t('admin.webhookUrl') }}</label>
            <input id="notif-discord-url" v-model="newTarget.webhookUrl" type="password" class="form-input" data-testid="notif-discord-url" />
          </div>
        </template>
        <template v-else>
          <div class="form-group" style="max-width: 420px;">
            <label class="form-label" for="notif-hook-url">{{ t('admin.webhookUrl') }}</label>
            <input id="notif-hook-url" v-model="newTarget.url" type="password" class="form-input" data-testid="notif-hook-url" />
          </div>
          <div class="form-group" style="max-width: 420px;">
            <label class="form-label" for="notif-hook-secret">{{ t('admin.signingSecretOptionalSentAsX') }}</label>
            <input id="notif-hook-secret" v-model="newTarget.secret" type="password" class="form-input" data-testid="notif-hook-secret" />
          </div>
        </template>

        <span class="form-label">{{ t('admin.events') }}</span>
        <div class="notifications-events">
          <label v-for="event in EVENTS" :key="event.key" class="checkbox-container">
            <input type="checkbox" :value="event.key" v-model="newTarget.events" :data-testid="'notif-event-' + event.key" /><span class="checkmark"></span>{{ event.label }}
          </label>
        </div>

        <p v-if="addError" class="settings-error-msg" data-testid="notif-add-error">{{ addError }}</p>
        <button type="submit" class="btn btn-primary" :disabled="adding" data-testid="notif-add-submit">{{ adding ? t('admin.adding') : t('admin.addDestination') }}</button>
      </form>
    </div>
  </details>
</template>

<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { useToast } from '~/composables/useToast';

const { t } = useI18n();
interface Target { id: string; type: string; name: string; config: Record<string, string>; events: string[]; enabled: boolean }

const EVENTS = [
  { key: 'new_video', label: t('admin.newVideoVideoMusicOrPodcast') },
  { key: 'download_failed', label: t('admin.downloadFailedForGood') },
  { key: 'disk_low', label: t('admin.diskAlmostFull') },
  { key: 'ytdlp_broken', label: t('admin.ytDlpNotWorking') },
  { key: 'backup_failed', label: t('admin.databaseBackupFailed') },
  { key: 'archive_problem', label: t('admin.videosLostDamagedOrGoneFrom') },
];

const toast = useToast();

const targets = ref<Target[]>([]);
const loadFailed = ref(false);
const publicUrl = ref('');
const diskLowGb = ref(10);
const savingSettings = ref(false);

const testResults = reactive<Record<string, string>>({});
const adding = ref(false);
const addError = ref('');
const newTarget = reactive({ type: 'ntfy', name: '', serverUrl: '', topic: '', token: '', webhookUrl: '', url: '', secret: '', events: ['new_video'] as string[] });

async function load() {
  try {
    const data = await $fetch<{ targets: Target[]; publicUrl: string; diskLowThresholdGb: number }>('/api/admin/notifications');
    targets.value = data.targets ?? [];
    publicUrl.value = data.publicUrl ?? '';
    diskLowGb.value = data.diskLowThresholdGb ?? 10;
    loadFailed.value = false;
  } catch {
    loadFailed.value = true;
  }
}

async function saveSettings() {
  if (savingSettings.value) return;
  savingSettings.value = true;
  try {
    await $fetch('/api/admin/notifications/settings', { method: 'POST', body: { publicUrl: publicUrl.value, diskLowThresholdGb: diskLowGb.value } });
    toast.success(t('admin.notificationSettingsSaved'));
  } catch (err: any) {
    toast.error(err?.data?.statusMessage || t('admin.couldNotSaveTheSettings'));
  } finally {
    savingSettings.value = false;
  }
}

async function addTarget() {
  if (adding.value) return;
  adding.value = true;
  addError.value = '';
  const config: Record<string, string> = newTarget.type === 'ntfy'
    ? { serverUrl: newTarget.serverUrl, topic: newTarget.topic, ...(newTarget.token ? { token: newTarget.token } : {}) }
    : newTarget.type === 'discord'
      ? { webhookUrl: newTarget.webhookUrl }
      : { url: newTarget.url, ...(newTarget.secret ? { secret: newTarget.secret } : {}) };
  try {
    await $fetch('/api/admin/notifications', { method: 'POST', body: { type: newTarget.type, name: newTarget.name || newTarget.type, config, events: newTarget.events } });
    toast.success(t('admin.destinationAdded'));
    newTarget.name = ''; newTarget.serverUrl = ''; newTarget.topic = ''; newTarget.token = '';
    newTarget.webhookUrl = ''; newTarget.url = ''; newTarget.secret = '';
    await load();
  } catch (err: any) {
    addError.value = err?.data?.statusMessage || t('admin.couldNotAddTheDestination');
  } finally {
    adding.value = false;
  }
}

async function toggleEnabled(target: Target, enabled: boolean) {
  try {
    await $fetch(`/api/admin/notifications/${encodeURIComponent(target.id)}`, { method: 'PUT', body: { enabled } });
    target.enabled = enabled;
  } catch (err: any) {
    toast.error(err?.data?.statusMessage || t('admin.couldNotChangeTheDestination'));
    await load();
  }
}

async function removeTarget(target: Target) {
  try {
    await $fetch(`/api/admin/notifications/${encodeURIComponent(target.id)}`, { method: 'DELETE' });
    toast.success(t('admin.destinationRemoved'));
    await load();
  } catch (err: any) {
    toast.error(err?.data?.statusMessage || t('admin.couldNotRemoveTheDestination'));
  }
}

async function sendTest(target: Target) {
  testResults[target.id] = t('admin.sending');
  try {
    const result = await $fetch<{ ok: boolean; status?: number; error?: string }>(`/api/admin/notifications/${encodeURIComponent(target.id)}/test`, { method: 'POST' });
    testResults[target.id] = result.ok ? t('admin.deliveredHttp', { status: result.status }) : t('admin.testFailed', { reason: result.error ?? `HTTP ${result.status}` });
  } catch (err: any) {
    testResults[target.id] = t('admin.testFailed', { reason: err?.data?.statusMessage || t('admin.requestDidNotGoThrough') });
  }
}

onMounted(load);
</script>

<style scoped>
.notifications-panel { padding: 20px; }
.notifications-summary { cursor: pointer; display: flex; flex-direction: column; gap: 4px; list-style: none; position: relative; padding-right: 28px; }
.notifications-summary::-webkit-details-marker { display: none; }
.notifications-title { font-size: 18px; font-weight: 700; }
.notifications-body { margin-top: 16px; display: flex; flex-direction: column; gap: 12px; }
.notifications-body h3 { margin: 8px 0 0; font-size: 15px; font-weight: 700; }
.notifications-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
.notification-row { border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 8px; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }
.notification-row-head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.notification-row-actions { display: flex; align-items: center; gap: 10px; }
.notifications-events { display: flex; flex-direction: column; gap: 6px; margin-bottom: 12px; }
.advanced-switch { display: inline-flex; align-items: center; gap: 8px; cursor: pointer; }
</style>