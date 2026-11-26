<script setup lang="ts">
import type { AcceptableValue } from "reka-ui";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { toast } from "vue-sonner";
import { useActiveLibrary, useMoveItems } from "@/queries/libraries";
import { CheckSquare, Loader2, MoveRight, X, FileImage, RotateCcw, Sparkles, Link } from "@lucide/vue";
import { useQueryClient } from "@tanstack/vue-query";
import { useQueueMediaAi, useRetryMediaSync, type MappedMediaItem } from "@/queries/media";
import { mediaKeys, postKeys } from "@/queries/keys";
import { useQueuePostAi, useRetryPostSync } from "@/queries/posts";
import { canRetry } from "@/utils/source-errors";
import type { Post, PostMedia } from "@/types/post";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

const props = withDefaults(
    defineProps<{
        postIds?: string[];
        mediaIds?: string[];
        /** The selected posts the grid has loaded, for the actions that look at their sync state or media. */
        posts?: Post[];
        /** The selected media the grid has loaded, for the actions that look at their sync state. */
        media?: MappedMediaItem[];
        allVisibleSelected?: boolean;
        canSelectVisible?: boolean;
    }>(),
    {
        postIds: () => [],
        mediaIds: () => [],
        posts: () => [],
        media: () => [],
        allVisibleSelected: false,
        canSelectVisible: false,
    },
);

const emit = defineEmits<{
    moved: [];
    cancel: [];
    toggleVisible: [];
}>();

const { libraries, activeLibraryId } = useActiveLibrary();
const { mutateAsync: moveItems } = useMoveItems();
const { mutateAsync: retryPostSync } = useRetryPostSync();
const { mutateAsync: queuePostAi } = useQueuePostAi();
const queryClient = useQueryClient();
const { mutateAsync: retryMediaSync } = useRetryMediaSync();
const { mutateAsync: queueMediaAi } = useQueueMediaAi();
const { t } = useI18n();

const targetLibraryId = ref("");
const isMoving = ref(false);
const isRegenerating = ref(false);
const isRetryingSync = ref(false);
const isQueueingAi = ref(false);

// Link to Post dialog state
const isPostPickerOpen = ref(false);
const postsList = ref<Post[]>([]);
const selectedPostIdForLink = ref("");
const isLoadingPosts = ref(false);
const isLinking = ref(false);

async function openPostPicker() {
    isPostPickerOpen.value = true;
    isLoadingPosts.value = true;
    try {
        const res = await useApi<{ success: boolean; data: { list: Post[] } }>(`/post/list?library_id=${activeLibraryId.value}&count=100`);
        if (res && res.success) {
            postsList.value = res.data.list;
            if (postsList.value.length > 0) {
                const firstPost = postsList.value[0];
                if (firstPost) {
                    selectedPostIdForLink.value = firstPost.id;
                }
            }
        }
    } catch (e) {
        console.error("Failed to fetch posts:", e);
    } finally {
        isLoadingPosts.value = false;
    }
}

async function handleLinkToPost() {
    if (!selectedPostIdForLink.value || props.mediaIds.length === 0) return;
    isLinking.value = true;
    try {
        const res = await useApi<{ success: boolean }>(`/post/${selectedPostIdForLink.value}/bind_media`, {
            method: "POST",
            body: {
                media_ids: props.mediaIds,
            },
        });
        if (res && res.success) {
            toast.success("Media successfully linked to post");
            isPostPickerOpen.value = false;
            void queryClient.invalidateQueries({ queryKey: mediaKeys.all });
            void queryClient.invalidateQueries({ queryKey: postKeys.all });
            emit("moved");
        }
    } catch (e: any) {
        toast.error("Failed to link media to post", {
            description: e.message || String(e),
        });
    } finally {
        isLinking.value = false;
    }
}

/** Whether a selected item has a failure a retry can get past; the others need the post shared again or the editor. */
const hasSelectedRetryableFailure = computed(
    () => props.media.some((m) => canRetry(m.sync_status, m.error_kind)) || props.posts.some((p) => canRetry(p.sync_status, p.error_kind)),
);

const handleBatchRetrySync = async () => {
    if (props.postIds.length === 0 && props.mediaIds.length === 0) return;
    isRetryingSync.value = true;
    try {
        const response = props.postIds.length > 0 ? await retryPostSync(props.postIds) : await retryMediaSync(props.mediaIds);
        if (!response?.success) throw new Error();
        const count = response.data?.retriedCount ?? 0;
        if (count > 0) toast.success(t("sync.retry_queued", { count }));
        else toast.info(t("sync.nothing_to_retry"));
        emit("cancel");
    } catch {
        toast.error(t("sync.retry_failed"));
    } finally {
        isRetryingSync.value = false;
    }
};

const handleBatchQueueAi = async () => {
    if (props.postIds.length === 0 && props.mediaIds.length === 0) return;
    isQueueingAi.value = true;
    try {
        let response;
        if (props.postIds.length > 0) {
            response = await queuePostAi(props.postIds);
        } else if (props.mediaIds.length > 0) {
            response = await queueMediaAi(props.mediaIds);
        }
        if (response && response.success) {
            toast.success("Batch AI enrichment queued.");
            emit("cancel");
        } else {
            throw new Error();
        }
    } catch {
        toast.error("Failed to queue batch AI enrichment.");
    } finally {
        isQueueingAi.value = false;
    }
};

