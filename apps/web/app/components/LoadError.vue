<script setup lang="ts">
import { AlertCircle, RotateCcw } from "@lucide/vue";
import { Button } from "@/components/ui/button";

/** The error state of a view whose data failed to load: what failed, and a retry. */
defineProps<{
    /** What failed, e.g. "Couldn't load tags." */
    message: string;
}>();

const emit = defineEmits<{ retry: [] }>();
</script>

<template>
    <div role="alert" class="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center">
        <AlertCircle class="size-6 text-destructive" aria-hidden="true" />
        <div class="space-y-1">
            <p class="text-sm font-semibold text-foreground">{{ message }}</p>
            <p class="text-xs text-muted-foreground">{{ $t("common.load_error.hint") }}</p>
        </div>
        <Button variant="outline" size="sm" @click="emit('retry')">
            <RotateCcw aria-hidden="true" />
            {{ $t("common.load_error.try_again") }}
        </Button>
    </div>
</template>
