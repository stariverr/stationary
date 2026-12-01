<script setup lang="ts">
import { provideMediaViewState } from "@/composables/useMediaFilters";

const { t } = useI18n();
useHead({ title: () => t("common.media_assets") });
provideMediaViewState();
</script>

<template>
    <MediaGrid />
    <MediaLightbox />
</template>
