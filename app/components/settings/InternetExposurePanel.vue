<template>
  <section class="config-section glass-panel mt-3 exposure" data-testid="system-exposure" aria-labelledby="exposure-title">
    <h3 id="exposure-title" class="exposure-title">{{ t('admin.openingYoukeepToTheInternet') }}</h3>
    <p class="section-desc">{{ t('admin.onlyNeededIfPeopleReachThis') }}</p>

    <p v-if="failed" class="section-desc" role="alert">{{ t('admin.couldNotCheckTheServerS') }}</p>
    <ul v-else-if="checks.length" class="exposure-list">
      <li v-for="check in checks" :key="check.id" class="exposure-item" :data-testid="`exposure-${check.id}`" :data-ok="check.ok">
        <span :class="['exposure-state', { ok: check.ok }]">{{ check.ok ? t('admin.ready') : 'To do' }}</span>
        <span><strong>{{ check.title }}</strong><br /><span class="section-desc">{{ check.text }}</span></span>
      </li>
    </ul>

    <label class="advanced-switch exposure-switch">
      <input type="checkbox" :checked="appOnly" :disabled="savingAppOnly" data-testid="app-only-toggle" @change="onAppOnlyChange" />
      <span>
        <strong>{{ t('admin.siteAndYoukeepAppOnly') }}</strong><br />
        <span class="section-desc">{{ t('admin.apiTokensMadeByHandStop') }}</span>
      </span>
    </label>

    <label class="advanced-switch exposure-switch">
      <input type="checkbox" :checked="status?.adminLocalOnly ?? false" :disabled="saving || !status" data-testid="admin-local-only-toggle" @change="onAdminLocalChange" />
      <span>
        <strong>{{ t('admin.administrationFromTheLocalNetworkOnly') }}</strong><br />
        <span class="section-desc">{{ t('admin.fromTheInternetNobodyCanManage') }}</span>
      </span>
    </label>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useToast } from '~/composables/useToast';

const { t } = useI18n();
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
      id: 'https', ok: s.https, title: t('admin.https'),
      text: s.https
        ? t('admin.thisPageWasOpenedOverHttps')
        : t('admin.thisPageWasOpenedWithoutHttps'),
    },
    ...(s.proxyTrusted ? [] : [{
      id: 'proxy', ok: false, title: 'TRUST_PROXY',
      text: t('admin.youkeepIsBehindAProxyIt'),
    }]),
    {
      id: 'login', ok: s.loginRequired, title: t('admin.visitorsMustSignIn'),
      text: s.loginRequired ? t('admin.nothingIsShownWithoutAnAccount') : t('admin.anyoneCanWatchYourPublicChannels'),
    },
    {
      id: 'two-factor', ok: missing.length === 0, title: t('admin.twoFactorForAdministrators'),
      text: missing.length === 0 ? t('admin.everyAdministratorUsesIt') : t('admin.twoFactorMissingFor', { names: missing.join(', ') }),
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
    toast.error(err?.data?.statusMessage || t('admin.couldNotSaveThisSetting'));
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
    toast.error(err?.data?.statusMessage || t('admin.couldNotSaveThisSetting'));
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
