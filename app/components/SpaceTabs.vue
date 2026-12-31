<template>
  <nav class="space-tabs" :aria-label="t('nav.main')">
    <NuxtLink
      v-for="group in groups"
      :key="group.id"
      :to="group.links[0]!.to"
      class="space-tab"
      :class="{ 'is-active': group.id === activeSpaceId, 'is-off': !group.enabled }"
      :aria-current="group.id === activeSpaceId ? 'true' : undefined"
      :aria-label="group.enabled ? undefined : t('nav.groupOff', { name: t(tabKey(group)) })"
      :data-space="group.id"
    >
      <i class="space-tab-icon" aria-hidden="true" v-html="group.icon"></i>
      <span class="space-tab-label">{{ t(tabKey(group)) }}</span>
      <span v-if="!group.enabled" class="space-tab-off">{{ t('nav.off') }}</span>
    </NuxtLink>
  </nav>
</template>

<script setup lang="ts">
import type { SidebarGroup } from '~/utils/sidebarGroups';

// The three spaces (Watch, Listen, Podcasts): in the header on a computer, in
// a bar at the bottom of the screen on a phone. Each one opens its first page.
const { t } = useI18n();
defineProps<{ groups: SidebarGroup[]; activeSpaceId: string }>();

const TAB_KEYS: Record<string, string> = { video: 'nav.watch', music: 'nav.listen' };
const tabKey = (group: SidebarGroup) => TAB_KEYS[group.id] ?? group.labelKey;
</script>

<style scoped>
.space-tabs {
  display: flex;
  gap: 2px;
  padding: 4px;
  border-radius: 24px;
  background: var(--bg-elevated-1);
}

.space-tab {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 38px;
  padding: 0 18px;
  border-radius: 19px;
  font-size: 15px;
  font-weight: 500;
  white-space: nowrap;
  color: var(--text-secondary);
  transition: background-color var(--duration-base) var(--ease-standard), color var(--duration-base) var(--ease-standard);
}

.space-tab:hover { color: var(--text-primary); }
.space-tab:focus-visible { outline: 2px solid var(--accent-primary); outline-offset: 2px; }
.space-tab.is-active { background: var(--text-primary); color: var(--bg-base); }
.space-tab.is-off { opacity: 0.55; }
.space-tab-off { font-size: 12px; }
.space-tab-icon { display: none; flex-shrink: 0; }

@media (max-width: 768px) {
  .space-tabs {
    position: fixed;
    left: 50%;
    bottom: calc(12px + env(safe-area-inset-bottom, 0px));
    transform: translateX(-50%);
    z-index: 890;
    padding: 5px;
    border-radius: 29px;
    box-shadow: 0 12px 36px rgba(0, 0, 0, 0.6);
  }
  .space-tab { height: 46px; padding: 0 16px; border-radius: 23px; }
  .space-tab-icon { display: inline-flex; }
  /* Icons only, except the open space; the name stays for screen readers. */
  .space-tab:not(.is-active) .space-tab-label {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
  .space-tab-off { display: none; }
}
</style>
