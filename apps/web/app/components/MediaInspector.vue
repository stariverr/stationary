<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { ChevronDown, ChevronRight, Edit3, FileImage, FileStack, Layers, Loader2, RefreshCw, Sparkles, Tag } from "@lucide/vue";
import { useQueryClient } from "@tanstack/vue-query";
import { toast } from "vue-sonner";
import { apiErrorMessage, useApi } from "@/composables/useApi";
import { mediaKeys } from "@/queries/keys";
import { useReplaceMediaTags, useUpdateMediaInfo, type MatchedDetails } from "@/queries/media";
import { usePostDetailQuery } from "@/queries/posts";
import { useDelayedLoading } from "@/composables/useDelayedLoading";
import { useMediaDetailQuery, useSetRating, type MediaDetailWithExtras } from "@/queries/ratings";
import LocalTime from "@/components/LocalTime.vue";
import RatingControl from "@/components/rating/RatingControl.vue";
import NotesPanel from "@/components/note/NotesPanel.vue";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { formatMediaDuration } from "@/utils/media";

/**
 * The inspector of one media item: its action row, its details and its files. The media lightbox and the media focus
 * of the post detail show this same panel (DESIGN.md, Interactions).
 */
const props = withDefaults(
    defineProps<{
        mediaId: string;
        /** Why a search returned the item, when it came from one. */
        matchedDetails?: MatchedDetails;
        /** Shows the post the media belongs to; the post detail leaves it out, being that post already. */
        showPost?: boolean;
    }>(),
    { matchedDetails: undefined, showPost: false },
);
const emit = defineEmits<{
    /** Its files changed: what it plays and its previews. */
    changed: [];
    trashed: [];
    search: [term: string];
}>();

const { t } = useI18n();
const queryClient = useQueryClient();
const detailQuery = useMediaDetailQuery(() => props.mediaId);
const detail = computed(() => detailQuery.data.value ?? null);
const showInitialSkeleton = useDelayedLoading(() => !detail.value && detailQuery.isLoading.value);
const isPendingExtras = computed(() => detailQuery.isPlaceholderData.value && detailQuery.isFetching.value);
const showExtrasSkeleton = useDelayedLoading(isPendingExtras);
const postQuery = usePostDetailQuery(() => (props.showPost ? (detail.value?.post_id ?? null) : null));
const { mutate: setRating } = useSetRating();
const { mutateAsync: updateMediaInfo } = useUpdateMediaInfo();
const { mutateAsync: replaceMediaTags } = useReplaceMediaTags();

const activeTab = defineModel<"details" | "files">("tab", { default: "details" });
const filesOpen = ref(activeTab.value === "files");
const filesSectionRef = ref<HTMLElement | null>(null);
const formatMediaType = (type?: string | null) => getMediaTypeLabel(type, t);
const publishedTime = computed(() => detail.value?.published_time || detail.value?.create_time || "");
const formattedDuration = computed(() => formatMediaDuration(detail.value?.duration));
const hasFileIssue = computed(
    () =>
        Boolean(detail.value?.error_kind) ||
        Boolean(detail.value?.originals?.some((o) => o.error_kind || o.status === "FAILED")) ||
        Boolean(detail.value?.captions?.some((c) => c.error_kind || c.status === "FAILED")) ||
        Boolean(detail.value?.cover_source?.error_kind),
);

