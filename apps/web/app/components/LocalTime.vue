<script setup lang="ts">
import { useMounted } from "@vueuse/core";
import { formatTemporalDateTime } from "@/utils/temporal";

/**
 * A timestamp in the viewer's time zone and locale. The server stays in UTC and never converts times, so it renders
 * the bare element and the hydrating browser matches it; the text fills in once mounted.
 */
const props = defineProps<{
    /** An ISO 8601 instant. */
    value: string | null | undefined;
    options?: Intl.DateTimeFormatOptions;
}>();

const { locale } = useI18n();
const mounted = useMounted();
const text = computed(() => (mounted.value ? formatTemporalDateTime(props.value, locale.value, props.options) : ""));
</script>

<template>
    <time :datetime="value || undefined">{{ text }}</time>
</template>
