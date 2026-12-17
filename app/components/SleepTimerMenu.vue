<template>
  <span ref="root" class="sleep-timer" @keydown.esc.stop="open = false">
    <button
      type="button"
      class="sleep-timer-btn"
      :class="{ active }"
      :title="label"
      :aria-label="label"
      aria-haspopup="menu"
      :aria-expanded="open ? 'true' : 'false'"
      data-testid="sleep-timer"
      @click.stop="toggle"
    >
      <svg xmlns="http://www.w3.org/2000/svg" :width="size" :height="size" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg>
      <span v-if="remainingMinutes !== null" class="sleep-timer-left" aria-hidden="true">{{ remainingMinutes }}</span>
    </button>
    <div v-if="open" class="sleep-timer-menu" role="menu" :aria-label="t('sleepTimer.title')" :style="{ maxHeight }" data-testid="sleep-timer-menu" @click.stop>
      <p class="sleep-timer-heading">{{ t('sleepTimer.title') }}</p>
      <button v-if="active" type="button" role="menuitem" class="sleep-timer-option" data-testid="sleep-timer-off" @click="pick(cancel)">{{ t('sleepTimer.turnOff') }}</button>
      <button type="button" role="menuitemradio" :aria-checked="atEnd" class="sleep-timer-option" :class="{ active: atEnd }" @click="pick(startAtEnd)">{{ t(`sleepTimer.end.${kind}`) }}</button>
      <button
        v-for="m in SLEEP_MINUTES"
        :key="m"
        type="button"
        role="menuitemradio"
        :aria-checked="minutes === m"
        class="sleep-timer-option"
        :class="{ active: minutes === m }"
        @click="pick(() => start(m))"
      >{{ t('sleepTimer.minutes', { count: m }, m) }}</button>
    </div>
  </span>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { SLEEP_MINUTES, useSleepTimer } from '~/composables/useSleepTimer';

const props = withDefaults(defineProps<{
  /** What "stop at the end" is about here. */
  kind: 'video' | 'track' | 'episode';
  size?: number;
  /** The video player clips its content: the menu must fit in it. */
  maxHeight?: string;
}>(), { size: 16, maxHeight: '320px' });
const emit = defineEmits<{ open: [] }>();

const { t } = useI18n();
const { active, minutes, atEnd, remainingMinutes, start, startAtEnd, cancel } = useSleepTimer();

const label = computed(() => {
  if (atEnd.value) return t('sleepTimer.stopsAtEnd');
  if (remainingMinutes.value !== null) return t('sleepTimer.stopsIn', { count: remainingMinutes.value }, remainingMinutes.value);
  return t('sleepTimer.title');
});

const open = ref(false);
const root = ref<HTMLElement | null>(null);

function toggle() {
  if (!open.value) emit('open');
  open.value = !open.value;
}
function pick(action: () => void) {
  action();
  open.value = false;
}
function onDocumentClick(e: MouseEvent) {
  if (!root.value?.contains(e.target as Node)) open.value = false;
}
onMounted(() => document.addEventListener('click', onDocumentClick, true));
onBeforeUnmount(() => document.removeEventListener('click', onDocumentClick, true));
defineExpose({ close: () => { open.value = false; } });
</script>

<style scoped>
.sleep-timer {
  position: relative;
  display: inline-flex;
  flex-shrink: 0;
}

.sleep-timer-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  padding: 6px;
  border: none;
  background: none;
  color: var(--text-secondary);
  cursor: pointer;
  transition: color 0.2s;
}

.sleep-timer-btn:hover {
  color: var(--text-primary);
}

.sleep-timer-btn.active {
  color: var(--accent-primary-hover);
}

.sleep-timer-left {
  font-size: 11px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.sleep-timer-menu {
  position: absolute;
  right: 0;
  bottom: calc(100% + 8px);
  z-index: 960;
  min-width: 190px;
  overflow-y: auto;
  padding: 6px 0;
  background: rgb(22, 22, 32);
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: var(--border-radius-md);
  box-shadow: var(--shadow-lg);
}

.sleep-timer-heading {
  margin: 0;
  padding: 6px 16px;
  font-size: 12px;
  font-weight: 700;
  color: var(--text-secondary);
}

.sleep-timer-option {
  display: block;
  width: 100%;
  padding: 8px 16px;
  border: none;
  background: none;
  color: var(--text-primary);
  font-size: 13px;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
}

.sleep-timer-option:hover,
.sleep-timer-option:focus-visible {
  background: rgba(139, 92, 246, 0.15);
}

.sleep-timer-option.active {
  color: var(--accent-primary-hover);
  font-weight: 700;
}
</style>
