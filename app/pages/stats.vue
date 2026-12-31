<template>
  <div class="stats-page" data-testid="stats-page">
    <header class="stats-header">
      <div>
        <h1 class="page-title">{{ t('stats.title') }}</h1>
        <p class="page-subtitle">{{ t('stats.subtitle') }}</p>
      </div>
      <div class="stats-periods" role="group" :aria-label="t('stats.period')">
        <button
          v-for="p in PERIODS"
          :key="p"
          type="button"
          class="period-btn"
          :class="{ active: period === p }"
          :aria-pressed="period === p ? 'true' : 'false'"
          :data-testid="`stats-period-${p}`"
          @click="period = p"
        >{{ t(`stats.periods.${p}`) }}</button>
      </div>
    </header>

    <div v-if="pending && !stats" class="loading-state">
      <div class="spinner"></div>
      <p>{{ t('common.loading') }}</p>
    </div>

    <template v-else-if="stats">
      <section class="stats-totals">
        <div v-if="isEnabled('video')" class="total-card glass-panel">
          <span class="total-value">{{ duration(stats.videos.seconds) }}</span>
          <span class="total-label">{{ t('stats.videoTime', { count: stats.videos.watched }, stats.videos.watched) }}</span>
        </div>
        <div v-if="isEnabled('music')" class="total-card glass-panel">
          <span class="total-value">{{ duration(stats.music.seconds) }}</span>
          <span class="total-label">{{ t('stats.musicTime', { count: stats.music.plays }, stats.music.plays) }}</span>
        </div>
        <div v-if="isEnabled('podcasts')" class="total-card glass-panel">
          <span class="total-value">{{ duration(stats.podcasts.seconds) }}</span>
          <span class="total-label">{{ t('stats.podcastTime', { count: stats.podcasts.episodes, finished: stats.podcasts.finished }, stats.podcasts.episodes) }}</span>
        </div>
      </section>

      <p v-if="nothing" class="stats-empty">{{ t('stats.empty') }}</p>

      <section v-else class="stats-tops">
        <div v-if="isEnabled('video') && stats.videos.topChannels.length" class="top-card glass-panel">
          <h2>{{ t('stats.topChannels') }}</h2>
          <ol>
            <li v-for="c in stats.videos.topChannels" :key="c.id">
              <NuxtLink :to="{ path: '/channels', query: { channelId: c.id } }">{{ c.title }}</NuxtLink>
              <span>{{ duration(c.seconds) }}</span>
            </li>
          </ol>
        </div>
        <div v-if="isEnabled('music') && stats.music.topArtists.length" class="top-card glass-panel">
          <h2>{{ t('stats.topArtists') }}</h2>
          <ol>
            <li v-for="a in stats.music.topArtists" :key="a.id">
              <NuxtLink :to="{ path: '/music', query: { artistId: a.id } }">{{ a.name }}</NuxtLink>
              <span>{{ t('stats.plays', { count: a.plays }, a.plays) }}</span>
            </li>
          </ol>
        </div>
        <div v-if="isEnabled('music') && stats.music.topTracks.length" class="top-card glass-panel">
          <h2>{{ t('stats.topTracks') }}</h2>
          <ol>
            <li v-for="tr in stats.music.topTracks" :key="tr.id">
              <span class="top-name">{{ tr.title }}</span>
              <span>{{ t('stats.plays', { count: tr.plays }, tr.plays) }}</span>
            </li>
          </ol>
        </div>
        <div v-if="isEnabled('podcasts') && stats.podcasts.topShows.length" class="top-card glass-panel">
          <h2>{{ t('stats.topShows') }}</h2>
          <ol>
            <li v-for="s in stats.podcasts.topShows" :key="s.id">
              <NuxtLink :to="{ path: '/podcasts', query: { showId: s.id } }">{{ s.title }}</NuxtLink>
              <span>{{ t('stats.episodes', { count: s.episodes }, s.episodes) }}</span>
            </li>
          </ol>
        </div>
      </section>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';

const PERIODS = ['7', '30', '365', 'all'] as const;
type Period = typeof PERIODS[number];

interface Stats {
  period: Period;
  videos: { watched: number; seconds: number; topChannels: { id: string; title: string; videos: number; seconds: number }[] };
  music: { plays: number; tracks: number; seconds: number; topArtists: { id: string; name: string; plays: number }[]; topTracks: { id: string; title: string; plays: number }[] };
  podcasts: { episodes: number; finished: number; seconds: number; topShows: { id: string; title: string; episodes: number }[] };
}

const { t } = useI18n();
const { isEnabled } = useModules();
useHead(() => ({ title: `${t('stats.title')} · YouKeep` }));

const period = ref<Period>('30');
const { data, pending } = await useFetch<Stats>('/api/account/stats' as string, { query: { period }, watch: [period] });
const stats = computed(() => data.value ?? null);

const nothing = computed(() => {
  const s = stats.value;
  return !!s && s.videos.watched === 0 && s.music.plays === 0 && s.podcasts.episodes === 0;
});

function duration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds / 60));
  const h = Math.floor(total / 60);
  const m = total % 60;
  return h ? t('stats.hoursMinutes', { h, m }) : t('stats.minutes', { m });
}
</script>

<style scoped>
.stats-page { padding-bottom: 48px; }
.stats-header { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 16px; margin-bottom: 24px; }
.stats-periods { display: flex; gap: 6px; flex-wrap: wrap; }
.period-btn {
  border: 1px solid var(--border-color, rgba(255, 255, 255, 0.12));
  background: transparent; color: var(--text-secondary); border-radius: 999px;
  padding: 6px 14px; cursor: pointer; font-size: 0.85rem;
}
.period-btn.active { background: var(--text-primary); border-color: var(--text-primary); color: var(--bg-base); }
.stats-totals { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr)); gap: 16px; margin-bottom: 24px; }
.total-card { display: flex; flex-direction: column; gap: 6px; padding: 20px; border-radius: 16px; }
.total-value { font-size: 1.8rem; font-weight: 700; }
.total-label { color: var(--text-secondary); font-size: 0.9rem; }
.stats-tops { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(280px, 100%), 1fr)); gap: 16px; }
.top-card { padding: 20px; border-radius: 16px; }
.top-card h2 { font-size: 1rem; margin: 0 0 12px; }
.top-card ol { margin: 0; padding-left: 20px; display: flex; flex-direction: column; gap: 8px; }
.top-card li { display: list-item; }
.top-card li > :last-child { float: right; color: var(--text-secondary); font-size: 0.85rem; margin-left: 12px; }
.top-name { color: var(--text-primary); }
.stats-empty { color: var(--text-secondary); }
</style>
