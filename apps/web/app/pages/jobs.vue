<script setup lang="ts">
import { Pause, Play } from "@lucide/vue";
import { onKeyStroke } from "@vueuse/core";
import { toast } from "vue-sonner";
import { Button } from "@/components/ui/button";
import MediaEditorDialog from "@/components/MediaEditorDialog.vue";
import PipelineInspector from "@/components/jobs/PipelineInspector.vue";
import PipelineTable from "@/components/jobs/PipelineTable.vue";
import PageHeader from "@/components/PageHeader.vue";
import { apiErrorMessage } from "@/composables/useApi";
import { useLibraryPipelines, type RetryFailuresOptions } from "@/composables/useLibraryPipelines";
import { pipelineKeys } from "@/queries/keys";
import { useQueryClient } from "@tanstack/vue-query";
import { useActiveLibrary } from "@/queries/libraries";
import type { PipelineName } from "@/types/pipeline";
import { hasWork, subjectKey } from "@/utils/pipelines";

const { t } = useI18n();
useHead({ title: () => t("jobs.nav_title") });
const { activeLibraryId: libraryId, activeLibrary } = useActiveLibrary();

const { query, setPaused, retryFailed } = useLibraryPipelines(libraryId);
useServerPrefetch(query);
const pipelines = computed(() => query.data.value?.pipelines);
const paused = computed(() => query.data.value?.paused ?? false);

const selected = ref<PipelineName | null>(null);
const selectedStatus = computed(() => pipelines.value?.find((status) => status.pipeline === selected.value) ?? null);
watch(libraryId, () => {
    selected.value = null;
});
onKeyStroke("Escape", () => {
    selected.value = null;
});

const toggleSelected = (pipeline: PipelineName) => {
    selected.value = selected.value === pipeline ? null : pipeline;
};

/** One line for the whole library, most pressing first. */
const summary = computed(() => {
    const all = pipelines.value;
    if (!all) return null;
    const remaining = all.reduce((sum, status) => sum + status.queued, 0);
    const failed = all.reduce((sum, status) => sum + status.failed, 0);
    if (paused.value) return { dot: "bg-muted-foreground", text: t("jobs.summary.paused", { count: remaining }) };
    if (all.some(hasWork)) {
        return { dot: "bg-info", text: remaining > 0 ? t("jobs.summary.processing", { count: remaining }) : t("jobs.summary.scanning") };
    }
    if (failed > 0) return { dot: "bg-destructive", text: t("jobs.summary.failed", { count: failed }) };
    return { dot: "bg-muted", text: t("jobs.summary.idle") };
});

const actionFailed = (e: unknown) =>
    toast.error(t("jobs.toast.action_failed"), { description: apiErrorMessage(e, t("common.load_error.hint")) });

const pausing = ref(false);
async function togglePaused() {
    pausing.value = true;
    try {
        await setPaused(!paused.value);
    } catch (e) {
        actionFailed(e);
    } finally {
        pausing.value = false;
    }
}

/** The failed media open in the editor; a fix shows up as the pipeline's failure count changing. */
const editingMediaId = ref<string | null>(null);
const queryClient = useQueryClient();
const refreshFailures = () => {
    void queryClient.invalidateQueries({ queryKey: pipelineKeys.status(libraryId.value) });
    void queryClient.invalidateQueries({ queryKey: pipelineKeys.failures(libraryId.value) });
};

const retryingKey = ref<string | null>(null);
async function retrySelected(options?: RetryFailuresOptions) {
    if (!selected.value || retryingKey.value) return;
    const [subject] = options?.subjects ?? [];
    if (options?.subjects?.length === 1 && subject) retryingKey.value = `item:${subjectKey(subject)}`;
    else if (options?.kind !== undefined) retryingKey.value = `group:${options.kind ?? "__unclassified__"}`;
    else retryingKey.value = "all";

    try {
        toast.success(t("jobs.toast.retried", { count: await retryFailed(selected.value, options) }));
    } catch (e) {
        actionFailed(e);
    } finally {
        retryingKey.value = null;
    }
}
</script>

<template>
    <div class="h-full flex flex-col bg-background overflow-hidden">
        <PageHeader :title="$t('jobs.nav_title')" :subtitle="activeLibrary?.name">
            <template v-if="libraryId">
                <p
                    v-if="summary"
                    role="status"
                    class="hidden sm:flex items-center gap-1.5 mr-1.5 text-xs font-medium text-muted-foreground tabular-nums"
                >
                    <span class="size-1.5 rounded-full" :class="summary.dot" aria-hidden="true" />
                    {{ summary.text }}
                </p>
                <Button
                    variant="outline"
                    size="sm"
                    class="h-8 gap-1.5 px-2.5 text-xs font-semibold text-foreground rounded-lg active:scale-[0.96]"
                    :disabled="pausing || !query.data.value"
                    @click="togglePaused"
                >
                    <component :is="paused ? Play : Pause" class="size-3.5" />
                    {{ paused ? $t("jobs.actions.resume") : $t("jobs.actions.pause") }}
                </Button>
            </template>
        </PageHeader>

        <div
            v-if="paused"
            role="status"
            class="shrink-0 px-4 md:px-6 py-2 border-b border-warning/20 bg-warning/6 text-xs font-medium text-warning"
        >
            {{ $t("jobs.paused_notice") }}
        </div>

        <div v-if="libraryId" class="flex-1 min-h-0 flex">
            <div class="flex-1 min-w-0 overflow-y-auto">
                <p v-if="query.isError.value && !pipelines" class="px-4 md:px-6 py-6 text-xs text-destructive">
                    {{ $t("jobs.load_error") }}
                </p>
                <PipelineTable v-else :pipelines="pipelines" :paused="paused" :selected="selected" @select="toggleSelected" />
            </div>

            <div v-if="selectedStatus" class="fixed inset-0 z-30 bg-black/10 backdrop-blur-xs md:hidden" @click="selected = null" />
            <Transition name="side-panel">
                <aside
                    v-if="selectedStatus"
                    class="fixed inset-y-0 right-0 z-40 w-full sm:w-[440px] shadow-2xl md:relative md:inset-auto md:z-auto md:w-[440px] lg:w-[480px] md:shadow-none shrink-0 border-l"
                >
                    <PipelineInspector
                        :library-id="libraryId"
                        :status="selectedStatus"
                        :paused="paused"
                        :retrying-key="retryingKey"
                        @close="selected = null"
                        @retry="retrySelected"
                        @edit="editingMediaId = $event"
                    />
                </aside>
            </Transition>
        </div>

        <MediaEditorDialog
            :open="editingMediaId !== null"
            :media-list="editingMediaId ? [{ id: editingMediaId }] : []"
            :initial-media-id="editingMediaId"
            @update:open="!$event && (editingMediaId = null)"
            @changed="refreshFailures"
        />
    </div>
</template>

<style scoped>
.side-panel-enter-active,
.side-panel-leave-active {
    transition:
        transform 0.25s cubic-bezier(0.16, 1, 0.3, 1),
        opacity 0.25s ease;
}
.side-panel-enter-from,
.side-panel-leave-to {
    transform: translateX(100%);
    opacity: 0;
}
@media (prefers-reduced-motion: reduce) {
    .side-panel-enter-active,
    .side-panel-leave-active {
        transition: none;
    }
}
</style>
