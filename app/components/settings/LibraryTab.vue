<template>
  <div class="tab-pane library-tab">
    <div class="downloads-header-panel glass-panel">
      <div class="header-text">
        <h2>{{ t('admin.library') }}</h2>
        <p>{{ t('admin.chooseWhatYoukeepFollowsNewVideos') }}</p>
      </div>
    </div>

    <LibrarySourceSection
      v-for="kind in LIBRARY_SECTIONS"
      :key="kind"
      :config="LIBRARY_SOURCES[kind]"
      :open="openSection === null || openSection === kind"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, watch, nextTick, onMounted } from 'vue';
import LibrarySourceSection from '~/components/settings/LibrarySourceSection.vue';
import { LIBRARY_SOURCES } from '~/utils/librarySources';
import { LIBRARY_SECTIONS, type LibrarySection } from '~/utils/settingsTabs';

const { t } = useI18n();
const props = defineProps<{ section: LibrarySection | null }>();

const openSection = ref<LibrarySection | null>(props.section);

function scrollToSection(section: LibrarySection | null) {
  if (!section) return;
  nextTick(() => {
    document.getElementById(`library-${section}`)?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  });
}

watch(() => props.section, (section) => {
  openSection.value = section;
  scrollToSection(section);
});

onMounted(() => scrollToSection(props.section));
</script>