type MediaItemLike = MappedMediaItem | PostMedia;

const selectedMediaItems = computed<MediaItemLike[]>(() => {
    const postMedia = props.posts.flatMap((post) => post.media ?? []);
    const uniqueMap = new Map<string, MediaItemLike>();
    for (const v of [...props.media, ...postMedia]) {
        uniqueMap.set(String(v.id), v);
    }
    return Array.from(uniqueMap.values());
});

const hasSelectedMedia = computed(() => selectedMediaItems.value.length > 0);

const handleBatchRegenerate = async () => {
    if (selectedMediaItems.value.length === 0) {
        toast.warning(t("media.previews.select_media_required"));
        return;
    }

    const libIds = Array.from(
        new Set(
            selectedMediaItems.value.map((v: any) => v.library_id).filter((id): id is string => typeof id === "string" && id.length > 0),
        ),
    );

    if (libIds.length > 1) {
        toast.warning(t("media.previews.multiple_libraries_error"));
        return;
    }

    const currentLibId = activeLibraryId.value || libIds[0];
    if (!currentLibId) {
        toast.warning(t("media.previews.library_required"));
        return;
    }

    try {
        isRegenerating.value = true;
        const payloadBody: { library_id: string; media_ids?: string[]; post_ids?: string[] } = {
            library_id: currentLibId,
        };
        if (props.mediaIds && props.mediaIds.length > 0) {
            payloadBody.media_ids = props.mediaIds;
        }
        if (props.postIds && props.postIds.length > 0) {
            payloadBody.post_ids = props.postIds;
        }

        const response = await useApi<{
            success: boolean;
            data: { queued_media_count: number };
            message?: string;
        }>("/media/regenerate-previews", {
            method: "POST",
            body: payloadBody,
        });
        if (response && response.success && response.data) {
            toast.success(t("media.previews.batch_queued", { count: response.data.queued_media_count }));
            emit("cancel");
        } else {
            throw new Error(response?.message || "Failed to batch request preview generation");
        }
    } catch (err: unknown) {
        console.error("Failed to batch regenerate previews:", err);
        toast.error(t("media.previews.failed"));
    } finally {
        isRegenerating.value = false;
    }
};

const targetLibraries = computed(() => libraries.value.filter((library) => library.id !== activeLibraryId.value));

const itemCount = computed(() => props.postIds.length + props.mediaIds.length);
const hasTargetLibrary = computed(() => targetLibraries.value.length > 0);

const itemSummary = computed(() => {
    const parts = [];
    if (props.postIds.length > 0) {
        parts.push(`${props.postIds.length} post${props.postIds.length === 1 ? "" : "s"}`);
    }
    if (props.mediaIds.length > 0) {
        parts.push(`${props.mediaIds.length} media`);
    }
    return parts.join(" and ");
});

watch(
    targetLibraries,
    (libraries) => {
        if (!libraries.some((library) => library.id === targetLibraryId.value)) {
            targetLibraryId.value = libraries[0]?.id ?? "";
        }
    },
    { immediate: true },
);

const handleTargetChange = (value: AcceptableValue) => {
    if (typeof value === "string") {
        targetLibraryId.value = value;
    }
};

interface FetchErrorLike {
    data?: {
        message?: string;
        error?: string;
    };
    response?: {
        _data?: {
            message?: string;
            error?: string;
        };
    };
    message?: string;
}

const getMoveErrorDescription = (e: unknown) => {
    const err = e as FetchErrorLike;
    return (
        err?.data?.message ||
        err?.data?.error ||
        err?.response?._data?.message ||
        err?.response?._data?.error ||
        err?.message ||
        "Something went wrong while moving the selected items."
    );
};

const handleMove = async () => {
    if (itemCount.value === 0 || isMoving.value) return;

    if (!targetLibraryId.value) {
        toast.warning("Choose a target library", {
            description: "Create or choose another library before moving items.",
        });
        return;
    }

    try {
        isMoving.value = true;
        await moveItems({
            postIds: props.postIds,
            mediaIds: props.mediaIds,
            targetLibraryId: targetLibraryId.value,
        });
        toast.success("Items moved", {
            description: `${itemSummary.value} moved to the selected library.`,
        });
        emit("moved");
    } catch (e: unknown) {
        toast.error("Failed to move items", {
            description: getMoveErrorDescription(e),
        });
    } finally {
        isMoving.value = false;
    }
};
</script>

