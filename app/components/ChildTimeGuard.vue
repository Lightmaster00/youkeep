<template>
  <div v-if="blocked" class="child-over" role="alertdialog" aria-modal="true" :aria-label="title" data-testid="child-over">
    <div class="child-over-card">
      <h2>{{ title }}</h2>
      <p>{{ state?.reason === 'hours' ? t('child.closed', { time: opens }) : t('child.daily') }}</p>
      <button type="button" class="btn btn-secondary" @click="logout">{{ t('header.logOut') }}</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import type { ScreenTime } from '#shared/childRules';

// The app side of a child account's screen time: counts what plays, says when
// little is left, and covers the page when it is over. The server refuses the
// files by itself (middleware/childLimits.ts); this stops what already loaded.
const TICK_MS = 1000;
const REPORT_S = 15;
const RECHECK_MS = 60_000;
const SOON_S = 300;

const { t, locale } = useI18n();
const { logout } = useAuth();
const toast = useToast();

const state = ref<ScreenTime | null>(null);
const blocked = computed(() => state.value?.allowed === false);
const title = computed(() => (state.value?.reason === 'hours' ? t('child.closedTitle') : t('child.title')));
const opens = computed(() => {
  const from = state.value?.from ?? 0;
  return new Date(2000, 0, 1, Math.floor(from / 60), from % 60).toLocaleTimeString(locale.value, { hour: 'numeric', minute: '2-digit' });
});

let played = 0;
let lastTick = 0;
let lastAnswer = 0;
let warned = false;
let timer: ReturnType<typeof setInterval> | null = null;

const media = () => [...document.querySelectorAll<HTMLMediaElement>('video, audio')];
const stopAll = () => media().forEach((el) => { if (!el.paused) el.pause(); });

function take(answer: { screenTime: ScreenTime | null } | null) {
  lastAnswer = Date.now();
  if (!answer) return;
  state.value = answer.screenTime;
  const left = answer.screenTime?.remainingSeconds ?? null;
  if (blocked.value) stopAll();
  else if (left !== null && left > SOON_S) warned = false;
  else if (left !== null && !warned) {
    warned = true;
    if (left > SOON_S - 60) toast.info(t('child.soon'), 8000);
  }
}
const check = () => $fetch<{ screenTime: ScreenTime | null }>('/api/account/screen-time').then(take).catch(() => { lastAnswer = Date.now(); });
function report() {
  const seconds = Math.round(played);
  played = 0;
  lastAnswer = Date.now();
  return $fetch<{ screenTime: ScreenTime | null }>('/api/account/screen-time', { method: 'POST', body: { seconds } }).then(take).catch(() => {});
}

function tick() {
  const now = Date.now();
  const elapsed = Math.min(60, (now - lastTick) / 1000);
  lastTick = now;
  if (!blocked.value && media().some((el) => !el.paused && !el.ended)) played += elapsed;
  const left = state.value?.remainingSeconds ?? null;
  const overSoon = left !== null && !blocked.value && left - (now - lastAnswer) / 1000 <= 0;
  if (played >= REPORT_S || (overSoon && played >= 1)) report();
  else if (now - lastAnswer >= RECHECK_MS || (overSoon && now - lastAnswer >= 5000)) check();
}

// Nothing starts behind the message (a lock screen button, the next song).
function onPlay(e: Event) {
  if (blocked.value) (e.target as HTMLMediaElement).pause();
}
function onHide() {
  if (played < 1) return;
  // Outlives the page; the CSRF header is added by plugins/csrf.client.ts.
  window.fetch('/api/account/screen-time', {
    method: 'POST', keepalive: true, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ seconds: Math.round(played) }),
  }).catch(() => {});
  played = 0;
}

onMounted(() => {
  lastTick = Date.now();
  check();
  timer = setInterval(tick, TICK_MS);
  document.addEventListener('play', onPlay, true);
  window.addEventListener('pagehide', onHide);
});
onBeforeUnmount(() => {
  if (timer) clearInterval(timer);
  document.removeEventListener('play', onPlay, true);
  window.removeEventListener('pagehide', onHide);
});
</script>

<style scoped>
.child-over {
  position: fixed;
  inset: 0;
  z-index: 3000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgb(12, 12, 20);
}

.child-over-card {
  max-width: 420px;
  text-align: center;
}

.child-over-card h2 {
  margin: 0 0 12px;
  font-size: 26px;
}

.child-over-card p {
  margin: 0 0 24px;
  color: var(--text-secondary);
  line-height: 1.5;
}
</style>