const scrollToFiles = () => {
    nextTick(() => {
        filesSectionRef.value?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
};

watch(activeTab, (tab) => {
    if (tab === "files") {
        filesOpen.value = true;
        scrollToFiles();
    } else {
        filesOpen.value = false;
    }
});

watch(filesOpen, (open) => {
    activeTab.value = open ? "files" : "details";
});

onMounted(() => {
    if (filesOpen.value) {
        scrollToFiles();
    }
});

const rate = (value: number | null) => setRating({ type: "media", id: props.mediaId, value });

const toLocalInput = (value: string) => {
    if (!value) return "";
    try {
        return Temporal.Instant.from(value)
            .toZonedDateTimeISO(Temporal.Now.timeZoneId())
            .toPlainDateTime()
            .toString({ smallestUnit: "minute" });
    } catch {
        return "";
    }
};

const fromLocalInput = (value: string) => {
    if (!value) return null;
    try {
        return Temporal.PlainDateTime.from(value).toZonedDateTime(Temporal.Now.timeZoneId()).toInstant().toString();
    } catch {
        return null;
    }
};

const isEditing = ref(false);
const isSaving = ref(false);
const editTitle = ref("");
const editPublishedTime = ref("");

const startEditing = () => {
    editTitle.value = detail.value?.title || "";
    editPublishedTime.value = toLocalInput(publishedTime.value);
    isEditing.value = true;
};

const save = async () => {
    isSaving.value = true;
    try {
        await updateMediaInfo({
            id: props.mediaId,
            title: editTitle.value.trim(),
            published_time: fromLocalInput(editPublishedTime.value),
        });
        toast.success(t("media.inspector.saved"));
        isEditing.value = false;
    } catch (error) {
        toast.error(t("media.editor.edit_failed"), { description: apiErrorMessage(error, t("common.load_error.hint")) });
    } finally {
        isSaving.value = false;
    }
};

watch(
    () => props.mediaId,
    () => {
        isEditing.value = false;
    },
);

/** Shows the new tags at once and puts the old ones back if the server refuses them. */
const writeTags = async (tags: string[]) => {
    const id = props.mediaId;
    const key = mediaKeys.detail(id);
    const previous = queryClient.getQueryData<MediaDetailWithExtras>(key)?.tags ?? [];
    queryClient.setQueryData<MediaDetailWithExtras>(key, (old) => (old ? { ...old, tags } : old));
    try {
        await replaceMediaTags({ id, tags });
    } catch (error) {
        queryClient.setQueryData<MediaDetailWithExtras>(key, (old) => (old ? { ...old, tags: previous } : old));
        toast.error(t("media.inspector.tags_failed"), { description: apiErrorMessage(error, t("common.load_error.hint")) });
    }
};
const addTag = (tag: string) => {
    if (detailQuery.isPlaceholderData.value) return;
    const tags = detail.value?.tags ?? [];
    if (!tags.includes(tag)) void writeTags([...tags, tag]);
};
const removeTag = (tag: string) => {
    if (detailQuery.isPlaceholderData.value) return;
    void writeTags((detail.value?.tags ?? []).filter((item) => item !== tag));
};

const isRegeneratingPreviews = ref(false);
const regeneratePreviews = async () => {
    isRegeneratingPreviews.value = true;
    try {
        const response = await useApi<{ success: boolean; message?: string }>(`/media/${props.mediaId}/regenerate-previews`, {
            method: "POST",
        });
        if (!response?.success) throw new Error(response?.message || "Failed to request preview generation");
        toast.success(t("media.previews.queued"));
    } catch {
        toast.error(t("media.previews.failed"));
    } finally {
        isRegeneratingPreviews.value = false;
    }
};

const handleFilesChanged = () => {
    emit("changed");
};
</script>

<template>
    <div class="flex min-h-0 flex-1 flex-col">
        <div class="scrollbar-thin min-h-0 flex-1 space-y-6 overflow-y-auto px-4 py-5 md:px-5">
            <div
                v-if="showInitialSkeleton"
                role="status"
                :aria-label="t('common.loading')"
                class="space-y-6 animate-pulse motion-reduce:animate-none"
            >
                <div class="space-y-2">
                    <div class="h-3 w-12 rounded bg-muted" />
                    <div class="h-5 w-48 rounded bg-muted" />
                </div>
                <dl class="divide-y divide-border border-y border-border">
                    <div v-for="row in 4" :key="row" class="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-3 py-2.5">
                        <div class="h-3 w-14 rounded bg-muted" />
                        <div class="h-3.5 w-24 rounded bg-muted" />
                    </div>
                </dl>
                <div class="space-y-2.5 pt-1">
                    <div class="h-3 w-12 rounded bg-muted" />
                    <div class="flex gap-1.5">
                        <div class="h-6 w-14 rounded-full bg-muted" />
                        <div class="h-6 w-20 rounded-full bg-muted" />
                    </div>
                </div>
                <div class="h-10 w-full rounded-lg border bg-card" />
            </div>
            <LoadError
                v-else-if="detailQuery.isError.value && !detail"
                :message="t('common.load_error.hint')"
                @retry="detailQuery.refetch()"
            />

            <template v-if="detail">
                <div class="space-y-4">
                    <div>
                        <div class="mb-1 flex items-center justify-between gap-2">
                            <label class="block text-xs font-medium text-muted-foreground">{{ t("media.title_label") }}</label>
                            <Button
                                v-if="!isEditing"
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                class="text-muted-foreground hover:text-foreground cursor-pointer"
                                :title="t('common.edit')"
                                :aria-label="t('common.edit')"
                                @click="startEditing"
                            >
                                <Edit3 class="size-4" />
                            </Button>
                        </div>
                        <input
                            v-if="isEditing"
                            v-model="editTitle"
                            type="text"
                            class="w-full rounded-md border border-input bg-muted/50 px-3 py-1.5 text-base text-foreground outline-none focus:border-ring focus:ring-1 focus:ring-ring md:text-sm"
                            :placeholder="t('media.title_placeholder')"
                        />
                        <div v-else class="break-words text-sm font-semibold leading-relaxed text-foreground">
                            {{ detail.title || t("media.untitled") }}
                        </div>
                    </div>

                    <dl class="divide-y divide-border border-y border-border">
                        <div class="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-3 py-1 text-xs">
                            <dt class="font-medium text-muted-foreground">{{ t("rating.label") }}</dt>
                            <dd>
                                <RatingControl
                                    :model-value="detail.rating"
                                    :label="t('rating.rate_media')"
                                    class="-ml-3 md:-ml-2"
                                    @update:model-value="rate"
                                />
                            </dd>
                        </div>
                        <div class="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-3 py-2.5 text-xs">
                            <dt class="font-medium text-muted-foreground">{{ t("media.type_label") }}</dt>
                            <dd class="flex items-center gap-1.5 font-semibold text-foreground">
                                <FileImage class="size-3.5 text-muted-foreground" aria-hidden="true" />
                                {{ formatMediaType(detail.type) }}
                            </dd>
                        </div>
                        <div
                            v-if="detail.width && detail.height"
                            class="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-3 py-2.5 text-xs"
                        >
                            <dt class="font-medium text-muted-foreground">{{ t("common.dimensions") }}</dt>
                            <dd class="font-mono font-medium tabular-nums text-foreground">{{ detail.width }} × {{ detail.height }}</dd>
                        </div>
                        <div v-if="formattedDuration" class="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-3 py-2.5 text-xs">
                            <dt class="font-medium text-muted-foreground">{{ t("common.duration") }}</dt>
                            <dd class="font-mono font-medium tabular-nums text-foreground">
                                {{ formattedDuration }}
                            </dd>
                        </div>
                        <div class="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-3 py-2.5 text-xs">
                            <dt class="font-medium text-muted-foreground">{{ t("media.inspector.source") }}</dt>
                            <dd class="font-semibold text-foreground">
                                {{ detail.source ? t(`platforms.${detail.source}`, detail.source) : "—" }}
                            </dd>
                        </div>
                        <div class="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-3 py-2.5 text-xs">
                            <dt class="font-medium text-muted-foreground">{{ t("media.inspector.published_time") }}</dt>
                            <dd class="min-w-0 font-medium text-foreground">
                                <input
                                    v-if="isEditing"
                                    v-model="editPublishedTime"
                                    type="datetime-local"
                                    class="max-w-full rounded-md border border-input bg-background px-2 py-1 text-base text-foreground outline-none focus:border-ring focus:ring-1 focus:ring-ring md:text-xs"
                                />
                                <LocalTime v-else :value="publishedTime" />
                            </dd>
                        </div>
                    </dl>

                    <div v-if="isEditing" class="flex items-center justify-end gap-2 pt-1">
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            :disabled="isSaving"
                            class="cursor-pointer"
                            @click="isEditing = false"
                        >
                            {{ t("common.cancel") }}
                        </Button>
                        <Button type="button" size="sm" :disabled="isSaving" class="cursor-pointer" @click="save">
                            <Loader2 v-if="isSaving" class="size-3.5 animate-spin" />
                            {{ t("common.save") }}
                        </Button>
                    </div>
                </div>

                <div class="space-y-3 border-t border-border pt-5">
                    <label class="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                        <Tag class="size-3.5" /> {{ t("common.tags", "Tags") }}
                    </label>
                    <div class="min-h-7">
                        <div
                            v-if="showExtrasSkeleton"
                            class="flex items-center gap-1.5 py-0.5 animate-pulse motion-reduce:animate-none"
                            aria-busy="true"
                        >
                            <div class="h-6 w-14 rounded-full bg-muted" />
                            <div class="h-6 w-20 rounded-full bg-muted" />
                        </div>
                        <TagEditor
                            v-else
                            :tags="detail.tags"
                            :class="isPendingExtras ? 'pointer-events-none' : ''"
                            @add-tag="addTag"
                            @remove-tag="removeTag"
                        />
                    </div>
                </div>

                <NotesPanel :target="{ type: 'media', id: mediaId }" class="border-t border-border pt-5" />

                <Transition
                    enter-active-class="transition-opacity duration-150 ease-out motion-reduce:transition-none"
                    enter-from-class="opacity-0"
                >
                    <div v-if="detail.ai" class="border-t border-border pt-5">
                        <MediaAiPanel :ai="detail.ai" @search="emit('search', $event)" />
                    </div>
                </Transition>
            </template>

            <div v-if="matchedDetails" class="space-y-4 rounded-lg border bg-card/60 p-4">
                <h4 class="mb-2 flex items-center gap-1.5 text-xs font-semibold text-foreground">
                    <Sparkles class="size-3.5 fill-warning/20 text-warning" />
                    {{ t("search.matched_reason") }}
                </h4>
                <div v-if="matchedDetails.keyword" class="space-y-1">
                    <div class="flex items-center gap-1.5">
                        <span class="size-1.5 rounded-full bg-info"></span>
                        <span class="text-xs font-semibold text-foreground">{{ t("search.keyword_search") }}</span>
                    </div>
                    <p class="pl-3 text-xs leading-relaxed text-muted-foreground">{{ t("search.keyword_search_tooltip") }}</p>
                </div>
                <div v-if="matchedDetails.rerank" class="flex items-center justify-between gap-1.5">
                    <div class="flex items-center gap-1.5">
                        <span class="size-1.5 rounded-full bg-success"></span>
                        <span class="text-xs font-semibold text-foreground">{{ t("search.rerank") }}</span>
                    </div>
                    <span class="rounded border border-success/30 bg-success/12 px-1.5 py-0.5 font-mono text-xs text-success">
                        {{ matchedDetails.rerank.score.toFixed(4) }}
                    </span>
                </div>
                <div v-if="matchedDetails.text_semantic" class="space-y-1">
                    <div class="flex items-center justify-between gap-1.5">
                        <div class="flex items-center gap-1.5">
                            <span class="tone-purple-500 size-1.5 rounded-full bg-tone"></span>
                            <span class="text-xs font-semibold text-foreground">{{ t("search.text_embedding") }}</span>
                        </div>
                        <span class="tone-purple-500 rounded border border-tone/27 bg-tone/12 px-1.5 py-0.5 font-mono text-xs">
                            d={{ matchedDetails.text_semantic.distance?.toFixed(4) }}
                        </span>
                    </div>
                    <p
                        v-if="matchedDetails.text_semantic.caption"
                        class="tone-purple-500 my-1 border-l-2 border-tone/40 py-0.5 pl-3 text-xs italic leading-relaxed text-foreground/90"
                    >
                        "{{ matchedDetails.text_semantic.caption }}"
                    </p>
                </div>
                <div v-if="matchedDetails.visual_semantic" class="space-y-1">
                    <div class="flex items-center justify-between gap-1.5">
                        <div class="flex items-center gap-1.5">
                            <span class="size-1.5 rounded-full bg-warning"></span>
                            <span class="text-xs font-semibold text-foreground">{{ t("search.image_embedding") }}</span>
                        </div>
                        <span class="rounded border border-warning/30 bg-warning/12 px-1.5 py-0.5 font-mono text-xs text-warning">
                            d={{ matchedDetails.visual_semantic.distance?.toFixed(4) }}
                        </span>
                    </div>
                    <div
                        v-if="matchedDetails.visual_semantic.scene || matchedDetails.visual_semantic.styles?.length"
                        class="space-y-1 pl-3 text-xs leading-relaxed text-foreground/90"
                    >
                        <div v-if="matchedDetails.visual_semantic.scene">
                            <span class="text-muted-foreground">{{ t("search.scene") }}:</span>
                            {{ matchedDetails.visual_semantic.scene }}
                        </div>
                        <div v-if="matchedDetails.visual_semantic.styles?.length">
                            <span class="text-muted-foreground">{{ t("search.styles") }}:</span>
                            <div class="mt-0.5 flex flex-wrap gap-1">
                                <span
                                    v-for="style in matchedDetails.visual_semantic.styles"
                                    :key="style"
                                    class="rounded bg-muted px-1.5 py-0.5 text-xs text-foreground"
                                >
                                    {{ style }}
                                </span>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            <!-- Collapsible Files & Tracks (replaces nested Files tab) -->
            <section ref="filesSectionRef" class="border-t border-border pt-5">
                <Collapsible v-model:open="filesOpen">
                    <CollapsibleTrigger as-child>
                        <button
                            type="button"
                            class="flex min-h-10 w-full items-center justify-between gap-3 rounded-lg border bg-card px-3.5 py-2 text-left shadow-xs transition-[background-color,border-color,transform] duration-150 hover:bg-accent/60 active:scale-[0.985] cursor-pointer focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                        >
                            <span class="flex min-w-0 items-center gap-2">
                                <FileStack class="size-4 shrink-0 text-muted-foreground" />
                                <span class="text-xs font-semibold text-foreground">{{ t("media.editor.tab") }}</span>
                                <span
                                    v-if="detail?.originals?.length"
                                    class="rounded-full bg-muted px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-foreground/80"
                                >
                                    {{ detail.originals.length }}
                                </span>
                                <span v-if="hasFileIssue" class="size-1.5 shrink-0 rounded-full bg-destructive" aria-hidden="true" />
                            </span>
                            <ChevronDown
                                class="size-4 shrink-0 text-muted-foreground transition-transform duration-200"
                                :class="filesOpen ? 'rotate-180' : ''"
                            />
                        </button>
                    </CollapsibleTrigger>
                    <CollapsibleContent class="pt-4">
                        <MediaEditor :media-id="mediaId" @changed="handleFilesChanged" @trashed="emit('trashed')" />
                    </CollapsibleContent>
                </Collapsible>
            </section>

            <div class="border-t border-border pt-5">
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    class="w-full cursor-pointer"
                    :disabled="isRegeneratingPreviews"
                    @click="regeneratePreviews"
                >
                    <Loader2 v-if="isRegeneratingPreviews" class="size-4 animate-spin text-muted-foreground" />
                    <RefreshCw v-else class="size-4 text-muted-foreground" />
                    <span>{{ isRegeneratingPreviews ? t("media.previews.requesting") : t("media.actions.regenerate_previews") }}</span>
                </Button>
            </div>

            <!-- The post the media belongs to; the card only navigates there. -->
            <div v-if="showPost && detail?.post_id" class="space-y-3 border-t border-border pt-5">
                <label class="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                    <Layers class="size-3.5" /> {{ t("media.inspector.part_of_post") }}
                </label>
                <div v-if="postQuery.isLoading.value" class="animate-pulse space-y-3 rounded-xl border bg-card/50 p-4">
                    <div class="flex items-center gap-2">
                        <div class="size-6 rounded-full bg-muted"></div>
                        <div class="h-4 w-1/3 rounded bg-muted"></div>
                    </div>
                    <div class="h-3 w-full rounded bg-muted"></div>
                </div>
                <NuxtLink
                    v-else-if="postQuery.data.value"
                    :to="`/posts/${postQuery.data.value.id}`"
                    class="group/post-card block rounded-xl border bg-card/60 p-4 shadow-sm transition-colors hover:bg-card"
                >
                    <div v-if="postQuery.data.value.author || postQuery.data.value.author_avatar_url" class="mb-2 flex items-center gap-2">
                        <img
                            v-if="postQuery.data.value.author_avatar_url"
                            :src="postQuery.data.value.author_avatar_url"
                            :alt="postQuery.data.value.author || t('post_detail.reading.unknown_author')"
                            class="size-6 shrink-0 rounded-full object-cover"
                            loading="lazy"
                        />
                        <div
                            v-else-if="postQuery.data.value.author"
                            class="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-bold text-info"
                        >
                            {{ postQuery.data.value.author.charAt(0) }}
                        </div>
                        <span v-if="postQuery.data.value.author" class="truncate text-sm font-semibold text-foreground">{{
                            postQuery.data.value.author
                        }}</span>
                    </div>
                    <p class="line-clamp-3 text-xs leading-relaxed text-muted-foreground">
                        {{ postQuery.data.value.description || postQuery.data.value.title }}
                    </p>
                    <div
                        class="mt-3 flex items-center gap-1.5 text-xs font-semibold text-info transition-colors group-hover/post-card:text-info/80"
                    >
                        {{ t("media.inspector.view_post") }}
                        <ChevronRight class="size-3.5 transition-transform group-hover/post-card:translate-x-0.5" />
                    </div>
                </NuxtLink>
            </div>
        </div>
    </div>
</template>
