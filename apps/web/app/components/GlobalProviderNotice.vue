<script setup lang="ts">
import { TriangleAlert, X } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import { usePipelineStatusQuery } from "@/composables/useLibraryPipelines";
import { useActiveLibrary } from "@/queries/libraries";

/** Every open tab polls this on every page, so it stays far slower than the jobs page, which shows the same numbers itself. */
const POLL_INTERVAL_MS = 60_000;
/** Shorter waits are normal rate limiting during a backfill; a provider that keeps failing soon stays blocked for longer. */
const MIN_BLOCKED_SECONDS = 120;

const route = useRoute();
const { activeLibraryId: libraryId } = useActiveLibrary();
const onJobsPage = computed(() => route.path.startsWith("/jobs"));

const statusQuery = usePipelineStatusQuery(libraryId, {
    enabled: computed(() => !onJobsPage.value),
    refetchInterval: POLL_INTERVAL_MS,
    retry: false,
    select: (data) => Math.max(0, ...data.pipelines.map((status) => status.blocked_seconds)),
});
const blockedSeconds = statusQuery.data;
useServerPrefetch(statusQuery);

const isBlocked = computed(() => (blockedSeconds.value ?? 0) >= MIN_BLOCKED_SECONDS);
const dismissed = ref(false);

// A dismissed notice stays away until the block it was about is over.
watch(isBlocked, (blocked) => {
    if (!blocked) dismissed.value = false;
});
</script>

<template>
    <div
        v-if="isBlocked && !dismissed && !onJobsPage"
        role="status"
        class="shrink-0 flex items-center gap-2 border-b border-warning/24 bg-warning/10 px-4 md:px-6 py-2 text-xs font-medium text-warning"
    >
        <TriangleAlert class="size-3.5 shrink-0" />
        <span class="flex-1 min-w-0">
            {{ $t("jobs.provider_blocked.message", { minutes: Math.ceil((blockedSeconds ?? 0) / 60) }) }}
        </span>
        <NuxtLink
            to="/jobs"
            class="shrink-0 rounded-sm font-semibold underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
            {{ $t("jobs.provider_blocked.view") }}
        </NuxtLink>
        <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            class="-my-1.5 -mr-1.5 shrink-0 text-warning hover:bg-warning/15 hover:text-foreground cursor-pointer"
            :aria-label="$t('jobs.provider_blocked.dismiss')"
            @click="dismissed = true"
        >
            <X class="size-3.5" />
        </Button>
    </div>
</template>
