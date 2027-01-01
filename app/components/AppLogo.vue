<template>
  <span class="app-logo" :class="`app-logo-${size}`">
    <svg class="app-logo-mark" viewBox="13 8 80 82" aria-hidden="true" focusable="false">
      <path d="M19 8h18a6 6 0 0 1 6 6v2a6 6 0 0 1 -6 6h-18a6 6 0 0 1 -6 -6v-2a6 6 0 0 1 6 -6zM19 25h44a6 6 0 0 1 6 6v2a6 6 0 0 1 -6 6h-44a6 6 0 0 1 -6 -6v-2a6 6 0 0 1 6 -6zM19 42h68a6 6 0 0 1 6 6v2a6 6 0 0 1 -6 6h-68a6 6 0 0 1 -6 -6v-2a6 6 0 0 1 6 -6zM19 59h44a6 6 0 0 1 6 6v2a6 6 0 0 1 -6 6h-44a6 6 0 0 1 -6 -6v-2a6 6 0 0 1 6 -6zM19 76h18a6 6 0 0 1 6 6v2a6 6 0 0 1 -6 6h-18a6 6 0 0 1 -6 -6v-2a6 6 0 0 1 6 -6z" fill="currentColor" />
    </svg>
    <span v-if="wordmark" class="app-logo-word">YouKeep</span>
  </span>
</template>

<script setup lang="ts">
// The YouKeep mark (five bars, piled up into a play triangle) and, optionally, the name.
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
.app-logo-mark { height: 1.1em; width: auto; flex-shrink: 0; color: var(--accent-primary); }
</style>