<template>
    <div class="pointer-events-none fixed inset-x-0 bottom-5 z-40 flex justify-center px-4">
        <div
            class="pointer-events-auto flex w-full max-w-4xl flex-col gap-3 rounded-lg border bg-popover p-3 shadow-lg sm:flex-row sm:items-center sm:justify-between"
        >
            <div class="flex min-w-0 items-center gap-3">
                <div class="whitespace-nowrap tabular-nums text-sm font-semibold text-foreground">
                    {{ $t("common.items_selected", { count: itemCount }, `${itemCount} selected`) }}
                </div>
                <div v-if="itemCount > 0" class="hidden truncate text-sm text-muted-foreground sm:block">
                    {{
                        $t(
                            "common.move_items_to",
                            { summary: itemSummary || "selected items" },
                            `Move ${itemSummary || "selected items"} to`,
                        )
                    }}
                </div>
                <div v-else class="hidden truncate text-sm text-muted-foreground sm:block">
                    {{ $t("common.choose_items_to_move", "Choose items to move") }}
                </div>
            </div>

            <div class="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                <Button type="button" variant="outline" size="sm" :disabled="!canSelectVisible || isMoving" @click="emit('toggleVisible')">
                    <CheckSquare />
                    {{
                        allVisibleSelected
                            ? $t("common.deselect_visible", "Deselect visible")
                            : $t("common.select_visible", "Select visible")
                    }}
                </Button>
                <Button
                    v-if="mediaIds.length > 0 && postIds.length === 0"
                    type="button"
                    variant="outline"
                    size="sm"
                    :disabled="isMoving || isLinking"
                    @click="openPostPicker"
                >
                    <Loader2 v-if="isLinking" class="animate-spin text-muted-foreground" />
                    <Link v-else class="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                    {{ $t("common.link_to_post", "Link to Post") }}
                </Button>
                <Button
                    v-if="hasSelectedMedia"
                    type="button"
                    variant="outline"
                    size="sm"
                    :disabled="isMoving || isRegenerating"
                    @click="handleBatchRegenerate"
                >
                    <Loader2 v-if="isRegenerating" class="animate-spin" />
                    <FileImage v-else />
                    {{ $t("media.actions.regenerate_previews") }}
                </Button>
                <Button
                    v-if="hasSelectedRetryableFailure"
                    type="button"
                    variant="outline"
                    size="sm"
                    :disabled="isMoving || isRegenerating || isRetryingSync"
                    @click="handleBatchRetrySync"
                >
                    <Loader2 v-if="isRetryingSync" class="animate-spin" />
                    <RotateCcw v-else />
                    {{ $t("sync.retry") }}
                </Button>
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    :disabled="isMoving || isRegenerating || isQueueingAi"
                    @click="handleBatchQueueAi"
                >
                    <Loader2 v-if="isQueueingAi" class="animate-spin" />
                    <Sparkles v-else />
                    {{ $t("media.actions.queue_ai", "Queue for AI") }}
                </Button>
                <Select :model-value="targetLibraryId" @update:model-value="handleTargetChange">
                    <SelectTrigger class="h-9 w-[220px]">
                        <SelectValue
                            :placeholder="
                                hasTargetLibrary
                                    ? $t('common.choose_library', 'Choose library')
                                    : $t('common.no_target_library', 'No target library')
                            "
                        />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectGroup>
                            <SelectItem v-for="library in targetLibraries" :key="library.id" :value="library.id">
                                {{ library.name }}
                            </SelectItem>
                        </SelectGroup>
                    </SelectContent>
                </Select>
                <Button type="button" size="sm" :disabled="!hasTargetLibrary || itemCount === 0 || isMoving" @click="handleMove">
                    <Loader2 v-if="isMoving" class="animate-spin" />
                    <MoveRight v-else />
                    {{ $t("common.move", "Move") }}
                </Button>
                <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    :disabled="isMoving"
                    :aria-label="$t('common.clear_all')"
                    @click="emit('cancel')"
                >
                    <X />
                </Button>
            </div>
        </div>
    </div>

    <!-- Picker Dialog to select Post -->
    <Dialog v-model:open="isPostPickerOpen">
        <DialogContent class="max-w-md p-6">
            <DialogHeader>
                <DialogTitle>Link Media to Post</DialogTitle>
                <DialogDescription> Select a post to attach the {{ mediaIds.length }} selected media assets. </DialogDescription>
            </DialogHeader>

            <div class="py-4">
                <div v-if="isLoadingPosts" class="flex justify-center p-6">
                    <Loader2 class="w-8 h-8 animate-spin text-muted-foreground" />
                </div>
                <div v-else-if="postsList.length === 0" class="text-center p-6 text-muted-foreground text-sm">
                    No posts available in this library.
                </div>
                <div v-else class="space-y-2">
                    <Label for="target-post-select">Select Target Post</Label>
                    <Select v-model="selectedPostIdForLink">
                        <SelectTrigger id="target-post-select">
                            <SelectValue placeholder="Select a post" />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem v-for="post in postsList" :key="post.id" :value="post.id">
                                {{ post.title || "Untitled Post" }}
                            </SelectItem>
                        </SelectContent>
                    </Select>
                </div>
            </div>

            <DialogFooter>
                <Button variant="outline" @click="isPostPickerOpen = false">Cancel</Button>
                <Button :disabled="!selectedPostIdForLink || isLinking" @click="handleLinkToPost">Link Media</Button>
            </DialogFooter>
        </DialogContent>
    </Dialog>
</template>
