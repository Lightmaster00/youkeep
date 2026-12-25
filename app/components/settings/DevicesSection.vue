<template>
  <div class="profile-box glass-panel" data-testid="devices-section">
    <div class="security-header">
      <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="security-icon" aria-hidden="true"><rect x="6" y="2" width="12" height="20" rx="2"></rect><line x1="11" y1="18" x2="13" y2="18"></line></svg>
      <div>
        <h4>{{ t('account.phones') }}</h4>
        <p class="section-desc mb-0">{{ t('account.phonesDesc') }} {{ t('account.phonesSoon') }}</p>
        <NuxtLink to="/tv" class="devices-tv-link" data-testid="devices-tv-link">{{ t('account.tvAppsLink') }}</NuxtLink>
        <p class="section-desc mb-0" data-testid="tv-link-hint">{{ t('account.tvLinkHint') }}</p>
      </div>
    </div>

    <hr class="separator" />

    <p v-if="message" class="form-msg mt-3" :class="failed ? 'error-msg' : 'success-msg'" :role="failed ? 'alert' : 'status'" data-testid="devices-message">{{ message }}</p>

    <div v-if="pairing" class="pairing mt-3" data-testid="pairing">
      <template v-if="secondsLeft > 0">
        <p class="section-desc">{{ t('account.phoneScan') }}</p>
        <div class="pairing-qr" role="img" :aria-label="t('account.phoneConnect')" data-testid="pairing-qr" v-html="qrSvg"></div>
        <p class="section-desc" data-testid="pairing-left">{{ t('account.phoneExpires', { time: clock(secondsLeft) }) }}</p>
      </template>
      <p v-else class="section-desc" role="status">{{ t('account.phoneExpired') }}</p>
    </div>

    <div class="form-actions mt-3">
      <UiButton v-if="!pairing || secondsLeft <= 0" variant="primary" :loading="starting" data-testid="pair-start" @click="startPairing">
        {{ pairing ? t('account.phoneNewCode') : t('account.phoneConnect') }}
      </UiButton>
      <UiButton v-else variant="secondary" data-testid="pair-cancel" @click="stopPairing">{{ t('common.cancel') }}</UiButton>
    </div>

    <ul v-if="devices.length" class="device-list mt-4">
      <li v-for="device in devices" :key="device.id" class="device-row" data-testid="device-row">
        <div class="device-info">
          <strong>{{ device.name }}</strong>
          <span class="section-desc">
            {{ platformLabel(device.platform) }} · {{ t('account.created', { date: date(device.createdAt) }) }} ·
            {{ device.lastUsedAt ? t('account.lastUsed', { date: date(device.lastUsedAt) }) : t('account.neverUsed') }}
          </span>
        </div>
        <UiButton variant="danger" :loading="removing === device.id" :aria-label="`${t('account.phoneRemove')} ${device.name}`" @click="remove(device)">{{ t('account.phoneRemove') }}</UiButton>
      </li>
    </ul>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import qrcode from 'qrcode-generator';
import { confirmAction } from '~/composables/useConfirm';
import { apiErrorMessage } from '~/utils/apiError';
import { pairingLink, platformLabel, type ConnectedDevice } from '../../../shared/mobileApi';

const { t, locale } = useI18n();

const devices = ref<ConnectedDevice[]>([]);
const pairing = ref<{ code: string; expiresAt: number } | null>(null);
const now = ref(Date.now());
const starting = ref(false);
const removing = ref('');
const message = ref('');
const failed = ref(false);

const date = (ms: number) => new Date(ms).toLocaleDateString(locale.value);
const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const secondsLeft = computed(() => (pairing.value ? Math.max(0, Math.ceil((pairing.value.expiresAt - now.value) / 1000)) : 0));

/** Drawn here: the code never goes to any other service. */
const qrSvg = computed(() => {
  if (!pairing.value) return '';
  const qr = qrcode(0, 'M');
  qr.addData(pairingLink(window.location.origin, pairing.value.code));
  qr.make();
  return qr.createSvgTag({ cellSize: 4, margin: 4, scalable: true });
});

function say(text: string, isError = false) {
  message.value = text;
  failed.value = isError;
}

async function load(): Promise<void> {
  devices.value = (await $fetch<{ devices: ConnectedDevice[] }>('/api/account/devices'))?.devices ?? [];
}

// While a code is shown: the countdown, and every three seconds a look at
// whether the phone has arrived.
let timer: ReturnType<typeof setInterval> | undefined;
let known = new Set<string>();
let ticks = 0;

function stopPairing() {
  clearInterval(timer);
  pairing.value = null;
}

async function tick() {
  now.value = Date.now();
  if (secondsLeft.value <= 0) return clearInterval(timer);
  if (++ticks % 3 !== 0) return;
  try {
    await load();
  } catch {
    return;
  }
  const arrived = devices.value.find((d) => !known.has(d.id));
  if (!arrived || !pairing.value) return;
  stopPairing();
  say(t('account.phoneConnectedMsg', { name: arrived.name }));
}

async function startPairing() {
  starting.value = true;
  say('');
  try {
    await load();
    known = new Set(devices.value.map((d) => d.id));
    pairing.value = await $fetch<{ code: string; expiresAt: number }>('/api/account/devices/pair', { method: 'POST' });
    now.value = Date.now();
    clearInterval(timer);
    timer = setInterval(tick, 1000);
  } catch (err: any) {
    say(apiErrorMessage(err, t, 'account.phonePairFailed'), true);
  } finally {
    starting.value = false;
  }
}

async function remove(device: ConnectedDevice) {
  if (!(await confirmAction({ title: t('account.phoneRemoveTitle'), message: t('account.phoneRemoveMessage', { name: device.name }), confirmLabel: t('account.phoneRemove') }))) return;
  removing.value = device.id;
  try {
    await $fetch(`/api/account/devices/${device.id}`, { method: 'DELETE' });
    await load();
  } catch (err: any) {
    say(apiErrorMessage(err, t, 'account.phonePairFailed'), true);
  } finally {
    removing.value = '';
  }
}

onMounted(() => load().catch(() => {}));
onBeforeUnmount(() => clearInterval(timer));
</script>

<style scoped src="~/assets/css/account-section.css">
.devices-tv-link {
  display: inline-block;
  margin-top: 6px;
  color: var(--accent-primary);
  font-weight: 500;
  font-size: 14px;
}
</style>
<style scoped>
.device-info .section-desc, .pairing .section-desc { margin: 0; }
.pairing { display: flex; flex-direction: column; align-items: center; gap: 12px; text-align: center; }
.pairing-qr { width: 220px; max-width: 100%; padding: 8px; background: #fff; border-radius: 12px; line-height: 0; }
.pairing-qr :deep(svg) { width: 100%; height: auto; }
.device-list { list-style: none; margin-bottom: 0; padding: 0; display: flex; flex-direction: column; gap: 12px; }
.device-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; }
.device-info { display: flex; flex-direction: column; gap: 2px; min-width: 0; overflow-wrap: anywhere; }
</style>
