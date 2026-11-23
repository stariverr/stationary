<script setup lang="ts">
const { t } = useI18n();
useHead({ title: () => t("common.media_assets") });
</script>

<template>
    <MediaGrid />
    <MediaLightbox />
</template>
