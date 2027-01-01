<template>
  <div class="view-switch" role="group" :aria-label="label">
    <button
      v-for="option in options"
      :key="option.id"
      type="button"
      class="view-switch__option"
      :aria-pressed="view === option.id"
      :data-testid="`view-${option.id}`"
      @click="view = option.id"
    >{{ option.label }}</button>
  </div>
</template>

<script setup lang="ts">
// Which list a library page shows (artists, albums or songs; shows or episodes).
defineProps<{ options: Array<{ id: string; label: string }>; label: string }>();
const view = defineModel<string>({ required: true });
</script>

<style scoped>
.view-switch {
  display: inline-flex;
  gap: 2px;
  padding: 3px;
  border-radius: 999px;
  background: var(--bg-surface);
}
.view-switch__option {
  padding: 7px 16px;
  border: 0;
  border-radius: 999px;
  background: none;
  color: var(--text-secondary);
  font: inherit;
  font-size: 14px;
  cursor: pointer;
}
.view-switch__option:hover { color: var(--text-primary); }
.view-switch__option[aria-pressed="true"] {
  background: var(--text-primary);
  color: var(--on-accent);
}
.view-switch__option:focus-visible {
  outline: 2px solid var(--accent-primary);
  outline-offset: 2px;
}
@media (max-width: 480px) {
  .view-switch__option { padding: 7px 12px; }
}
</style>
