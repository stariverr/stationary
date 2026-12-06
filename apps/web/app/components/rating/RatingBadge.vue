<script setup lang="ts">
import { Star } from "@lucide/vue";
import { cn } from "@/lib/utils";

/** Marks a rated card or thumbnail; nothing renders until the item is rated. */
const props = defineProps<{ rating: number | null | undefined; class?: string }>();
const { t } = useI18n();
</script>

<template>
    <span
        v-if="props.rating"
        :class="
            cn(
                'inline-flex h-5 items-center gap-0.5 rounded-full bg-black/60 px-1.5 text-xs font-semibold tabular-nums text-white backdrop-blur-sm',
                props.class,
            )
        "
        :title="t('rating.rated', props.rating)"
    >
        <Star class="size-3 fill-current" aria-hidden="true" />
        <span aria-hidden="true">{{ props.rating }}</span>
        <span class="sr-only">{{ t("rating.rated", props.rating) }}</span>
    </span>
</template>
