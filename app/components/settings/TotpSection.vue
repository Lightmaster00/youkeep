<template>
  <div class="profile-box glass-panel totp-box" data-testid="totp-section">
    <div class="security-header">
      <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="security-icon"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg>
      <div>
        <h4>{{ t('account.totpTitle') }}</h4>
        <p class="section-desc mb-0">{{ t('account.totpDesc') }}</p>
      </div>
    </div>

    <hr class="separator" />

    <!-- Enabled: status, recovery codes management, disable -->
    <div v-if="enabled" class="mt-4">
      <p class="form-msg success-msg" role="status" data-testid="totp-enabled-msg">{{ t('account.totpEnabledMsg') }}</p>

      <div class="form-actions mt-3">
        <UiButton variant="secondary" :loading="regenerating" data-testid="totp-regenerate" @click="regenerateCodes">
          {{ t('account.totpRegenerate') }}
        </UiButton>
      </div>

      <!-- Fresh recovery codes, shown once -->
      <div v-if="freshCodes.length" class="mt-3" data-testid="totp-recovery-codes">
        <h5>{{ t('account.totpRecoveryTitle') }}</h5>
        <p class="section-desc">{{ t('account.totpRecoveryDesc') }}</p>
        <ul class="recovery-code-list">
          <li v-for="code in freshCodes" :key="code" data-testid="recovery-code">{{ code }}</li>
        </ul>
        <div class="form-actions mt-2">
          <UiButton variant="secondary" @click="copyCodes">{{ t('account.totpCopyCodes') }}</UiButton>
          <UiButton variant="secondary" @click="downloadCodes">{{ t('account.totpDownloadCodes') }}</UiButton>
        </div>
      </div>

      <!-- Disable: password + a valid code -->
      <form class="mt-4" data-testid="totp-disable-form" @submit.prevent="disable">
        <h5>{{ t('account.totpDisableTitle') }}</h5>
        <div class="form-group">
          <label class="form-label" for="totp_disable_password">{{ t('account.totpConfirmPassword') }}</label>
          <input id="totp_disable_password" v-model="disableForm.password" type="password" class="form-input" autocomplete="current-password" data-testid="totp-disable-password" />
        </div>
        <div class="form-group">
          <label class="form-label" for="totp_disable_code">{{ t('account.totpCodePlaceholder') }}</label>
          <input id="totp_disable_code" v-model="disableForm.code" type="text" inputmode="numeric" maxlength="6" class="form-input" data-testid="totp-disable-code" />
        </div>
        <div class="form-actions mt-2">
          <UiButton variant="danger" type="submit" :loading="disabling" data-testid="totp-disable-submit">
            {{ t('account.totpDisable') }}
          </UiButton>
        </div>
      </form>
    </div>

    <!-- Not enabled: start the setup -->
    <div v-else class="mt-4">
      <form data-testid="totp-start-form" @submit.prevent="start">
        <div class="form-group">
          <label class="form-label" for="totp_start_password">{{ t('account.totpConfirmPassword') }}</label>
          <input id="totp_start_password" v-model="startPassword" type="password" class="form-input" autocomplete="current-password" data-testid="totp-start-password" />
        </div>
        <div class="form-actions mt-2">
          <UiButton variant="primary" type="submit" :loading="starting" data-testid="totp-start-submit">
            {{ t('account.totpEnable') }}
          </UiButton>
        </div>
      </form>

      <!-- Setup in progress: QR, manual key, first code -->
      <div v-if="setup" class="mt-4" data-testid="totp-setup">
        <h5>{{ t('account.totpScanTitle') }}</h5>
        <p class="section-desc">{{ t('account.totpScanDesc') }}</p>
        <div class="qr-holder" data-testid="totp-qr"></div>
        <p class="section-desc mt-2">
          {{ t('account.totpManualKey') }}
          <code class="totp-secret" data-testid="totp-secret">{{ setup.secret }}</code>
        </p>

        <h5 class="mt-3">{{ t('account.totpVerifyTitle') }}</h5>
        <form data-testid="totp-enable-form" @submit.prevent="enable">
          <div class="form-group">
            <label class="form-label" for="totp_enable_code">{{ t('account.totpCodePlaceholder') }}</label>
            <input id="totp_enable_code" v-model="setup.code" type="text" inputmode="numeric" maxlength="6" class="form-input" data-testid="totp-enable-code" />
          </div>
          <div class="form-actions mt-2">
            <UiButton variant="primary" type="submit" :loading="enabling" data-testid="totp-enable-submit">
              {{ t('account.totpVerify') }}
            </UiButton>
          </div>
        </form>

        <!-- Recovery codes, shown once -->
        <div v-if="freshCodes.length" class="mt-3" data-testid="totp-recovery-codes">
          <h5>{{ t('account.totpRecoveryTitle') }}</h5>
          <p class="section-desc">{{ t('account.totpRecoveryDesc') }}</p>
          <ul class="recovery-code-list">
            <li v-for="code in freshCodes" :key="code" data-testid="recovery-code">{{ code }}</li>
          </ul>
          <div class="form-actions mt-2">
            <UiButton variant="secondary" @click="copyCodes">{{ t('account.totpCopyCodes') }}</UiButton>
            <UiButton variant="secondary" @click="downloadCodes">{{ t('account.totpDownloadCodes') }}</UiButton>
          </div>
        </div>
      </div>

      <p v-if="message" class="form-msg mt-3" :class="success ? 'success-msg' : 'error-msg'" role="status" data-testid="totp-message">{{ message }}</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { reactive, ref } from 'vue';
