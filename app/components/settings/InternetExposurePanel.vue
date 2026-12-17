<template>
  <section class="config-section glass-panel mt-3 exposure" data-testid="system-exposure" aria-labelledby="exposure-title">
    <h3 id="exposure-title" class="exposure-title">Opening YouKeep to the internet</h3>
    <p class="section-desc">Only needed if people reach this server from outside your home. Everything below should be in place first.</p>

    <p v-if="failed" class="section-desc" role="alert">Could not check the server's setup.</p>
    <ul v-else-if="checks.length" class="exposure-list">
      <li v-for="check in checks" :key="check.id" class="exposure-item" :data-testid="`exposure-${check.id}`" :data-ok="check.ok">
        <span :class="['exposure-state', { ok: check.ok }]">{{ check.ok ? 'Ready' : 'To do' }}</span>
        <span><strong>{{ check.title }}</strong><br /><span class="section-desc">{{ check.text }}</span></span>
      </li>
    </ul>

    <label class="advanced-switch exposure-switch">
      <input type="checkbox" :checked="appOnly" :disabled="savingAppOnly" data-testid="app-only-toggle" @change="onAppOnlyChange" />
      <span>
        <strong>Site and YouKeep app only</strong><br />
        <span class="section-desc">API tokens made by hand stop working, so scripts and other apps can no longer use this server. Visitors must sign in too. Connected phones and share links keep working.</span>
      </span>
    </label>

    <label class="advanced-switch exposure-switch">
      <input type="checkbox" :checked="status?.adminLocalOnly ?? false" :disabled="saving || !status" data-testid="admin-local-only-toggle" @change="onAdminLocalChange" />
      <span>
        <strong>Administration from the local network only</strong><br />
        <span class="section-desc">From the internet, nobody can manage channels, downloads, users or settings, administrators included. Your home network and a VPN such as Tailscale or WireGuard keep full access.</span>
      </span>
    </label>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useToast } from '~/composables/useToast';

const props = defineProps<{ loginRequired: boolean }>();
// Turning "site and app only" on also turns "Visitors must sign in" on.
const emit = defineEmits<{ loginRequired: [on: boolean] }>();

interface Exposure {
  https: boolean;
  proxyTrusted: boolean;
  loginRequired: boolean;
  adminsWithoutTwoFactor: string[];
  adminLocalOnly: boolean;
}

const toast = useToast();
const status = ref<Exposure | null>(null);
const failed = ref(false);
const saving = ref(false);

async function load() {
  try {
    status.value = await $fetch<Exposure>('/api/admin/exposure');
    failed.value = false;
  } catch {
    failed.value = true;
  }
}

// The switch sits just above: its check follows it.
watch(() => props.loginRequired, (on) => {
  if (status.value) status.value.loginRequired = on;
});

const checks = computed(() => {
  const s = status.value;
  if (!s) return [];
  const missing = s.adminsWithoutTwoFactor ?? [];
  return [
    {
      id: 'https', ok: s.https, title: 'HTTPS',
      text: s.https
        ? 'This page was opened over HTTPS.'
        : 'This page was opened without HTTPS. Put a reverse proxy (Caddy, Nginx Proxy Manager…) in front, and open this page through its address to check. Never open port 3000 on your router.',
    },
    ...(s.proxyTrusted ? [] : [{
      id: 'proxy', ok: false, title: 'TRUST_PROXY',
      text: 'YouKeep is behind a proxy it was not told about, so every visitor looks like the same one. Set TRUST_PROXY=1 on the container.',
    }]),
    {
      id: 'login', ok: s.loginRequired, title: 'Visitors must sign in',
      text: s.loginRequired ? 'Nothing is shown without an account.' : 'Anyone can watch your public channels. Turn the switch on above.',
    },
    {
      id: 'two-factor', ok: missing.length === 0, title: 'Two-factor for administrators',
      text: missing.length === 0 ? 'Every administrator uses it.' : `Missing for: ${missing.join(', ')}. Each turns it on in Account.`,
    },
  ];
});

async function onAdminLocalChange(event: Event) {
  const input = event.target as HTMLInputElement;
  saving.value = true;
  try {
    const { enabled } = await $fetch<{ enabled: boolean }>('/api/admin/settings/admin-local-only', { method: 'POST', body: { enabled: input.checked } });
    if (status.value) status.value.adminLocalOnly = enabled;
  } catch (err: any) {
    toast.error(err?.data?.statusMessage || 'Could not save this setting.');
  } finally {
    // One-way binding: make the box match the saved value.
    input.checked = status.value?.adminLocalOnly ?? false;
    saving.value = false;
  }
}

const appOnly = ref(false);
const savingAppOnly = ref(false);

async function loadAppOnly() {
  try {
    appOnly.value = !!(await $fetch<{ enabled: boolean }>('/api/admin/settings/app-only'))?.enabled;
  } catch { /* keep the default */ }
}

async function onAppOnlyChange(event: Event) {
  const input = event.target as HTMLInputElement;
  savingAppOnly.value = true;
  try {
    const saved = await $fetch<{ enabled: boolean; loginRequired: boolean }>('/api/admin/settings/app-only', { method: 'POST', body: { enabled: input.checked } });
    appOnly.value = saved.enabled;
    emit('loginRequired', saved.loginRequired);
  } catch (err: any) {
    toast.error(err?.data?.statusMessage || 'Could not save this setting.');
  } finally {
    input.checked = appOnly.value;
    savingAppOnly.value = false;
  }
}

onMounted(() => {
  load();
  loadAppOnly();
});
</script>

<style scoped>
.exposure { padding: 16px; }
.exposure-title { font-size: 16px; font-weight: 700; margin: 0 0 4px; }
.exposure-list { list-style: none; margin: 16px 0; padding: 0; display: flex; flex-direction: column; gap: 12px; }
.exposure-item { display: flex; align-items: flex-start; gap: 12px; }
.exposure-state { flex: none; min-width: 56px; text-align: center; padding: 2px 8px; border-radius: 999px; font-size: 12px; font-weight: 600; color: #fbbf24; background: rgba(251, 191, 36, 0.12); }
.exposure-state.ok { color: #4ade80; background: rgba(74, 222, 128, 0.12); }
.exposure-switch { display: flex; align-items: flex-start; gap: 10px; cursor: pointer; margin-top: 16px; }
.exposure-switch input { flex: none; margin-top: 4px; }
</style>
