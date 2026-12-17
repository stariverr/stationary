<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ExternalLink, Loader2, Pencil, RotateCcw, Settings, TriangleAlert, X } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import TechnicalErrorToggle from "@/components/TechnicalErrorToggle.vue";
import { fetchPipelineFailureGroupPage, usePipelineFailures, type RetryFailuresOptions } from "@/composables/useLibraryPipelines";
import type { PipelineFailure, PipelineFailureGroup, PipelineStatus } from "@/types/pipeline";
import { PIPELINE_STATE_DOT, formatWait, hasWork, pipelineState, subjectKey, waitingCount } from "@/utils/pipelines";
import type { SourceErrorKind } from "@/types/post";
import { aiSuggestedAction, suggestedAction } from "@/utils/source-errors";
import { formatTemporalRelative } from "@/utils/temporal";

const props = defineProps<{
    libraryId: string;
    status: PipelineStatus;
    paused: boolean;
    /** Active retry target key: `all`, `group:<kind>`, `item:<subject_kind>:<subject_id>`, or null. */
    retryingKey: string | null;
}>();

const emit = defineEmits<{
    close: [];
    /** Queue failures of this pipeline again (all retryable, one group, or one item). */
    retry: [options?: RetryFailuresOptions];
    /** Open a failed media in the editor. */
    edit: [mediaId: string];
}>();

const { locale, t, te } = useI18n();

const state = computed(() => pipelineState(props.status, props.paused));
const failures = usePipelineFailures(
    computed(() => props.libraryId),
    computed(() => props.status.pipeline),
    computed(() => props.status.failed),
);

const extraByGroup = ref<Record<string, PipelineFailure[]>>({});
const loadingMoreGroup = ref<string | null>(null);
const loadMoreErrorGroup = ref<string | null>(null);

watch(
    () => [props.libraryId, props.status.pipeline, props.status.failed, failures.dataUpdatedAt.value],
    () => {
        extraByGroup.value = {};
        loadingMoreGroup.value = null;
        loadMoreErrorGroup.value = null;
    },
);

const groupStorageKey = (kind: string | null) => kind ?? "__unclassified__";

const mergedItems = (group: PipelineFailureGroup): PipelineFailure[] => {
    const extra = extraByGroup.value[groupStorageKey(group.kind)] ?? [];
    if (extra.length === 0) return group.items;
    const seen = new Set(group.items.map(subjectKey));
    return [...group.items, ...extra.filter((item) => !seen.has(subjectKey(item)))];
};

const loadMore = async (group: PipelineFailureGroup) => {
    const key = groupStorageKey(group.kind);
    if (loadingMoreGroup.value) return;
    loadingMoreGroup.value = key;
    loadMoreErrorGroup.value = null;
    try {
        const current = mergedItems(group);
        const page = await fetchPipelineFailureGroupPage(props.libraryId, props.status.pipeline, group.kind, current.length);
        if (page?.items.length) {
            extraByGroup.value = {
                ...extraByGroup.value,
                [key]: [...(extraByGroup.value[key] ?? []), ...page.items],
            };
        }
    } catch {
        loadMoreErrorGroup.value = key;
    } finally {
        loadingMoreGroup.value = null;
    }
};

/** The download pipeline files its failures under a SourceErrorKind, the AI pipelines under an AI error kind. */
const isAiPipeline = computed(() => props.status.pipeline.startsWith("ai."));

const groupTitle = (group: PipelineFailureGroup) => {
    if (group.kind === null) return t("jobs.inspector.unclassified");
    const key = isAiPipeline.value ? `jobs.inspector.ai_reasons.${group.kind}` : `sync.reason.${group.kind}`;
    return te(key) ? t(key) : group.kind;
};

const groupHint = (group: PipelineFailureGroup): string | null => {
    if (group.kind === null) return null;
    if (isAiPipeline.value) return t(`jobs.inspector.ai_actions.${aiSuggestedAction(group.kind)}`);
    const key = `sync.action.${suggestedAction(group.kind as SourceErrorKind)}`;
    return te(key) ? t(key) : null;
};

const aiSettingsPath = (kind: string | null): string | null => {
    if (!isAiPipeline.value || kind === null || aiSuggestedAction(kind) !== "ai_settings") return null;
    return kind === "AUTHENTICATION" ? "/settings/ai" : "/settings/library";
};

