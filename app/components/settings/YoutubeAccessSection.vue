<template>
  <section data-testid="youtube-access">
    <h3>YouTube access</h3>
    <p class="section-desc">For when YouTube refuses this server or slows it down. These apply to every video and music download and to channel checks.</p>
    <p v-if="loadFailed" class="section-desc" data-testid="youtube-access-error">
      Could not load the current settings.
      <button type="button" class="btn btn-secondary-dark" @click="load">Retry</button>
    </p>

    <div class="youtube-access-block">
      <strong>Cookies</strong>
      <p class="section-desc">
        They answer “Sign in to confirm you’re not a bot”. Open a private window, sign in to YouTube, export the cookies with a browser extension in the Netscape format (cookies.txt), then close that window.
        Use a secondary Google account: YouTube can suspend an account that downloads a lot, and these cookies can sign in to it.
      </p>
      <p class="section-desc" data-testid="cookies-status">{{ cookiesLabel }}</p>
      <div class="youtube-access-actions">
        <label class="btn btn-secondary-dark" :class="{ disabled: !loaded || saving }">
          {{ settings.cookies.configured ? 'Replace the file' : 'Choose cookies.txt' }}
          <input type="file" accept=".txt,text/plain" class="youtube-access-file" :disabled="!loaded || saving" data-testid="cookies-file" @change="onCookiesFile" />
        </label>
        <button v-if="settings.cookies.configured" type="button" class="btn btn-secondary-dark" :disabled="saving" data-testid="cookies-delete" @click="removeCookies">Delete cookies</button>
      </div>
    </div>

    <form class="policy-forms-grid mt-3" data-testid="youtube-access-form" @submit.prevent="saveOptions">
      <div class="form-group">
        <label class="form-label" for="ytdlp-proxy">Proxy (empty for none)</label>
        <input id="ytdlp-proxy" v-model="form.proxy" type="text" class="form-input" placeholder="socks5://192.168.1.10:1080" autocomplete="off" spellcheck="false" data-testid="ytdlp-proxy" />
      </div>
      <div class="form-group">
        <label class="form-label" for="ytdlp-rate">Speed limit per download (empty for none)</label>
        <input id="ytdlp-rate" v-model="form.limitRate" type="text" class="form-input" placeholder="5M" autocomplete="off" data-testid="ytdlp-rate" />
      </div>
      <div class="form-group">
        <label class="form-label" for="ytdlp-sleep-interval">Pause before each download (seconds, 0 to 300)</label>
        <input id="ytdlp-sleep-interval" v-model.number="form.sleepInterval" type="number" min="0" max="300" step="1" class="form-input" data-testid="ytdlp-sleep-interval" />
      </div>
      <div class="form-group">
        <label class="form-label" for="ytdlp-sleep-requests">Pause between requests (seconds, 0 to 5)</label>
        <input id="ytdlp-sleep-requests" v-model.number="form.sleepRequests" type="number" min="0" max="5" step="1" class="form-input" data-testid="ytdlp-sleep-requests" />
        <p class="section-desc">Makes channel checks slower and fetches fewer comments.</p>
      </div>
      <div class="form-actions mt-3">
        <button type="submit" class="btn btn-secondary-dark" :disabled="!loaded || saving">{{ saving ? 'Saving...' : 'Save access settings' }}</button>
      </div>
    </form>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { useToast } from '~/composables/useToast';

interface AccessSettings {
  proxy: string;
  limitRate: string;
  sleepInterval: number;
  sleepRequests: number;
  cookies: { configured: boolean; savedAt: number | null };
}

const ENDPOINT = '/api/admin/settings/ytdlp';
const MAX_FILE_BYTES = 900_000;
const toast = useToast();
const settings = ref<AccessSettings>({ proxy: '', limitRate: '', sleepInterval: 0, sleepRequests: 0, cookies: { configured: false, savedAt: null } });
const form = reactive({ proxy: '', limitRate: '', sleepInterval: 0, sleepRequests: 0 });
const loaded = ref(false);
const loadFailed = ref(false);
const saving = ref(false);

const cookiesLabel = computed(() => {
  const { configured, savedAt } = settings.value.cookies;
  if (!loaded.value) return '';
  if (!configured) return 'No cookies: YouTube sees an anonymous visitor.';
  return `Cookies added${savedAt ? ` on ${new Date(savedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}` : ''}.`;
});

function fillForm() {
  const { proxy, limitRate, sleepInterval, sleepRequests } = settings.value;
  Object.assign(form, { proxy, limitRate, sleepInterval, sleepRequests });
}

async function load() {
  try {
    const data = await $fetch<AccessSettings>(ENDPOINT);
    if (!data?.cookies) throw new Error('unexpected answer');
    settings.value = data;
    fillForm();
    loaded.value = true;
    loadFailed.value = false;
  } catch {
    // The form stays disabled: the stored values are unknown.
    loadFailed.value = true;
  }
}

async function post(body: Record<string, unknown>, done: string): Promise<boolean> {
  if (saving.value || !loaded.value) return false;
  saving.value = true;
  try {
    settings.value = await $fetch<AccessSettings>(ENDPOINT, { method: 'POST', body });
    toast.success(done);
    return true;
  } catch (err: any) {
    toast.error(err?.data?.statusMessage || 'Could not save the YouTube access settings.');
    return false;
  } finally {
    saving.value = false;
  }
}

async function saveOptions() {
  const body = {
    proxy: form.proxy.trim(),
    limitRate: form.limitRate.trim(),
    // An emptied number field is '' with v-model.number.
    sleepInterval: Number(form.sleepInterval) || 0,
    sleepRequests: Number(form.sleepRequests) || 0,
  };
  if (await post(body, 'YouTube access settings saved.')) fillForm();
}

async function onCookiesFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  try {
    if (file.size > MAX_FILE_BYTES) {
      toast.error('This file is too large for a cookies.txt.');
      return;
    }
    const text = await file.text();
    if (!text.trim()) {
      toast.error('This file is empty.');
      return;
    }
    await post({ cookies: text }, 'Cookies saved. The next downloads use them.');
  } finally {
    // Choosing the same file again must fire the event again.
    input.value = '';
  }
}

async function removeCookies() {
  await post({ cookies: '' }, 'Cookies deleted.');
}

onMounted(load);
</script>

<style scoped>
.youtube-access-block { margin-top: 12px; }
.youtube-access-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
.youtube-access-file { position: absolute; width: 1px; height: 1px; opacity: 0; }
.youtube-access-actions label { position: relative; cursor: pointer; }
.youtube-access-actions label:focus-within { outline: 2px solid var(--accent-primary); outline-offset: 2px; }
.youtube-access-actions label.disabled { opacity: 0.6; pointer-events: none; }
</style>
