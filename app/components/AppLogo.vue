<template>
  <span class="app-logo" :class="`app-logo-${size}`">
    <svg class="app-logo-mark" viewBox="20 6 60 87" aria-hidden="true" focusable="false">
      <path d="M30 6h40a10 10 0 0 1 10 10v70.5c0 5-5.6 7.9-9.7 5L53.5 79.6a6 6 0 0 0-7 0L29.7 91.5c-4.1 2.9-9.7 0-9.7-5V16A10 10 0 0 1 30 6z" fill="currentColor" />
      <path d="M42 29.2v26.6c0 2.3 2.5 3.7 4.5 2.5l21-13.3c1.8-1.2 1.8-3.8 0-5l-21-13.3c-2-1.2-4.5.2-4.5 2.5z" class="app-logo-play" />
    </svg>
    <span v-if="wordmark" class="app-logo-word">YouKeep</span>
  </span>
</template>

<script setup lang="ts">
// The YouKeep mark (a bookmark with a play button) and, optionally, the name.
withDefaults(defineProps<{ size?: 'sm' | 'md' | 'lg'; wordmark?: boolean }>(), { size: 'md', wordmark: true });
</script>

<style scoped>
.app-logo {
  display: inline-flex;
  align-items: center;
  gap: 0.5em;
  font-family: var(--font-title);
  font-weight: 600;
  letter-spacing: -0.035em;
  line-height: 1;
  color: var(--text-primary);
}
.app-logo-sm { font-size: 18px; }
.app-logo-md { font-size: 21px; }
.app-logo-lg { font-size: 34px; }
.app-logo-mark { height: 1.3em; width: auto; flex-shrink: 0; color: var(--accent-primary); }
.app-logo-play { fill: var(--bg-base); }
</style>
