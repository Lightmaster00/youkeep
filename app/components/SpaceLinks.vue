<template>
  <nav class="space-links" :aria-label="t(group.labelKey)">
    <NuxtLink
      v-for="link in group.links"
      :key="link.to"
      :to="link.to"
      class="space-link"
      :class="{ active: route.path === link.to }"
      :aria-current="route.path === link.to ? 'page' : undefined"
    >{{ t(link.labelKey) }}</NuxtLink>
  </nav>
</template>

<script setup lang="ts">
import type { SidebarGroup } from '~/utils/sidebarGroups';

// The pages of the open space, as one line of text links above the page.
const { t } = useI18n();
const route = useRoute();
defineProps<{ group: SidebarGroup }>();
</script>

<style scoped>
.space-links {
  position: relative;
  z-index: 1;
  display: flex;
  flex-shrink: 0;
  gap: 4px;
  height: var(--space-links-height);
  margin: 0 -10px;
  align-items: flex-start;
  overflow-x: auto;
  scrollbar-width: none;
}
.space-links::-webkit-scrollbar { display: none; }

.space-link {
  flex-shrink: 0;
  padding: 7px 10px;
  border-radius: 10px;
  font-size: 15px;
  font-weight: 500;
  color: var(--text-secondary);
  transition: color var(--duration-base) var(--ease-standard);
}
.space-link:hover { color: var(--text-primary); }
.space-link.active { color: var(--text-primary); }
.space-link:focus-visible { outline: 2px solid var(--accent-primary); outline-offset: -2px; }
</style>