/** The file of a media a download failed on, named as the media editor names it. */
const FILE_ROLE = { media_original: "original", media_caption: "caption", media_cover: "cover" } as const;

/**
 * A failed media without a title is named by its type and place in its post; a failed file of a media adds which file
 * it is, since one media can have several.
 */
const failureTitle = (failure: PipelineFailure): string => {
    const role = failure.subject_kind in FILE_ROLE ? FILE_ROLE[failure.subject_kind as keyof typeof FILE_ROLE] : null;
    const file = role ? t(`media.roles.${role}`) : null;
    const label = failure.label?.trim();
    if (label) return file ? `${label} · ${file}` : label;
    if (!failure.media) return t("jobs.inspector.untitled_item");
    const media = [`#${failure.media.position} ${getMediaTypeLabel(failure.media.type, t)}`, file].filter(Boolean).join(" · ");
    return failure.post?.title ? `${failure.post.title} · ${media}` : media;
};

const groups = computed(() => failures.data.value ?? []);
const showGroupHeadings = computed(() => groups.value.some((group) => group.kind !== null));
const canRetryAny = computed(() => groups.value.some((group) => group.retryable));
const isBusy = computed(() => props.retryingKey !== null);

const stats = computed(() => [
    { key: "queued", value: waitingCount(props.status) },
    { key: "running", value: props.status.running },
    { key: "retrying", value: props.status.retrying },
    { key: "failed", value: props.status.failed },
]);
</script>

