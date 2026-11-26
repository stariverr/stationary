<script setup lang="ts">
import { Sidebar } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import { useAppLayout } from "@/composables/useAppLayout";
import { cn } from "@/lib/utils";

/**
 * The `h-14` bar at the top of every workspace page: the title on the left, search and the
 * primary action (the default slot) on the right. On a narrow screen the title truncates and the
 * actions keep their size.
 */
const { title, count, subtitle } = defineProps<{
    title: string;
    /** Number of items on the page, shown beside the title. */
    count?: number;
    /** Context under the title, such as the library the page shows. */
    subtitle?: string;
}>();

const { toggleSidebar, isSidebarCollapsed } = useAppLayout();
</script>

<template>
    <header
        class="flex min-h-14 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b bg-background px-4 py-2 md:h-14 md:flex-nowrap md:px-6 md:py-0"
    >
        <div class="flex min-w-0 max-w-full items-center gap-2">
            <Button
                variant="ghost"
                size="icon"
                :class="cn('-ml-2 size-10 shrink-0 text-muted-foreground md:-ml-1 md:size-8', !isSidebarCollapsed && 'md:hidden')"
                :title="$t('common.toggle_sidebar')"
                :aria-label="$t('common.toggle_sidebar')"
                @click="toggleSidebar"
            >
                <Sidebar class="size-4.5" />
            </Button>

            <div class="min-w-0">
                <h1 class="flex items-center gap-2 text-sm font-semibold">
                    <span class="truncate" :title="title">{{ title }}</span>
                    <span
                        v-if="count !== undefined"
                        class="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground tabular-nums"
                    >
                        {{ count }}
                    </span>
                </h1>
                <p v-if="subtitle" class="mt-0.5 truncate text-xs text-muted-foreground" :title="subtitle">{{ subtitle }}</p>
            </div>
        </div>

        <div class="ml-auto flex min-w-0 max-w-full flex-auto items-center justify-end gap-2 md:flex-1">
            <slot />
        </div>
    </header>
</template>
