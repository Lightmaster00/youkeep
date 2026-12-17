<template>
  <div class="chip-picker">
    <div v-if="modelValue.length > 0" class="chip-picker-chips">
      <span v-for="value in modelValue" :key="value" class="chip-picker-chip">
        {{ labelOf(value) }}
        <button type="button" :aria-label="t('smartPlaylist.removeChoice', { name: labelOf(value) })" @click="toggle(value)">&times;</button>
      </span>
    </div>
    <input
      :id="id"
      v-model="filter"
      type="text"
      class="form-input"
      role="combobox"
      aria-autocomplete="list"
      :aria-expanded="open ? 'true' : 'false'"
      :aria-controls="`${id}-list`"
      :placeholder="modelValue.length > 0 ? t('smartPlaylist.addChoice') : placeholder"
      autocomplete="off"
      @focus="open = true"
      @blur="onBlur"
      @keydown.enter.prevent="matches[0] && toggle(matches[0].value)"
      @keydown.esc="onEscape"
    />
    <ul v-if="open && matches.length > 0" :id="`${id}-list`" class="chip-picker-list" role="listbox">
      <!-- mousedown: before the field loses the focus and closes the list -->
      <li v-for="o in matches" :key="o.value" role="option" :aria-selected="false" @mousedown.prevent="toggle(o.value)">{{ o.label }}</li>
    </ul>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';

const props = defineProps<{ id: string; modelValue: string[]; options: { value: string; label: string }[]; placeholder: string }>();
const emit = defineEmits<{ 'update:modelValue': [value: string[]] }>();
const { t } = useI18n();

const MAX_SHOWN = 50;
const filter = ref('');
const open = ref(false);

const labelOf = (value: string) => props.options.find((o) => o.value === value)?.label ?? value;
const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const matches = computed(() => {
  const wanted = plain(filter.value.trim());
  return props.options.filter((o) => !props.modelValue.includes(o.value) && plain(o.label).includes(wanted)).slice(0, MAX_SHOWN);
});

function toggle(value: string) {
  const without = props.modelValue.filter((v) => v !== value);
  emit('update:modelValue', without.length < props.modelValue.length ? without : [...props.modelValue, value]);
  filter.value = '';
}
function onBlur() {
  open.value = false;
  filter.value = '';
}
function onEscape(e: KeyboardEvent) {
  // First closes the list, then (a second press) the dialog around it.
  if (!open.value) return;
  e.stopPropagation();
  open.value = false;
}
</script>

<style scoped>
.chip-picker {
  position: relative;
}

.chip-picker-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 6px;
}

.chip-picker-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 3px 4px 3px 10px;
  border-radius: 999px;
  background: rgba(139, 92, 246, 0.2);
  font-size: 13px;
  overflow-wrap: anywhere;
}

.chip-picker-chip button {
  width: 22px;
  height: 22px;
  flex-shrink: 0;
  border: none;
  border-radius: 50%;
  background: none;
  color: inherit;
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
}

.chip-picker-chip button:hover {
  background: rgba(255, 255, 255, 0.15);
}

.chip-picker-list {
  position: absolute;
  left: 0;
  right: 0;
  top: calc(100% + 4px);
  z-index: 5;
  max-height: 200px;
  margin: 0;
  padding: 4px 0;
  overflow-y: auto;
  list-style: none;
  background: rgb(22, 22, 32);
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: var(--border-radius-md);
  box-shadow: var(--shadow-lg);
}

.chip-picker-list li {
  padding: 8px 14px;
  font-size: 14px;
  cursor: pointer;
}

.chip-picker-list li:hover {
  background: rgba(139, 92, 246, 0.2);
}
</style>