<template>
    <div class="h-full flex flex-col bg-background text-xs" :aria-labelledby="`pipeline-${status.pipeline}-title`" role="region">
        <div class="h-12 shrink-0 px-4 flex items-center justify-between gap-2 border-b">
            <h2
                :id="`pipeline-${status.pipeline}-title`"
                class="flex items-center gap-2 min-w-0 text-sm font-semibold tracking-tight text-foreground"
            >
                <span class="size-2 shrink-0 rounded-full" :class="PIPELINE_STATE_DOT[state]" aria-hidden="true" />
                <span class="truncate">{{ $t(`jobs.pipelines.names.${status.pipeline}`) }}</span>
            </h2>
            <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                class="-mr-1.5 shrink-0 text-muted-foreground hover:text-foreground cursor-pointer"
                :aria-label="$t('jobs.inspector.close')"
                @click="emit('close')"
            >
                <X />
            </Button>
        </div>

        <div class="flex-1 min-h-0 overflow-y-auto">
            <!-- Summary header -->
            <div class="px-4 py-4 space-y-3 border-b">
                <div class="space-y-1">
                    <p class="text-muted-foreground leading-relaxed">{{ $t(`jobs.pipelines.about.${status.pipeline}`) }}</p>
                    <p class="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
                        {{ $t(`jobs.states.${state}`) }}
                        <span v-if="status.scanning" class="font-normal text-muted-foreground">· {{ $t("jobs.inspector.scanning") }}</span>
                        <span v-if="hasWork(status)" class="font-normal text-muted-foreground">
                            · {{ $t("jobs.inspector.oldest", { wait: formatWait(status.oldest_seconds, locale) }) }}
                        </span>
                    </p>
                </div>

                <div
                    v-if="status.blocked_seconds > 0"
                    role="status"
                    class="flex items-start gap-2 rounded-xl border border-warning/24 bg-warning/7 px-3 py-2 font-medium leading-relaxed text-warning"
                >
                    <TriangleAlert class="size-3.5 mt-0.5 shrink-0" />
                    <span>{{ $t("jobs.pipelines.blocked", { minutes: Math.ceil(status.blocked_seconds / 60) }) }}</span>
                </div>

                <!-- Segmented 4-column metric bar -->
                <dl class="grid grid-cols-4 divide-x rounded-xl border bg-muted/25 tabular-nums">
                    <div v-for="stat in stats" :key="stat.key" class="px-2.5 py-2 text-center">
                        <dt class="text-[10px] font-medium text-muted-foreground truncate">
                            {{ $t(`jobs.table.${stat.key}`) }}
                        </dt>
                        <dd
                            class="mt-0.5 text-sm font-semibold"
                            :class="
                                stat.value === 0 ? 'text-muted-foreground' : stat.key === 'failed' ? 'text-destructive' : 'text-foreground'
                            "
                        >
                            {{ stat.value }}
                        </dd>
                    </div>
                </dl>
            </div>

            <!-- Failures section -->
            <section :aria-label="$t('jobs.inspector.failures')">
                <div class="px-4 py-2.5 flex items-center justify-between gap-2 border-b">
                    <h3 class="text-xs font-semibold text-foreground">{{ $t("jobs.inspector.failures") }}</h3>
                    <button
                        v-if="status.failed > 0 && canRetryAny"
                        type="button"
                        class="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg border bg-background text-[11px] font-medium text-foreground hover:bg-accent hover:text-foreground shadow-2xs transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-default active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        :disabled="isBusy"
                        @click="emit('retry')"
                    >
                        <RotateCcw class="size-3" :class="{ 'animate-spin motion-reduce:animate-none': retryingKey === 'all' }" />
                        {{ $t("jobs.inspector.retry_all") }}
                    </button>
                </div>

                <p v-if="status.failed === 0" class="px-4 py-6 text-center text-muted-foreground">{{ $t("jobs.inspector.no_failures") }}</p>
                <div v-else-if="failures.isPending.value" class="p-4 space-y-3 animate-pulse motion-reduce:animate-none">
                    <div v-for="n in 3" :key="n" class="rounded-lg border p-3 space-y-2">
                        <div class="h-3.5 w-2/3 rounded bg-muted" />
                        <div class="h-3 w-1/2 rounded bg-muted" />
                    </div>
                </div>
                <p v-else-if="failures.isError.value" class="px-4 py-4 text-destructive">{{ $t("jobs.inspector.failures_error") }}</p>
                <div v-else>
                    <section v-for="group in groups" :key="group.kind ?? 'none'" :aria-label="groupTitle(group)">
                        <!-- Sticky group header -->
                        <div
                            v-if="showGroupHeadings"
                            class="sticky top-0 z-10 px-4 py-2.5 bg-muted/48 backdrop-blur-xs border-b space-y-1.5"
                        >
                            <div class="flex items-center justify-between gap-2">
                                <h4 class="min-w-0 font-semibold text-foreground">{{ groupTitle(group) }}</h4>
                                <span
                                    class="shrink-0 rounded-full bg-muted/70 px-2 py-0.5 text-[11px] font-medium text-foreground tabular-nums"
                                >
                                    {{ group.count }}
                                </span>
                            </div>
                            <p v-if="groupHint(group)" class="text-[11px] text-muted-foreground leading-relaxed">{{ groupHint(group) }}</p>
                            <div
                                v-if="aiSettingsPath(group.kind) || (group.retryable && groups.length > 1)"
                                class="pt-0.5 flex flex-wrap items-center gap-1.5"
                            >
                                <NuxtLink
                                    v-if="aiSettingsPath(group.kind)"
                                    :to="aiSettingsPath(group.kind)!"
                                    class="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border bg-background text-[11px] font-medium text-foreground hover:bg-accent hover:text-foreground shadow-2xs transition-colors"
                                >
                                    <Settings class="size-3" />
                                    {{ $t("jobs.inspector.open_ai_settings") }}
                                </NuxtLink>
                                <button
                                    v-if="group.retryable && groups.length > 1"
                                    type="button"
                                    :disabled="isBusy"
                                    class="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border bg-background text-[11px] font-medium text-foreground hover:bg-accent hover:text-foreground shadow-2xs transition-colors cursor-pointer disabled:opacity-50 active:scale-[0.96]"
                                    @click="emit('retry', { kind: group.kind })"
                                >
                                    <RotateCcw
                                        class="size-3"
                                        :class="{
                                            'animate-spin motion-reduce:animate-none':
                                                retryingKey === `group:${groupStorageKey(group.kind)}`,
                                        }"
                                    />
                                    {{ $t("jobs.inspector.retry_group") }}
                                </button>
                            </div>
                        </div>

                        <ul>
                            <li v-for="failure in mergedItems(group)" :key="subjectKey(failure)" class="px-4 py-3 border-b space-y-2">
                                <div class="flex items-baseline justify-between gap-3">
                                    <span
                                        class="min-w-0 truncate font-medium text-foreground"
                                        :title="`${failureTitle(failure)} (${failure.subject_id})`"
                                    >
                                        {{ failureTitle(failure) }}
                                    </span>
                                    <span v-if="failure.time" class="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                                        {{ formatTemporalRelative(failure.time, locale) }}
                                    </span>
                                </div>

                                <p
                                    v-if="group.kind === null && failure.error"
                                    class="text-[11px] text-muted-foreground leading-relaxed line-clamp-2 [overflow-wrap:anywhere] select-text"
                                    :title="failure.error"
                                >
                                    {{ failure.error }}
                                </p>
                                <TechnicalErrorToggle v-else-if="failure.error" :error="failure.error" />

                                <div class="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                                    <!-- Primary recovery controls -->
                                    <div class="flex flex-wrap items-center gap-1.5">
                                        <button
                                            v-if="group.item_retryable"
                                            type="button"
                                            :disabled="isBusy"
                                            class="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border bg-background text-[11px] font-medium text-foreground hover:bg-accent hover:text-foreground shadow-2xs transition-colors cursor-pointer disabled:opacity-50 active:scale-[0.96]"
                                            @click="
                                                emit('retry', {
                                                    subjects: [{ subject_kind: failure.subject_kind, subject_id: failure.subject_id }],
                                                })
                                            "
                                        >
                                            <Loader2 v-if="retryingKey === `item:${subjectKey(failure)}`" class="size-3 animate-spin" />
                                            <RotateCcw v-else class="size-3" />
                                            {{ $t("sync.retry") }}
                                        </button>
                                        <button
                                            v-if="failure.media"
                                            type="button"
                                            class="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border bg-background text-[11px] font-medium text-foreground hover:bg-accent hover:text-foreground shadow-2xs transition-colors cursor-pointer active:scale-[0.96]"
                                            @click="emit('edit', failure.media.id)"
                                        >
                                            <Pencil class="size-3" />
                                            {{ $t("sync.edit") }}
                                        </button>
                                    </div>

                                    <!-- Secondary navigation links -->
                                    <div class="flex flex-wrap items-center gap-1">
                                        <NuxtLink
                                            v-if="failure.post"
                                            :to="`/posts/${failure.post.id}`"
                                            class="inline-flex items-center h-7 px-2 rounded-lg text-[11px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
                                        >
                                            {{ $t("jobs.inspector.open_post") }}
                                        </NuxtLink>
                                        <a
                                            v-if="failure.post?.url"
                                            :href="failure.post.url"
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            class="inline-flex items-center gap-1 h-7 px-2 rounded-lg text-[11px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
                                        >
                                            <ExternalLink class="size-3" />
                                            {{ $t("sync.open_platform") }}
                                        </a>
                                    </div>
                                </div>
                            </li>
                        </ul>

                        <div
                            v-if="mergedItems(group).length < group.count"
                            class="px-4 py-3 flex items-center justify-between gap-2 bg-muted/15 border-b"
                        >
                            <span class="text-[11px] text-muted-foreground tabular-nums">
                                {{ $t("jobs.inspector.showing_count", { shown: mergedItems(group).length, total: group.count }) }}
                            </span>
                            <button
                                type="button"
                                :disabled="loadingMoreGroup === groupStorageKey(group.kind)"
                                class="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border bg-background text-[11px] font-medium text-foreground hover:bg-accent hover:text-foreground shadow-2xs transition-colors cursor-pointer disabled:opacity-50 active:scale-[0.96]"
                                @click="loadMore(group)"
                            >
                                <Loader2 v-if="loadingMoreGroup === groupStorageKey(group.kind)" class="size-3 animate-spin" />
                                {{ $t("jobs.inspector.load_more") }}
                            </button>
                        </div>
                        <p
                            v-if="loadMoreErrorGroup === groupStorageKey(group.kind)"
                            class="px-4 py-2 text-[11px] text-destructive border-b"
                        >
                            {{ $t("jobs.inspector.failures_error") }}
                        </p>
                    </section>
                </div>
            </section>
        </div>
    </div>
</template>
