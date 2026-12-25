<script setup lang="ts">
const { t } = useI18n();
definePageMeta({
  middleware: [
    function () {
      return navigateTo('/settings?tab=downloads');
    }
  ]
});
</script>

<template>
  <div class="redirecting-container">
    <p>{{ t('admin.redirecting') }}</p>
  </div>
</template>

<style scoped>
.redirecting-container {
  display: flex;
  justify-content: center;
  align-items: center;
  min-height: 50vh;
  color: var(--text-secondary);
}
</style>