import qrcode from 'qrcode-generator';
import { useToast } from '~/composables/useToast';

const toast = useToast();
const { t } = useI18n();

const props = defineProps<{ enabled: boolean }>();
const emit = defineEmits<{ changed: [] }>();

const starting = ref(false);
const enabling = ref(false);
const disabling = ref(false);
const regenerating = ref(false);
const setup = ref<{ secret: string; otpauthUrl: string; code: string } | null>(null);
const freshCodes = ref<string[]>([]);
const startPassword = ref('');
const disableForm = reactive({ password: '', code: '' });
const message = ref('');
const success = ref(false);

function showError(text: string) {
  success.value = false;
  message.value = text;
}
function showSuccess(text: string) {
  success.value = true;
  message.value = text;
}

/** The QR is drawn in the browser: the secret never goes to any external service. */
function drawQr(otpauthUrl: string, holder: HTMLElement | null) {
  if (!holder) return;
  try {
    const qr = qrcode(0, 'M');
    qr.addData(otpauthUrl);
    qr.make();
    holder.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
    const svg = holder.querySelector('svg');
    if (svg) { svg.setAttribute('width', '180'); svg.setAttribute('height', '180'); }
  } catch {
    // The manual key below covers a drawing failure.
  }
}

async function start() {
  if (starting.value) return;
  starting.value = true;
  message.value = '';
  try {
    const data = await $fetch<{ secret: string; otpauthUrl: string; recoveryCodes: string[] }>('/api/account/totp/start', {
      method: 'POST',
      body: { password: startPassword.value },
    });
    setup.value = { secret: data.secret, otpauthUrl: data.otpauthUrl, code: '' };
    freshCodes.value = [];
  } catch (err: any) {
    showError(err?.data?.statusMessage || t('account.totpEnableFailed'));
  } finally {
    starting.value = false;
  }
}

async function enable() {
  if (!setup.value || enabling.value) return;
  enabling.value = true;
  message.value = '';
  try {
    const data = await $fetch<{ recoveryCodes?: string[] }>('/api/account/totp/enable', {
      method: 'POST',
      body: { code: setup.value.code },
    });
    // The codes are shown once, right here.
    freshCodes.value = (data as any).recoveryCodes ?? [];
    showSuccess(t('account.totpEnabledMsg'));
    emit('changed');
  } catch (err: any) {
    showError(err?.data?.statusMessage || t('account.totpEnableFailed'));
  } finally {
    enabling.value = false;
  }
}

async function disable() {
  if (disabling.value) return;
  disabling.value = true;
  message.value = '';
  try {
    await $fetch('/api/account/totp/disable', { method: 'POST', body: { password: disableForm.password, code: disableForm.code } });
    showSuccess(t('account.totpDisabledMsg'));
    disableForm.password = '';
    disableForm.code = '';
    emit('changed');
  } catch (err: any) {
    showError(err?.data?.statusMessage || t('account.totpEnableFailed'));
  } finally {
    disabling.value = false;
  }
}

async function regenerateCodes() {
  if (regenerating.value || !requireProof()) return;
  regenerating.value = true;
  message.value = '';
  try {
    // The password and a valid code prove it is really the account owner.
    const data = await $fetch<{ recoveryCodes: string[] }>('/api/account/totp/disable', {
      method: 'POST',
      body: { regenerateCodes: true, password: disableForm.password, code: disableForm.code },
    });
    freshCodes.value = data.recoveryCodes ?? [];
    showSuccess(t('account.totpRegenerated'));
  } catch (err: any) {
    showError(err?.data?.statusMessage || t('account.totpEnableFailed'));
  } finally {
    regenerating.value = false;
  }
}

async function copyCodes() {
  try {
    await navigator.clipboard.writeText(freshCodes.value.join('\n'));
    toast.success(t('account.totpCodesCopied'));
  } catch {
    showError(t('account.totpEnableFailed'));
  }
}

function downloadCodes() {
  const blob = new Blob([freshCodes.value.join('\n') + '\n'], { type: 'text/plain' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'youkeep-recovery-codes.txt';
  link.click();
  URL.revokeObjectURL(url);
}

// The QR holder is filled after the setup block renders.
watch(setup, async (value) => {
  if (!value) return;
  await nextTick();
  drawQr(value.otpauthUrl, document.querySelector('[data-testid="totp-qr"]'));
});

// Regenerating asks for the password and a code first: reuse the disable form.
function requireProof(): boolean {
  if (!disableForm.password || !disableForm.code) {
    showError(t('account.totpPasswordWrong'));
    return false;
  }
  return true;
}
</script>

<style scoped>
.totp-box { margin-top: 24px; }
.qr-holder { display: flex; justify-content: center; padding: 12px; background: #fff; border-radius: 8px; max-width: 200px; }
.qr-holder :deep(svg) { width: 100%; height: auto; }
.totp-secret { user-select: all; word-break: break-all; font-size: 13px; }
.recovery-code-list { list-style: none; margin: 8px 0 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 6px; font-family: monospace; font-size: 13px; }
.recovery-code-list li { background: rgba(255, 255, 255, 0.06); border-radius: 6px; padding: 4px 8px; text-align: center; }
</style>