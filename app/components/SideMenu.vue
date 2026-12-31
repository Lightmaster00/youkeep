<template>
  <nav class="side-menu" :aria-label="t(group.labelKey)">
    <NuxtLink
      v-for="link in group.links"
      :key="link.to"
      :to="link.to"
      class="side-link"
      :class="{ active: route.path === link.to }"
      :aria-current="route.path === link.to ? 'page' : undefined"
    >
      <i class="side-icon" aria-hidden="true" v-html="link.icon"></i>
      {{ t(link.labelKey) }}
    </NuxtLink>
  </nav>
</template>

<script setup lang="ts">
import type { SidebarGroup } from '~/utils/sidebarGroups';

// The pages of the open space, down the left side on a computer. On a smaller
// screen, SpaceLinks shows them as one line above the page.
const { t } = useI18n();
const route = useRoute();
defineProps<{ group: SidebarGroup }>();
</script>

<style scoped>
.side-menu {
  flex: 0 0 var(--side-menu-width);
  padding: 8px 12px 24px calc(var(--page-gutter) - 12px);
  overflow-y: auto;
  scrollbar-width: none;
}
.side-link {
  display: flex;
  align-items: center;
  gap: 13px;
  height: 44px;
  margin-bottom: 2px;
  padding: 0 12px;
  border-radius: 12px;
  font-size: 15px;
  font-weight: 500;
  white-space: nowrap;
  color: var(--text-secondary);
  transition: background-color var(--duration-base) var(--ease-standard), color var(--duration-base) var(--ease-standard);
}
.side-link:hover { color: var(--text-primary); background: var(--bg-surface); }
.side-link.active { color: var(--text-primary); background: var(--bg-elevated-1); }
.side-link.active .side-icon { color: var(--accent-primary); }
.side-link:focus-visible { outline: 2px solid var(--accent-primary); outline-offset: -2px; }
.side-icon { display: inline-flex; flex-shrink: 0; }
@media (max-width: 1000px) { .side-menu { display: none; } }
</style>
