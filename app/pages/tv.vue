<template>
  <div class="tv-link">
    <div class="tv-card glass-panel">
      <h1 class="tv-title">{{ t('tv.title') }}</h1>

      <!-- Done: the TV connects on its own within a few seconds. -->
      <template v-if="done">
        <p class="tv-text" role="status" data-testid="tv-done">
          {{ done === 'approved' ? t('tv.approved', { name: device?.name ?? '' }) : t('tv.refused') }}
        </p>
        <UiButton variant="secondary" @click="reset">{{ t('tv.another') }}</UiButton>
      </template>

      <!-- A TV is waiting with this code: whose is it? -->
      <template v-else-if="device">
        <p class="tv-text">{{ t('tv.confirm') }}</p>
        <div class="tv-device" data-testid="tv-device">
          <strong>{{ device.name }}</strong>
          <span>{{ platformLabel(device.platform) }} · <span class="tv-device-code">{{ shownCode }}</span></span>
        </div>
        <p class="tv-warning">{{ t('tv.warning') }}</p>
        <div class="tv-actions">
          <UiButton variant="secondary" :loading="busy === 'refuse'" :disabled="!!busy" data-testid="tv-refuse" @click="answer(false)">{{ t('tv.refuse') }}</UiButton>
          <UiButton :loading="busy === 'approve'" :disabled="!!busy" data-testid="tv-approve" @click="answer(true)">{{ t('tv.approve') }}</UiButton>
        </div>
      </template>

      <!-- The code shown on the TV. -->
      <form v-else class="tv-form" @submit.prevent="look">
        <p class="tv-text">{{ t('tv.intro') }}</p>
        <label class="form-label" for="tv-code">{{ t('tv.codeLabel') }}</label>
        <input
          id="tv-code"
          v-model="code"
          class="form-input tv-code"
          autocomplete="off"
          autocapitalize="characters"
          spellcheck="false"
          maxlength="9"
          :placeholder="examplePlaceholder"
          data-testid="tv-code"
          :disabled="!!busy"
        />
        <UiButton type="submit" :loading="busy === 'look'" :disabled="!!busy || !validCode" data-testid="tv-continue">{{ t('tv.continue') }}</UiButton>
      </form>

      <p v-if="problem" class="tv-problem" role="alert" data-testid="tv-problem">{{ problem }}</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { apiErrorMessage } from '~/utils/apiError';
import { formatTvCode, normalizeTvCode, platformLabel, type DevicePlatform } from '../../shared/mobileApi';

const { t } = useI18n();
const route = useRoute();
useHead(() => ({ title: `${t('tv.title')} · YouKeep` }));

const code = ref(typeof route.query.code === 'string' ? route.query.code : '');
const device = ref<{ name: string; platform: DevicePlatform } | null>(null);
const busy = ref<'look' | 'approve' | 'refuse' | null>(null);
const problem = ref('');
const done = ref<'approved' | 'refused' | null>(null);

// The shape of a code, not a word to translate.
const examplePlaceholder = 'BCDF-GHJK';
const validCode = computed(() => normalizeTvCode(code.value) !== null);
const shownCode = computed(() => formatTvCode(normalizeTvCode(code.value) ?? ''));

async function look() {
  if (!validCode.value) return;
  busy.value = 'look';
  problem.value = '';
  try {
    const found = await $fetch<{ device: { name: string; platform: DevicePlatform } }>('/api/account/tv-link', { query: { code: code.value } });
    device.value = found.device;
  } catch (e) {
    problem.value = apiErrorMessage(e, t, 'tv.notFound');
  } finally {
    busy.value = null;
  }
}

async function answer(approve: boolean) {
  busy.value = approve ? 'approve' : 'refuse';
  problem.value = '';
  try {
    await $fetch('/api/account/tv-link', { method: 'POST', body: { code: code.value, approve } });
    done.value = approve ? 'approved' : 'refused';
  } catch (e) {
    problem.value = apiErrorMessage(e, t, 'tv.failed');
  } finally {
    busy.value = null;
  }
}

function reset() {
  code.value = '';
  device.value = null;
  done.value = null;
  problem.value = '';
}

// Opened from the QR code on the TV: the code is already there.
onMounted(() => { if (validCode.value) look(); });
</script>

<style scoped>
.tv-link {
  display: flex;
  justify-content: center;
  padding: 48px 16px;
}

.tv-card {
  box-sizing: border-box;
  width: 440px;
  max-width: 100%;
  padding: 32px;
  border-radius: var(--border-radius-md);
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.tv-title {
  font-size: 20px;
  margin: 0;
}

.tv-text {
  margin: 0;
  color: var(--text-secondary);
  line-height: 1.5;
}

.tv-form {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.tv-code {
  box-sizing: border-box;
  width: 100%;
  font-size: 20px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  text-align: center;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}

.tv-device {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 14px 16px;
  border-radius: var(--border-radius-sm);
  background: var(--bg-elevated, rgba(255, 255, 255, 0.04));
}

.tv-device span {
  color: var(--text-secondary);
  font-size: 13px;
}

.tv-device .tv-device-code {
  white-space: nowrap;
}

.tv-warning {
  margin: 0;
  font-size: 13px;
  color: var(--text-secondary);
}

.tv-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.tv-actions > * {
  flex: 1 1 120px;
}

@media (max-width: 600px) {
  .tv-link {
    padding: 16px 8px;
  }

  .tv-card {
    padding: 20px;
  }
}

.tv-problem {
  margin: 0;
  color: var(--danger, #f87171);
}
</style>
