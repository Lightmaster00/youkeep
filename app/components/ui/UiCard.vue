<!-- app/components/ui/UiCard.vue -->
<template>
  <div class="ui-card" :class="{ 'ui-card--flat': flat }">
    <slot />
  </div>
</template>

<script setup lang="ts">
withDefaults(defineProps<{ flat?: boolean }>(), { flat: false });
</script>

<style scoped>
.ui-card {
  border-radius: var(--border-radius-lg);
  background: var(--bg-surface);
  cursor: pointer;
}

.ui-card--flat {
  cursor: default;
}
</style>
