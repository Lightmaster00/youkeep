<template>
  <div class="tv-link">
    <div class="tv-card glass-panel">
      <h1 class="tv-title">{{ t('tv.title') }}</h1>
      <p class="tv-text">{{ t('tv.intro') }}</p>
      <h2 v-if="!shownCode" class="tv-subtitle">{{ t('tv.connectTitle') }}</h2>
      <ol class="tv-steps">
        <li>{{ t('tv.step1') }}</li>
        <li>{{ t('tv.step2') }}</li>
        <li>{{ t('tv.step3') }}</li>
      </ol>

      <!-- Opened from the TV's QR code with the phone's camera: straight to the app. -->
      <template v-if="shownCode">
        <div class="tv-device" data-testid="tv-device">
          <span>{{ t('tv.codeShown') }}</span>
          <strong class="tv-device-code" data-testid="tv-code-shown">{{ shownCode }}</strong>
        </div>
        <a class="btn btn-primary tv-open" :href="appLink" data-testid="tv-open-app">{{ t('tv.openApp') }}</a>
      </template>
    </div>

    <!-- The TV apps themselves, carried by this server (not shown when the TV's QR code led here). -->
    <section v-if="!shownCode && tvApps" class="tv-card glass-panel" data-testid="tv-install">
      <h2 class="tv-title">{{ t('tv.installTitle') }}</h2>
      <p class="tv-text">{{ t('tv.installIntro') }}</p>
      <template v-if="tvApps.apps.length">
        <div v-for="app in tvApps.apps" :key="app.platform" class="tv-app" :data-testid="`tv-app-${app.platform}`">
          <h3 class="tv-app-name">{{ t(`tv.${app.platform}`) }}</h3>
          <p class="tv-text">{{ app.platform === 'samsung' ? t('tv.samsungHow') : t('tv.lgHow') }}</p>
          <a class="btn btn-secondary tv-download" :href="`/api/tv-apps/${app.file}`" :download="app.file">
            {{ t('tv.download', { size: formatSize(app.size) }) }}
          </a>
        </div>
        <p v-if="tvApps.version" class="tv-version">{{ t('tv.version', { version: tvApps.version }) }}</p>
      </template>
      <p v-else class="tv-text" data-testid="tv-not-offered">
        <a :href="RELEASE_URL" target="_blank" rel="noopener">{{ t('tv.notOffered') }}</a>
      </p>
      <a class="tv-guide" :href="GUIDE_URL" target="_blank" rel="noopener">{{ t('tv.guide') }}</a>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { formatTvCode, normalizeTvCode, tvAppLink } from '../../shared/mobileApi';

/*
 * TVs connect with the YouKeep app on a phone, not with the site: the TV apps
 * are free, the mobile app is what connects them. This page, where the TV's
 * QR code leads, explains it and opens the app on the code.
 */
const { t, locale } = useI18n();
const route = useRoute();
const requestUrl = useRequestURL();
useHead(() => ({ title: `${t('tv.title')} · YouKeep` }));

const normalized = computed(() => normalizeTvCode(typeof route.query.code === 'string' ? route.query.code : ''));
const shownCode = computed(() => (normalized.value ? formatTvCode(normalized.value) : ''));
const appLink = computed(() => tvAppLink(requestUrl.origin, shownCode.value));

const GUIDE_URL = 'https://github.com/Lightmaster00/youkeep/blob/main/docs/TV_APPS.md';
const RELEASE_URL = 'https://github.com/Lightmaster00/youkeep/releases/tag/tv-apps';
interface TvApps { version: string | null; apps: { platform: 'samsung' | 'lg'; file: string; size: number }[] }
// Signed out on a server that requires an account: the section is just left out.
const { data: tvApps } = await useAsyncData('tv-apps', () => $fetch<TvApps>('/api/tv-apps').catch(() => null));
const formatSize = (bytes: number) => new Intl.NumberFormat(locale.value, { style: 'unit', unit: 'kilobyte', maximumFractionDigits: 0 }).format(Math.max(1, Math.round(bytes / 1024)));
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

.tv-link {
  flex-direction: column;
  align-items: center;
  gap: 20px;
}

.tv-subtitle,
.tv-app-name {
  font-size: 15px;
  margin: 4px 0 0;
}

.tv-app {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 12px;
  border-top: 1px solid var(--border-color);
}

.tv-download {
  align-self: flex-start;
}

.tv-version {
  margin: 0;
  font-size: 13px;
  color: var(--text-muted);
}

.tv-guide {
  color: var(--accent-primary);
  font-weight: 500;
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

.tv-steps {
  margin: 0;
  padding-left: 22px;
  color: var(--text-secondary);
  line-height: 1.6;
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
  font-size: 20px;
  letter-spacing: 0.08em;
  color: var(--text-primary);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}

.tv-open {
  text-align: center;
  text-decoration: none;
}

@media (max-width: 600px) {
  .tv-link {
    padding: 16px 8px;
  }

  .tv-card {
    padding: 20px;
  }
}

</style>
