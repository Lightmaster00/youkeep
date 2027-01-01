<template>
  <label class="sort-select">
    <span class="sort-select__label">{{ t('sort.label') }}</span>
    <select v-model="sort" class="form-input sort-select__input" data-testid="sort-select">
      <option v-if="first" value="">{{ first }}</option>
      <option v-for="key in SORTS[list]" :key="key" :value="key">{{ t(`sort.${SORT_LABELS[key]}`) }}</option>
    </select>
  </label>
</template>

<script setup lang="ts">
import { SORTS, SORT_LABELS, type SortList } from '#shared/mediaSorts';

// The same "Sort by" menu on every list. `first` names an order of the list's
// own (the liked date of Liked songs), whose value is ''.
const { t } = useI18n();
defineProps<{ list: SortList; first?: string }>();
const sort = defineModel<string>({ required: true });
</script>

<style scoped>
.sort-select {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.sort-select__label {
  font-size: 13px;
  color: var(--text-secondary);
  white-space: nowrap;
}
.sort-select__input {
  width: auto;
  min-width: 0;
  max-width: 100%;
}
</style>
