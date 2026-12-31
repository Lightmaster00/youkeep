<template>
  <div class="language-chips" role="group" :aria-label="t('podcasts.discover.filterLanguage')">
    <button
      type="button"
      class="language-chip"
      :class="{ active: !modelValue }"
      :aria-pressed="!modelValue"
      @click="emit('update:modelValue', '')"
    >{{ t('podcasts.discover.allLanguages') }}</button>
    <button
      v-for="l in languages"
      :key="l.language"
      type="button"
      class="language-chip"
      :class="{ active: modelValue === l.language }"
      :aria-pressed="modelValue === l.language"
      :title="l.language"
      @click="emit('update:modelValue', l.language)"
    >{{ languageName(l.language, locale) }} <span class="language-chip-count">{{ l.showCount }}</span></button>
  </div>
</template>

<script setup lang="ts">
import { languageName } from '~/utils/languageName';
// Language filter chips of the Podcasts Discover page. "All" (empty value)
// clears the filter.
const { t, locale } = useI18n();
defineProps<{ languages: Array<{ language: string; showCount: number }>; modelValue: string }>();
const emit = defineEmits<{ 'update:modelValue': [value: string] }>();
</script>

<style scoped>
.language-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.language-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  padding: 6px 12px;
  border: 1px solid var(--border-color);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.05);
  color: var(--text-primary);
  font-size: 13px;
  cursor: pointer;
  overflow-wrap: anywhere;
}

.language-chip:hover {
  border-color: rgba(255, 255, 255, 0.275);
}

.language-chip.active {
  border-color: var(--accent-primary);
  background: rgba(255, 255, 255, 0.138);
}

.language-chip-count {
  color: var(--text-secondary);
  font-size: 12px;
}
</style>
