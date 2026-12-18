<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import {
    AlertTriangle,
    ChevronLeft,
    ChevronRight,
    Download,
    FileImage,
    FileX,
    Film,
    Layers,
    Link as LinkIcon,
    Loader2,
    Maximize2,
    Minimize2,
    MoreHorizontal,
    Music,
    Plus,
    SlidersHorizontal,
    User,
    X,
} from "@lucide/vue";
import { FocusScope } from "reka-ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useQueryClient } from "@tanstack/vue-query";
import { toast } from "vue-sonner";
import {
    usePostContextQuery,
    usePostConversationQuery,
    usePostDetailQuery,
    usePostListQuery,
    usePostMediaQuery,
    type SeedMedia,
} from "@/queries/posts";
import { postKeys } from "@/queries/keys";
import { usePostRoute } from "@/composables/usePostFilters";
import { SWIPE_GAP_PX } from "@/composables/useSwipeNavigation";
import { apiErrorMessage, apiErrorStatus, useApi } from "@/composables/useApi";
import type { ApiResponse } from "@/types/api";
import {
    MediaType,
    type AttachMediaResult,
    type MediaDetail,
    type PostCover,
    type PostMediaPage,
    type ReorderMediaResult,
    type TrashMediaResult,
    type UnbindMediaResult,
} from "@/types/post";
import { usePrefetchMediaDetail, useSetRating } from "@/queries/ratings";
import { useMediaDownload } from "@/composables/useMediaDownload";
import { useOriginalImageControl } from "@/composables/useOriginalImageControl";
import OriginalImageControl from "./OriginalImageControl.vue";
import { ratingForKey } from "@/utils/rating-keys";
import OrphanMediaPickerDialog from "./OrphanMediaPickerDialog.vue";
import MediaInspector from "./MediaInspector.vue";
import MediaContextMenu from "./MediaContextMenu.vue";
import NotesPanel from "./note/NotesPanel.vue";
import RatingBadge from "./rating/RatingBadge.vue";
import PostSyncProblems from "./PostSyncProblems.vue";
import PostContextCards from "./PostContextCards.vue";
import PostReadingColumn from "./PostReadingColumn.vue";
import MediaLightbox from "./MediaLightbox.vue";
import { postLayout } from "@/utils/post-context";
import type { InlineImageLightboxItem } from "@/utils/markdown";

const { selectedPostId, closePost } = usePostRoute();
const { t } = useI18n();
const queryClient = useQueryClient();
const prefetchMediaDetail = usePrefetchMediaDetail();

// The grid on /posts shows the same list, so this shares its query rather than loading it again.
const { posts } = usePostListQuery({ enabled: () => !!selectedPostId.value });
const detailQuery = usePostDetailQuery(selectedPostId);
const { isLoadingError: isPostLoadError, refetch: refetchPost } = detailQuery;
const isPostNotFound = computed(() => {
    if (!isPostLoadError.value) return false;
    const status = apiErrorStatus(detailQuery.error.value);
    return status === 404 || status === 400;
});
const listPost = computed(() => posts.value.find((post) => post.id === selectedPostId.value) ?? null);
const selectedPost = computed(() => {
    const detailPost = detailQuery.data.value;
    if (!detailPost || !listPost.value || (listPost.value.media?.length ?? 0) === 0) {
        return detailPost || listPost.value || null;
    }
    // The detail endpoint intentionally omits media. Keep the list preview mounted
    // while the full media query upgrades it to the original asset.
    return { ...listPost.value, ...detailPost, media: listPost.value.media };
});

const mediaQuery = usePostMediaQuery(selectedPostId, () => listPost.value?.media);
const {
    list: postMediaList,
    page: mediaPage,
    total: mediaTotal,
    totalPages: mediaTotalPages,
    isLoading: isLoadingMediaList,
    keyword: mediaKeyword,
    type: mediaTypeFilter,
} = mediaQuery;

const filterMedia = (filter: { keyword?: string; type?: MediaType | "" }) => {
    if (filter.keyword !== undefined) mediaKeyword.value = filter.keyword;
    if (filter.type !== undefined) mediaTypeFilter.value = filter.type || undefined;
    mediaPage.value = 1;
};
const contextQuery = usePostContextQuery(selectedPostId);
const conversationQuery = usePostConversationQuery(selectedPostId);
useServerPrefetch(detailQuery, mediaQuery, contextQuery, conversationQuery);

/**
 * The reading layout or the stage (DESIGN.md "Post detail"). Zhihu questions, answers and articles always read as
 * text; a post with media waits for its context, since its author's thread can make it a reading post, and a failed
 * context load leaves it on the stage.
 */
const layout = computed(() => {
    const detail = detailQuery.data.value;
    const kind = detail?.kind ?? listPost.value?.kind;
    const mediaCount = detail?.media_count ?? listPost.value?.media?.length;
    const threadLength = contextQuery.data.value?.thread.length ?? (contextQuery.isError.value ? 0 : null);
    return postLayout({ kind, mediaCount, threadLength });
});

/** The post whose media the lightbox shows: the opened post or one in its context (reading layout only). */
const lightbox = ref<{ postId: string; mediaId: string; previewMedia?: SeedMedia[] } | null>(null);
const inlineLightbox = ref<{ postId: string; eid: string; items: InlineImageLightboxItem[] } | null>(null);
const coverLightbox = ref<{ postId: string; cover: PostCover; title?: string | null } | null>(null);
const openLightbox = (postId: string, mediaId: string, previewMedia?: SeedMedia[]) => {
    lightbox.value = { postId, mediaId, previewMedia };
};
const openInlineLightbox = (postId: string, eid: string, items: InlineImageLightboxItem[]) => {
    inlineLightbox.value = { postId, eid, items };
};
const openCoverLightbox = (postId: string, cover: PostCover, title?: string | null) => {
    coverLightbox.value = { postId, cover, title };
};
/** An edit in the lightbox changes that post's media, and the previews the opened post's context shows of them. */
const handleLightboxChanged = async (postId: string) => {
    await Promise.all([
        refreshPostData(postId),
        selectedPostId.value ? queryClient.invalidateQueries({ queryKey: postKeys.context(selectedPostId.value) }) : null,
        selectedPostId.value ? queryClient.invalidateQueries({ queryKey: postKeys.conversation(selectedPostId.value) }) : null,
    ]);
};
/**
 * A panel that opens focuses its first control. In the reading layout that can be the note field, which would take the
 * 1–5 keys meant for the post, so the panel itself takes focus there.
 */
const handleMountAutoFocus = (event: Event) => {
    if (layout.value === "stage") return;
    event.preventDefault();
    panelRef.value?.focus();
};
/** The reading layout keeps the post's media in the column; the inspector switches to a media only when asked. */
const showFocusToggle = computed(() => !!currentMedia.value && (layout.value === "stage" || focus.value === "media"));

const refreshPostData = async (postId: string) => {
    await Promise.all([
        queryClient.invalidateQueries({ queryKey: postKeys.detail(postId) }),
        queryClient.invalidateQueries({ queryKey: postKeys.lists() }),
        queryClient.invalidateQueries({ queryKey: postKeys.media(postId) }),
    ]);
};

const activeMediaId = ref<string | null>(null);
const currentIndex = ref(0);
const isManagingMedia = ref(false);
/** What the inspector shows: the post, or the media on the stage, which it then follows. */
const focus = ref<"post" | "media">("post");
const mediaInspectorTab = ref<"details" | "files">("details");
const isMediaOnly = ref(false);
const isMobile = ref(false);
const isMounted = ref(false);

/**
 * Stage chrome (header, nav arrows) is always shown in the split view. In immersive mode it
 * auto-hides only while a video plays, matching the player's own controls; a tap on an image toggles it.
 */
const CHROME_IDLE_DELAY = 2500;
const isChromeHidden = ref(false);
const isVideoPlaying = ref(false);
const isChromeVisible = computed(() => !isMediaOnly.value || !isChromeHidden.value);

let idleTimer: ReturnType<typeof setTimeout> | null = null;

const clearIdleTimer = () => {
    if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
    }
};

const showChrome = () => {
    isChromeHidden.value = false;
    clearIdleTimer();
    if (isMediaOnly.value && isVideoPlaying.value) {
        idleTimer = setTimeout(() => {
            isChromeHidden.value = true;
        }, CHROME_IDLE_DELAY);
    }
};

const handleStageActivity = () => {
    if (isMediaOnly.value && isVideoPlaying.value) showChrome();
};

const handlePlayerPlay = () => {
    isVideoPlaying.value = true;
    showChrome();
};

const handlePlayerPause = () => {
    isVideoPlaying.value = false;
    showChrome();
};

const currentMedia = computed<MediaDetail | null>(() => {
    const activeMedia = postMediaList.value.find((media) => media.id === activeMediaId.value);
    return activeMedia ?? postMediaList.value[0] ?? null;
});
const currentPosition = computed(() => currentMedia.value?.position ?? 0);
const mediaCounter = computed(() => (mediaTotal.value > 0 ? `${currentPosition.value + 1} / ${mediaTotal.value}` : "0 / 0"));
const currentMediaTitle = computed(() => currentMedia.value?.title || t("post_detail.media_item", { number: currentPosition.value + 1 }));
const displayMediaTitle = computed(() => {
    const title = currentMedia.value?.title?.trim();
    if (!title) {
        return t("post_detail.media_item", { number: currentPosition.value + 1 });
    }
    // If title looks like an internal snowflake ID or long hex string
    if (/^\d{10,}$/.test(title) || /^[a-f0-9]{24,}$/i.test(title)) {
        return t("post_detail.media_item", { number: currentPosition.value + 1 });
    }
    return title;
});
// Navigation loops, so either way is open once there is more than one item.
const canPrevious = computed(() => mediaTotal.value > 1);
const canNext = computed(() => mediaTotal.value > 1);
const platformLabel = computed(() => t(`platforms.${selectedPost.value?.platform || "UNKNOWN"}`));
const isZoomableMedia = computed(() => currentMedia.value?.type === MediaType.IMAGE || currentMedia.value?.type === MediaType.LIVE_PHOTO);
const isImageContextMenuMedia = (media: MediaDetail | null | undefined) =>
    media?.type === MediaType.IMAGE || media?.type === MediaType.LIVE_PHOTO;
const formatMediaType = (type?: MediaType | null) => getMediaTypeLabel(type, t);

const postMediaListWithPreview = computed(() =>
    postMediaList.value.map((item) => ({
        ...item,
        previewUrl: previewThumbnailUrl(item.previews),
    })),
);

const mediaCardRefs = new Map<string, HTMLElement>();
const setMediaCardRef = (id: string, el: unknown) => {
    if (el instanceof HTMLElement) mediaCardRefs.set(id, el);
    else mediaCardRefs.delete(id);
};
watch(activeMediaId, (id) => {
    if (!id) return;
    nextTick(() => {
        mediaCardRefs.get(id)?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
    });
});

const currentOriginal = computed(() => (currentMedia.value ? mainOriginal(currentMedia.value) : undefined));
const { isDownloading, downloadOriginal } = useMediaDownload();
const { originalRequested, showOriginalButton, isOriginalLoading, formattedOriginalSize, requestOriginal, handleOriginalStateChange } =
    useOriginalImageControl(
        () => currentMedia.value?.id,
        () => currentOriginal.value?.size,
    );

const downloadCurrentMedia = async () => {
    const media = currentMedia.value;
    const original = currentOriginal.value;
    if (!media || !original) return;
    await downloadOriginal(media.id, original.id);
};

const isOrphanPickerOpen = ref(false);
const isCreateMediaOpen = ref(false);

// Images zoom on the stage by gesture (pinch, wheel, double-click); there are no zoom controls.
const zoomLevel = ref(1);

const MIN_ZOOM = 1;
const MAX_FIT_ZOOM = 5;

// Zoom is relative to the fitted image; fitScale converts it to the image's natural pixels.
const fitScale = ref<number | null>(null);
const maxZoom = computed(() => Math.max(MAX_FIT_ZOOM, fitScale.value ? 1 / fitScale.value : 0));

const handleZoomChange = (level: number) => {
    zoomLevel.value = Number.isFinite(level) ? Math.min(maxZoom.value, Math.max(MIN_ZOOM, Math.round(level * 100) / 100)) : 1;
};

// Each item starts fitted to the stage.
watch(activeMediaId, () => {
    zoomLevel.value = 1;
    isVideoPlaying.value = false;
    showChrome();
});

watch(isMediaOnly, showChrome);

watch(layout, (nextLayout) => {
    if (nextLayout !== "stage") isMediaOnly.value = false;
});

const openMediaInspector = (mediaId?: string, tab: "details" | "files" = "details") => {
    if (mediaId) selectMedia(mediaId);
    if (!currentMedia.value && !mediaId) return;
    mediaInspectorTab.value = tab;
    focus.value = "media";
};

const handleAiSearch = (term: string) => {
    void navigateTo({ path: "/", query: { keyword: term } });
};

const resetViewState = () => {
    lightbox.value = null;
    inlineLightbox.value = null;
    coverLightbox.value = null;
    currentIndex.value = 0;
    activeMediaId.value = null;
    isManagingMedia.value = false;
    focus.value = "post";
    mediaInspectorTab.value = "details";
    isMediaOnly.value = false;
};

watch(
    selectedPostId,
    (newId) => {
        if (newId) resetViewState();
    },
    { immediate: true },
);

/** Which end of the media page being loaded to show once it arrives, when navigation crossed a page boundary. */
const landOnEdge = ref<"first" | "last" | null>(null);

const showPageEdge = (targetPage: number, edge: "first" | "last") => {
    if (targetPage !== mediaPage.value) {
        landOnEdge.value = edge;
        mediaPage.value = targetPage;
        return;
    }
    const list = postMediaList.value;
    const media = edge === "first" ? list[0] : list[list.length - 1];
    if (media) selectMedia(media.id);
};

/** Keeps the active media within the loaded page, landing on the edge that navigation asked for. */
const syncActiveMedia = (newList: typeof postMediaList.value) => {
    const edge = landOnEdge.value;
    if (edge && newList.length > 0 && !mediaQuery.isPlaceholderData.value) {
        landOnEdge.value = null;
        const media = edge === "first" ? newList[0] : newList[newList.length - 1];
        activeMediaId.value = media?.id ?? null;
        currentIndex.value = edge === "first" ? 0 : newList.length - 1;
        return;
    }

    if (newList.length === 0) {
        activeMediaId.value = null;
        currentIndex.value = 0;
        return;
    }

    const activeIndex = newList.findIndex((media) => media.id === activeMediaId.value);
    if (activeIndex === -1) {
        activeMediaId.value = newList[0]?.id || null;
        currentIndex.value = 0;
    } else {
        currentIndex.value = activeIndex;
    }
};
watch(postMediaList, syncActiveMedia);

const selectMedia = (mediaId: string) => {
    const index = postMediaList.value.findIndex((media) => media.id === mediaId);
    const media = postMediaList.value[index];
    if (!media) return;

    currentIndex.value = index;
    activeMediaId.value = media.id;
};

const previousMedia = async () => {
    if (isLoadingMediaList.value) return;
    const index = postMediaList.value.findIndex((media) => media.id === activeMediaId.value);
    if (index > 0) {
        const previous = postMediaList.value[index - 1];
        if (previous) selectMedia(previous.id);
        return;
    }

    if (mediaPage.value > 1) {
        showPageEdge(mediaPage.value - 1, "last");
        return;
    }

    // Before the first item: loop to the last one.
    if (mediaTotal.value > 1) showPageEdge(mediaTotalPages.value, "last");
};

const nextMedia = async () => {
    if (isLoadingMediaList.value) return;
    const index = postMediaList.value.findIndex((media) => media.id === activeMediaId.value);
    if (index >= 0 && index < postMediaList.value.length - 1) {
        const next = postMediaList.value[index + 1];
        if (next) selectMedia(next.id);
        return;
    }

    if (mediaPage.value < mediaTotalPages.value) {
        showPageEdge(mediaPage.value + 1, "first");
        return;
    }

    // Past the last item: loop to the first one.
    if (mediaTotal.value > 1) showPageEdge(1, "first");
};

/**
 * The swipe strip: the current item with its neighbours beside it. Slots are keyed by media, so after a swipe the
 * neighbour that slid in becomes the current viewer in place and keeps what it already painted. Within one page the
 * strip wraps around like the navigation; across a page boundary it shows the gap until that page loads.
 */
const stripSlots = computed(() => {
    const list = postMediaList.value;
    const current = currentMedia.value;
    const index = list.findIndex((media) => media.id === current?.id);
    // No item yet: a single current slot shows the loading or empty state.
    if (!current || index < 0) return [{ key: "current", media: current, position: 0 }];

    const wraps = mediaTotalPages.value === 1;
    const at = (i: number) => (wraps ? list[(i + list.length) % list.length] : list[i]);
    const previous = at(index - 1);
    const next = at(index + 1);
    const slots = [{ key: current.id, media: current, position: 0 }];
    if (previous && previous.id === next?.id) {
        // Two items: the other one waits on whichever side the swipe pulls from.
        if (previous.id !== current.id) {
            slots.push({ key: previous.id, media: previous, position: swipeDirection.value === "previous" ? -1 : 1 });
        }
        return slots;
    }
    if (previous && previous.id !== current.id) slots.unshift({ key: previous.id, media: previous, position: -1 });
    if (next && next.id !== current.id) slots.push({ key: next.id, media: next, position: 1 });
    return slots;
});

const swipeAreaRef = ref<HTMLElement | null>(null);
// The open panel: the post, or the loading / error state of a linked post.
const panelRef = ref<HTMLElement | null>(null);
const {
    style: swipeStyle,
    isDragging: isSwiping,
    direction: swipeDirection,
} = useSwipeNavigation(swipeAreaRef, {
    // A zoomed-in image pans under drags instead.
    enabled: () => zoomLevel.value <= 1 && !isLoadingMediaList.value,
    canPrevious: () => canPrevious.value,
    canNext: () => canNext.value,
    navigate: (direction) => (direction === "next" ? nextMedia() : previousMedia()),
});

// Below the swipe setup: the strip reads the swipe direction, and this runs at once.
watch(
    [selectedPostId, stripSlots],
    ([postId, slots]) => {
        if (!postId) return;
        for (const slot of slots) {
            if (slot.media?.id) prefetchMediaDetail(slot.media.id);
        }
    },
    { immediate: true },
);

const enterMediaOnly = () => {
    if (currentMedia.value && layout.value === "stage") isMediaOnly.value = true;
};

// Only images and live photos emit this; a tap on a video belongs to the player (play / pause).
const handleMediaClick = () => {
    if (!isMediaOnly.value) {
        enterMediaOnly();
        return;
    }
    clearIdleTimer();
    isChromeHidden.value = !isChromeHidden.value;
};

const leaveMediaOnly = () => {
    isMediaOnly.value = false;
};

const closeDetail = () => {
    if (typeof document !== "undefined" && document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
    }
    isMediaOnly.value = false;
    closePost();
};

const { mutate: setRating } = useSetRating();
const ratePost = (value: number | null) => {
    const postId = selectedPost.value?.id;
    if (postId) setRating({ type: "post", id: postId, value });
};
const rateCurrentMedia = (value: number | null) => {
    const mediaId = currentMedia.value?.id;
    if (mediaId) setRating({ type: "media", id: mediaId, value });
};

/** A media trashed from its inspector leaves the post; the stage moves on to another item. */
const handleInspectorTrashed = async (mediaId: string) => {
    const postId = selectedPost.value?.id;
    if (activeMediaId.value === mediaId) activeMediaId.value = null;
    if (postId) await refreshPostData(postId);
};

// With no media the media focus has nothing to show.
watch(
    () => postMediaList.value.length,
    (length) => {
        if (length === 0) {
            focus.value = "post";
            isMediaOnly.value = false;
        }
    },
);

const handleResize = () => {
    isMobile.value = window.innerWidth < 768;
};

const handleKeydown = (event: KeyboardEvent) => {
    handleStageActivity();
    if (
        event.defaultPrevented ||
        isOrphanPickerOpen.value ||
        isCreateMediaOpen.value ||
        lightbox.value ||
        inlineLightbox.value ||
        coverLightbox.value
    )
        return;
    const target = event.target;
    // Menus and dialogs opened from the panel are portaled outside it and handle their own keys.
    if (target instanceof Node && target !== document.body && !panelRef.value?.contains(target)) return;
    if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLElement && target.isContentEditable)
    ) {
        return;
    }
    // Focus often sits on a button in the panel (the first one when it opens from the grid). Plain buttons have no
    // use for the arrows; controls that do, such as the tab strip, handle them first and prevent the default.

    if (event.key === "Escape") {
        if (isMediaOnly.value) leaveMediaOnly();
        else if (focus.value === "media") focus.value = "post";
        else if (isManagingMedia.value) isManagingMedia.value = false;
        else closeDetail();
    } else if (event.key === "ArrowLeft" && layout.value === "stage") {
        previousMedia();
    } else if (event.key === "ArrowRight" && layout.value === "stage") {
        nextMedia();
    } else if ((event.key === "i" || event.key === "I") && !event.metaKey && !event.ctrlKey && !event.altKey && layout.value === "stage") {
        if (isMediaOnly.value || !currentMedia.value) return;
        focus.value = focus.value === "media" ? "post" : "media";
    } else if (ratingForKey(event) !== undefined) {
        const rating = ratingForKey(event)!;
        if (isMediaOnly.value || focus.value === "media") rateCurrentMedia(rating);
        else ratePost(rating);
    } else {
        return;
    }
    // Handled here, so other window listeners leave the key alone.
    event.preventDefault();
};

onMounted(() => {
    // FocusScope sets up its trap and initial focus only for panels opened in the browser. For a panel
    // the server rendered, trapping starts here, and focus moves in once.
    isMounted.value = true;
    if (panelRef.value && !panelRef.value.contains(document.activeElement)) panelRef.value.focus();
    // Such a panel also got its media with the page, so the watcher never saw them arrive. Picking the active one
    // here, after hydration, keeps the first client render equal to the server's.
    syncActiveMedia(postMediaList.value);
    handleResize();
    window.addEventListener("resize", handleResize);
    window.addEventListener("keydown", handleKeydown);
});

onUnmounted(() => {
    window.removeEventListener("resize", handleResize);
    window.removeEventListener("keydown", handleKeydown);
    clearIdleTimer();
});

const copyLink = async () => {
    const postId = selectedPost.value?.id;
    if (!postId) return;

    try {
        await navigator.clipboard.writeText(`${window.location.origin}/posts/${postId}`);
        toast.success(t("post_detail.toasts.copy_success"));
    } catch {
        toast.error(t("post_detail.toasts.copy_failed"));
    }
};

async function attachMediaIds(mediaIds: string[]) {
    const postId = selectedPost.value?.id;
    if (!postId || mediaIds.length === 0) return false;

    try {
        const response = await useApi<ApiResponse<AttachMediaResult>>(`/post/${postId}/bind_media`, {
            method: "POST",
            body: { media_ids: mediaIds },
        });

        if (!response.success || !response.data?.success) {
            throw new Error(response.message || t("post_detail.toasts.attach_failed"));
        }

        await refreshPostData(postId);
        return true;
    } catch (error: unknown) {
        toast.error(t("post_detail.toasts.attach_failed"), { description: apiErrorMessage(error, t("common.load_error.hint")) });
    }
    return false;
}

const handleAttachOrphans = async (mediaIds: string[]) => {
    if (await attachMediaIds(mediaIds)) {
        toast.success(t("post_detail.toasts.attach_success"));
        isOrphanPickerOpen.value = false;
    }
};

const handleUploadMediaCreated = async (media: { id: string; title: string }) => {
    isCreateMediaOpen.value = false;
    if (await attachMediaIds([media.id])) {
        toast.success(t("post_detail.toasts.create_attach_success", { title: media.title }));
    }
};

const handleShiftMedia = async (mediaId: string, direction: "left" | "right") => {
    const postId = selectedPost.value?.id;
    if (!postId || mediaTotal.value <= 0) return;

    try {
        const response = await useApi<ApiResponse<PostMediaPage>>(`/post/${postId}/media`, {
            query: { limit: mediaTotal.value },
        });

        if (!response.success || !response.data) {
            throw new Error(response.message || t("post_detail.toasts.reorder_failed"));
        }

        const allMedia = [...response.data.list];
        const index = allMedia.findIndex((media) => media.id === mediaId);
        const targetIndex = direction === "left" ? index - 1 : index + 1;
        if (index < 0 || targetIndex < 0 || targetIndex >= allMedia.length) return;

        const current = allMedia[index];
        const target = allMedia[targetIndex];
        if (!current || !target) return;

        allMedia[index] = target;
        allMedia[targetIndex] = current;

        const reorderResponse = await useApi<ApiResponse<ReorderMediaResult>>(`/post/${postId}/media/reorder`, {
            method: "POST",
            body: { media_ids: allMedia.map((media) => media.id) },
        });

        if (!reorderResponse.success || !reorderResponse.data?.success) {
            throw new Error(reorderResponse.message || t("post_detail.toasts.reorder_failed"));
        }

        toast.success(t("post_detail.toasts.reorder_success"));
        await refreshPostData(postId);
    } catch (error: unknown) {
        toast.error(t("post_detail.toasts.reorder_failed"), { description: apiErrorMessage(error, t("common.load_error.hint")) });
    }
};

const handleUnlinkMedia = async (mediaId: string) => {
    const postId = selectedPost.value?.id;
    if (!postId) return;

    try {
        const response = await useApi<ApiResponse<UnbindMediaResult>>(`/post/${postId}/media/${mediaId}/remove`, { method: "POST" });
        if (!response.success || !response.data?.success) {
            throw new Error(response.message || t("post_detail.toasts.unlink_failed"));
        }

        toast.success(t("post_detail.toasts.unlink_success"));
        if (activeMediaId.value === mediaId) activeMediaId.value = null;
        await refreshPostData(postId);
    } catch (error: unknown) {
        toast.error(t("post_detail.toasts.unlink_failed"), { description: apiErrorMessage(error, t("common.load_error.hint")) });
    }
};

const handleTrashMedia = async (mediaId: string) => {
    const postId = selectedPost.value?.id;
    if (!postId) return;

    try {
        const response = await useApi<ApiResponse<TrashMediaResult>>(`/media/trash/${mediaId}`, { method: "POST" });
        if (!response.success || !response.data || response.data.mediaUpdated < 1) {
            throw new Error(response.message || t("post_detail.toasts.trash_failed"));
        }

        toast.success(t("post_detail.toasts.trash_success"));
        if (activeMediaId.value === mediaId) activeMediaId.value = null;
        await refreshPostData(postId);
    } catch (error: unknown) {
        toast.error(t("post_detail.toasts.trash_failed"), { description: apiErrorMessage(error, t("common.load_error.hint")) });
    }
};

const pendingUnlinkMediaId = ref<string | null>(null);
const pendingTrashMediaId = ref<string | null>(null);
const isUnlinking = ref(false);
const isTrashing = ref(false);

const requestUnlinkMedia = (mediaId: string) => {
    pendingUnlinkMediaId.value = mediaId;
};

const requestTrashMedia = (mediaId: string) => {
    pendingTrashMediaId.value = mediaId;
};

const confirmUnlinkMedia = async () => {
    if (!pendingUnlinkMediaId.value) return;
    isUnlinking.value = true;
    try {
        await handleUnlinkMedia(pendingUnlinkMediaId.value);
    } finally {
        isUnlinking.value = false;
        pendingUnlinkMediaId.value = null;
    }
};

const confirmTrashMedia = async () => {
    if (!pendingTrashMediaId.value) return;
    isTrashing.value = true;
    try {
        await handleTrashMedia(pendingTrashMediaId.value);
    } finally {
        isTrashing.value = false;
        pendingTrashMediaId.value = null;
    }
};
</script>

<template>
    <!-- Focus moves into the panel, stays there, and returns to what opened it on close.
         tabindex=-1 lets the panel itself hold focus when nothing inside has taken it yet. -->
    <FocusScope v-if="selectedPost" as-child loop :trapped="isMounted" @mount-auto-focus="handleMountAutoFocus">
        <div
            ref="panelRef"
            tabindex="-1"
            class="fixed inset-0 z-[150] flex flex-col overflow-y-auto md:flex-row md:overflow-hidden text-foreground pointer-events-auto outline-none"
            :class="layout === 'stage' ? 'bg-black' : 'bg-background'"
            role="dialog"
            aria-modal="true"
            :aria-label="$t('post_detail.title')"
        >
            <!-- Mobile Top Bar (< 768px): Sits at the top on narrow screens -->
            <header
                v-if="!isMediaOnly"
                class="sticky top-0 z-10 flex md:hidden shrink-0 items-center justify-between border-b bg-background px-4 pt-[env(safe-area-inset-top)] h-[calc(3.5rem+env(safe-area-inset-top))] text-foreground"
            >
                <div class="flex min-w-0 items-center gap-3">
                    <button
                        type="button"
                        class="-ml-1.5 flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground transition cursor-pointer"
                        :title="$t('post_detail.close')"
                        :aria-label="$t('post_detail.close')"
                        @click="closeDetail"
                    >
                        <ChevronLeft class="h-5 w-5" />
                    </button>
                    <div
                        class="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full border bg-muted text-muted-foreground"
                    >
                        <img
                            v-if="selectedPost.author_avatar_url"
                            :src="selectedPost.author_avatar_url"
                            :alt="selectedPost.author || $t('post_detail.reading.unknown_author')"
                            class="h-full w-full object-cover"
                        />
                        <User v-else class="h-4 w-4" />
                    </div>
                    <div class="min-w-0">
                        <h2 class="truncate text-sm font-semibold text-foreground">
                            {{ $t("common.post_info") }}
                        </h2>
                        <p class="truncate text-xs text-muted-foreground">
                            <template v-if="selectedPost.author">
                                {{ selectedPost.author }} <span class="text-muted-foreground">·</span>
                            </template>
                            {{ platformLabel }}
                        </p>
                    </div>
                </div>
                <div class="flex items-center gap-1">
                    <button
                        type="button"
                        class="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground transition cursor-pointer"
                        :title="$t('common.copy_link')"
                        :aria-label="$t('common.copy_link')"
                        @click="copyLink"
                    >
                        <LinkIcon class="h-4 w-4" />
                    </button>
                    <button
                        v-if="layout === 'stage' && currentMedia"
                        type="button"
                        class="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground transition cursor-pointer"
                        :title="$t('post_detail.media_fullscreen')"
                        :aria-label="$t('post_detail.media_fullscreen')"
                        @click="enterMediaOnly"
                    >
                        <Maximize2 class="h-4 w-4" />
                    </button>
                    <DropdownMenu v-if="currentOriginal">
                        <DropdownMenuTrigger as-child>
                            <button
                                type="button"
                                class="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground transition cursor-pointer"
                                :title="$t('common.more')"
                                :aria-label="$t('common.more')"
                            >
                                <MoreHorizontal class="h-4 w-4" />
                            </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" class="z-[200]">
                            <DropdownMenuItem class="cursor-pointer" :disabled="isDownloading" @click="downloadCurrentMedia">
                                <Loader2 v-if="isDownloading" class="animate-spin" />
                                <Download v-else />
                                {{ $t("post_detail.download_original") }}
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                </div>
            </header>

            <!-- Reading layout: the post and its conversation in a column, beside the details inspector -->
            <section v-if="layout === 'reading'" class="min-w-0 bg-background md:flex-1 md:overflow-y-auto scrollbar-thin">
                <PostReadingColumn
                    :post="selectedPost"
                    :media="postMediaList"
                    :media-total="mediaTotal"
                    :context="contextQuery.data.value"
                    :is-context-error="contextQuery.isError.value"
                    @open-media="openLightbox"
                    @open-inline-image="openInlineLightbox"
                    @open-cover="openCoverLightbox"
                    @retry-context="contextQuery.refetch()"
                />
            </section>

            <!-- Media stage: split view, or immersive fullscreen when the details inspector is hidden -->
            <section
                v-else-if="layout === 'stage'"
                class="dark relative isolate flex min-w-0 flex-col overflow-hidden bg-black text-foreground select-none"
                :class="!isMediaOnly ? 'h-[42vh] flex-none md:h-full md:flex-1' : 'h-full flex-1'"
                @pointermove="handleStageActivity"
                @pointerdown="handleStageActivity"
            >
                <!-- The swipe surface stays put while only the content inside it slides, so it keeps every event of a gesture -->
                <div
                    ref="swipeAreaRef"
                    class="relative flex min-h-0 flex-1 overflow-hidden touch-pan-y"
                    :class="{ 'cursor-grabbing **:cursor-grabbing': isSwiping }"
                >
                    <div class="absolute inset-0" :style="swipeStyle">
                        <!-- Each slot positions its own wrapper: the viewer's root is relative and would win over a passed class -->
                        <div
                            v-for="slot in stripSlots"
                            :key="slot.key"
                            class="absolute inset-0"
                            :style="
                                slot.position
                                    ? { transform: `translateX(calc(${slot.position * 100}% + ${slot.position * SWIPE_GAP_PX}px))` }
                                    : undefined
                            "
                            :inert="slot.position !== 0"
                            :aria-hidden="slot.position !== 0 || undefined"
                        >
                            <!-- Previews emit nothing: they have no player, no gestures, and report their fit scale once current -->
                            <MediaContextMenu
                                :enabled="slot.position === 0 && isImageContextMenuMedia(slot.media)"
                                :media-id="slot.media?.id"
                                :original-id="slot.position === 0 ? currentOriginal?.id : undefined"
                                :original-url="slot.position === 0 ? currentOriginal?.url : undefined"
                            >
                                <UniversalMediaViewer
                                    :media="slot.media"
                                    :preview="slot.position !== 0"
                                    :is-loading="slot.position === 0 && isLoadingMediaList"
                                    :interactive="slot.position === 0 && isZoomableMedia"
                                    :hide-badge="false"
                                    :zoom="slot.position === 0 ? zoomLevel : 1"
                                    :max-zoom="maxZoom"
                                    :load-original="slot.position === 0 && originalRequested"
                                    @update:load-original="if (slot.position === 0) originalRequested = $event;"
                                    @original-state-change="if (slot.position === 0) handleOriginalStateChange($event);"
                                    @zoom-change="handleZoomChange"
                                    @fit-scale-change="fitScale = $event"
                                    @click-media="handleMediaClick"
                                    @play="handlePlayerPlay"
                                    @pause="handlePlayerPause"
                                />
                            </MediaContextMenu>
                        </div>
                    </div>
                </div>

                <!-- Item navigation sits above every media type, so it never depends on the current viewer's state -->
                <button
                    v-if="canPrevious"
                    type="button"
                    class="absolute top-1/2 z-30 flex h-9 w-9 md:h-10 md:w-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/45 text-white/90 backdrop-blur-md shadow-lg transition-[opacity,background-color,scale] duration-200 hover:bg-black/70 hover:text-white active:scale-95 cursor-pointer left-3 md:left-4 pointer-coarse:hidden"
                    :class="isChromeVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'"
                    :title="$t('post_detail.previous_media')"
                    :aria-label="$t('post_detail.previous_media')"
                    @click="previousMedia"
                >
                    <ChevronLeft class="h-5 w-5 -translate-x-px" />
                </button>
                <button
                    v-if="canNext"
                    type="button"
                    class="absolute top-1/2 z-30 flex h-9 w-9 md:h-10 md:w-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/45 text-white/90 backdrop-blur-md shadow-lg transition-[opacity,background-color,scale] duration-200 hover:bg-black/70 hover:text-white active:scale-95 cursor-pointer right-3 md:right-4 pointer-coarse:hidden"
                    :class="isChromeVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'"
                    :title="$t('post_detail.next_media')"
                    :aria-label="$t('post_detail.next_media')"
                    @click="nextMedia"
                >
                    <ChevronRight class="h-5 w-5 translate-x-px" />
                </button>

                <!-- Stage top bar: immersive mode adds exit, title and download; split view keeps only the counter -->
                <header
                    class="pointer-events-none absolute inset-x-0 top-0 z-40 flex items-center justify-between gap-3 px-3 md:px-4 pt-[max(12px,env(safe-area-inset-top))] transition-[opacity,transform] duration-300 ease-out"
                    :class="isChromeVisible ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-3'"
                >
                    <div v-if="isMediaOnly" class="flex min-w-0 items-center gap-2">
                        <button
                            type="button"
                            class="flex size-10 md:size-9 shrink-0 items-center justify-center rounded-full bg-black/45 text-white/90 backdrop-blur-md transition hover:bg-black/70 hover:text-white active:scale-95 cursor-pointer focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                            :class="isChromeVisible ? 'pointer-events-auto' : 'pointer-events-none'"
                            :title="$t('post_detail.exit_fullscreen')"
                            :aria-label="$t('post_detail.exit_fullscreen')"
                            @click="leaveMediaOnly"
                        >
                            <Minimize2 class="h-4 w-4" aria-hidden="true" />
                        </button>
                        <div
                            v-if="currentMedia"
                            class="flex h-10 md:h-9 min-w-0 items-center gap-2 rounded-full bg-black/45 px-3.5 text-xs text-white/90 backdrop-blur-md"
                        >
                            <span class="truncate font-medium">{{ displayMediaTitle }}</span>
                            <span class="shrink-0 text-white/55">{{ formatMediaType(currentMedia.type) }}</span>
                        </div>
                    </div>
                    <span v-else />

                    <div class="flex shrink-0 items-center gap-2">
                        <button
                            v-if="isMediaOnly && currentOriginal"
                            type="button"
                            :disabled="isDownloading"
                            class="flex size-10 md:size-9 items-center justify-center rounded-full bg-black/45 text-white/90 backdrop-blur-md transition hover:bg-black/70 hover:text-white active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                            :class="isChromeVisible ? 'pointer-events-auto' : 'pointer-events-none'"
                            :title="$t('post_detail.download_original')"
                            :aria-label="$t('post_detail.download_original')"
                            @click="downloadCurrentMedia"
                        >
                            <Loader2 v-if="isDownloading" class="h-4 w-4 animate-spin" aria-hidden="true" />
                            <Download v-else class="h-4 w-4" aria-hidden="true" />
                        </button>
                        <div
                            v-if="mediaTotal > 1"
                            class="flex h-10 md:h-9 items-center rounded-full bg-black/45 px-3 font-mono text-xs font-medium tabular-nums text-white/90 backdrop-blur-md"
                        >
                            {{ mediaCounter }}
                        </div>
                    </div>
                </header>

                <!-- Bottom-right original quality control -->
                <div
                    class="pointer-events-none absolute right-3 md:right-4 bottom-[max(0.75rem,env(safe-area-inset-bottom))] md:bottom-4 z-40 transition-[opacity,transform] duration-300 ease-out"
                    :class="isChromeVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-3'"
                >
                    <OriginalImageControl
                        :show="showOriginalButton"
                        :is-loading="isOriginalLoading"
                        :formatted-size="formattedOriginalSize"
                        surface="stage"
                        :interactive="isChromeVisible"
                        @request="requestOriginal"
                    />
                </div>
            </section>

            <!-- A post with media while its context decides between the two layouts -->
            <section v-else class="min-h-[42vh] min-w-0 md:flex-1" aria-busy="true" />

            <!-- Details inspector. It is the right rail in full-screen mode, or bottom panel on mobile. -->
            <section
                v-if="!isMediaOnly"
                class="flex h-full w-full shrink-0 flex-col border-t md:border-t-0 md:border-l bg-background text-foreground flex-1 min-h-96 md:min-h-0 md:flex-none md:w-96 lg:w-[440px] xl:w-[480px]"
            >
                <!-- Inspector Header: switches focus directly between Post and Stage Media without an extra bar -->
                <header
                    class="h-12 md:h-14 shrink-0 items-center justify-between gap-2 border-b bg-background px-4 md:px-5"
                    :class="showFocusToggle ? 'flex' : 'hidden md:flex'"
                >
                    <div
                        v-if="currentMedia && showFocusToggle"
                        role="group"
                        :aria-label="$t('post_detail.inspector_focus')"
                        class="inline-flex h-9 w-full md:w-auto items-center rounded-lg border border-border/60 bg-muted/80 p-1 text-muted-foreground select-none"
                    >
                        <button
                            type="button"
                            :aria-pressed="focus === 'post'"
                            class="inline-flex h-full flex-1 md:flex-initial items-center justify-center gap-1.5 rounded-sm px-3 text-xs whitespace-nowrap transition-[color,background-color,box-shadow,transform] duration-150 cursor-pointer active:scale-[0.96] focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                            :class="
                                focus === 'post'
                                    ? 'border border-border/80 bg-card text-foreground shadow-xs font-semibold'
                                    : 'border border-transparent font-medium text-muted-foreground hover:text-foreground'
                            "
                            @click="focus = 'post'"
                        >
                            {{ $t("post_detail.focus_post") }}
                        </button>
                        <button
                            type="button"
                            :aria-pressed="focus === 'media'"
                            class="inline-flex h-full flex-1 md:flex-initial items-center justify-center gap-1.5 rounded-sm px-3 text-xs whitespace-nowrap transition-[color,background-color,box-shadow,transform] duration-150 cursor-pointer active:scale-[0.96] focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                            :class="
                                focus === 'media'
                                    ? 'border border-border/80 bg-card text-foreground shadow-xs font-semibold'
                                    : 'border border-transparent font-medium text-muted-foreground hover:text-foreground'
                            "
                            @pointerenter="prefetchMediaDetail(currentMedia.id)"
                            @focus="prefetchMediaDetail(currentMedia.id)"
                            @pointerdown="prefetchMediaDetail(currentMedia.id)"
                            @click="openMediaInspector(currentMedia.id, mediaInspectorTab)"
                        >
                            <span>{{ $t("post_detail.focus_media") }}</span>
                            <span
                                v-if="mediaTotal > 1"
                                class="rounded-full px-1.5 py-0.5 font-mono text-[11px] font-medium leading-none tabular-nums transition-colors"
                                :class="focus === 'media' ? 'bg-muted text-foreground/80' : 'bg-background/70 text-muted-foreground'"
                            >
                                {{ currentPosition + 1 }}/{{ mediaTotal }}
                            </span>
                            <span v-if="currentMedia.error_kind" class="size-1.5 shrink-0 rounded-full bg-destructive" aria-hidden="true" />
                        </button>
                    </div>
                    <div v-else class="flex min-w-0 items-center gap-3">
                        <div
                            class="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full border bg-muted text-muted-foreground"
                        >
                            <img
                                v-if="selectedPost.author_avatar_url"
                                :src="selectedPost.author_avatar_url"
                                :alt="selectedPost.author || $t('post_detail.reading.unknown_author')"
                                class="h-full w-full object-cover"
                            />
                            <User v-else class="h-4 w-4" />
                        </div>
                        <div class="min-w-0">
                            <h2 class="truncate text-sm font-semibold text-foreground">
                                {{ $t("common.post_info") }}
                            </h2>
                            <p class="truncate text-xs text-muted-foreground">
                                <template v-if="selectedPost.author">
                                    {{ selectedPost.author }} <span class="text-muted-foreground">·</span>
                                </template>
                                {{ platformLabel }}
                            </p>
                        </div>
                    </div>

                    <div class="hidden md:flex items-center gap-1 shrink-0">
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            class="text-muted-foreground hover:text-foreground cursor-pointer"
                            :title="$t('common.copy_link')"
                            :aria-label="$t('common.copy_link')"
                            @click="copyLink"
                        >
                            <LinkIcon />
                        </Button>
                        <Button
                            v-if="layout === 'stage' && currentMedia"
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            class="text-muted-foreground hover:text-foreground cursor-pointer"
                            :title="$t('post_detail.media_fullscreen')"
                            :aria-label="$t('post_detail.media_fullscreen')"
                            @click="enterMediaOnly"
                        >
                            <Maximize2 />
                        </Button>
                        <DropdownMenu v-if="currentOriginal">
                            <DropdownMenuTrigger as-child>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-sm"
                                    class="text-muted-foreground hover:text-foreground cursor-pointer"
                                    :title="$t('common.more')"
                                    :aria-label="$t('common.more')"
                                >
                                    <MoreHorizontal />
                                </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" class="z-[200]">
                                <DropdownMenuItem class="cursor-pointer" :disabled="isDownloading" @click="downloadCurrentMedia">
                                    <Loader2 v-if="isDownloading" class="animate-spin" />
                                    <Download v-else />
                                    {{ $t("post_detail.download_original") }}
                                </DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            class="text-muted-foreground hover:text-foreground cursor-pointer"
                            :title="$t('post_detail.close')"
                            :aria-label="$t('post_detail.close')"
                            @click="closeDetail"
                        >
                            <X />
                        </Button>
                    </div>
                </header>

                <!-- The post page stays mounted under the media page, so switching keeps its scroll and management state. -->
                <div v-show="focus === 'post' || !currentMedia" class="flex min-h-0 flex-1 flex-col">
                    <!-- In-place media management view -->
                    <template v-if="isManagingMedia">
                        <div class="flex h-12 shrink-0 items-center justify-between gap-3 border-b bg-muted/30 px-4 md:px-5">
                            <div class="flex items-center gap-2">
                                <span class="text-xs font-semibold text-foreground">{{ $t("post_detail.manage_media") }}</span>
                                <span
                                    v-if="mediaTotal > 0"
                                    class="rounded-full bg-muted px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-foreground/80"
                                >
                                    {{ mediaTotal }}
                                </span>
                            </div>
                            <Button type="button" variant="default" size="sm" class="cursor-pointer" @click="isManagingMedia = false">
                                {{ $t("common.done") }}
                            </Button>
                        </div>

                        <div class="flex min-h-0 flex-1 flex-col bg-background p-4 text-foreground md:p-5">
                            <PostMediaBrowser
                                :list="postMediaList"
                                :active-media-id="activeMediaId"
                                :is-loading="isLoadingMediaList"
                                :total="mediaTotal"
                                :page="mediaPage"
                                :total-pages="mediaTotalPages"
                                @select-media="selectMedia"
                                @prefetch-media="prefetchMediaDetail"
                                @inspect-media="(id) => openMediaInspector(id, 'details')"
                                @prev-page="mediaPage--"
                                @next-page="mediaPage++"
                                @search-change="(value) => filterMedia({ keyword: value })"
                                @type-change="(value) => filterMedia({ type: value })"
                                @upload-media="isCreateMediaOpen = true"
                                @link-orphan="isOrphanPickerOpen = true"
                                @shift-media="handleShiftMedia"
                                @unlink-media="requestUnlinkMedia"
                                @trash-media="requestTrashMedia"
                                @edit-media="(id) => openMediaInspector(id, 'files')"
                            />
                        </div>
                    </template>

                    <!-- Default single-scroll post details -->
                    <div
                        v-else
                        class="scrollbar-thin min-h-0 flex-1 space-y-6 overflow-y-auto bg-background px-4 py-5 text-foreground md:px-5"
                    >
                        <!-- The reading layout shows the context and the notes in its column instead -->
                        <PostContextCards v-if="layout !== 'reading'" :post-id="selectedPost.id" />

                        <PostSyncProblems
                            v-if="selectedPost"
                            :post="selectedPost"
                            :media="postMediaList"
                            @edit="(id) => openMediaInspector(id, 'files')"
                            @retried="refreshPostData(selectedPost.id)"
                        />

                        <!-- Media switcher (toggles in-place into management mode) -->
                        <section v-if="postMediaList.length" class="space-y-3" aria-labelledby="post-media-heading">
                            <div class="flex items-center justify-between gap-3">
                                <div class="flex min-w-0 items-center gap-2">
                                    <Layers class="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                                    <h3 id="post-media-heading" class="text-xs font-medium text-muted-foreground">
                                        {{ $t("common.media_assets") }}
                                    </h3>
                                    <span
                                        v-if="layout === 'reading'"
                                        class="font-mono text-xs tabular-nums font-semibold text-muted-foreground"
                                    >
                                        {{ mediaTotal }}
                                    </span>
                                    <span v-else class="font-mono text-xs tabular-nums font-semibold text-muted-foreground">
                                        {{ currentPosition + 1 }}<span class="mx-0.5 text-muted-foreground">/</span>{{ mediaTotal }}
                                    </span>
                                </div>
                                <Button type="button" variant="outline" size="sm" class="cursor-pointer" @click="isManagingMedia = true">
                                    <SlidersHorizontal class="size-3.5" />
                                    <span>{{ $t("post_detail.manage_media") }}</span>
                                </Button>
                            </div>

                            <!-- Horizontal media cards -->
                            <!-- Filmstrip: overflow-x-auto also clips vertically, so the padding leaves room for the
                                 selection ring (2px + 2px offset) and the focus ring; scroll-padding keeps that room when
                                 scrollIntoView brings a card to the edge -->
                            <div
                                v-if="layout !== 'reading'"
                                class="flex gap-3 overflow-x-auto scrollbar-none select-none -m-1.5 p-1.5 scroll-px-1.5"
                            >
                                <button
                                    v-for="item in postMediaListWithPreview"
                                    :key="item.id"
                                    :ref="(el) => setMediaCardRef(item.id, el)"
                                    type="button"
                                    class="group/media-card w-32 shrink-0 text-left flex flex-col gap-2 cursor-pointer outline-none"
                                    :aria-current="activeMediaId === item.id ? 'true' : undefined"
                                    :title="item.title || $t('post_detail.media_item', { number: item.position + 1 })"
                                    :aria-label="item.title || $t('post_detail.media_item', { number: item.position + 1 })"
                                    @pointerenter="prefetchMediaDetail(item.id)"
                                    @focus="prefetchMediaDetail(item.id)"
                                    @pointerdown="prefetchMediaDetail(item.id)"
                                    @click="selectMedia(item.id)"
                                >
                                    <div
                                        class="relative w-full aspect-video overflow-hidden rounded-md bg-muted ring-offset-2 ring-offset-background transition-[opacity,box-shadow] duration-150 group-active/media-card:scale-[0.98] group-focus-visible/media-card:ring-3 group-focus-visible/media-card:ring-ring/50"
                                        :class="
                                            activeMediaId === item.id
                                                ? 'ring-2 ring-primary'
                                                : 'opacity-75 group-hover/media-card:opacity-100'
                                        "
                                    >
                                        <img v-if="item.previewUrl" :src="item.previewUrl" class="size-full object-cover" loading="lazy" />
                                        <div v-else class="size-full flex items-center justify-center text-muted-foreground">
                                            <component
                                                :is="item.type === 'VIDEO' ? Film : item.type === 'AUDIO' ? Music : FileImage"
                                                class="size-4"
                                            />
                                        </div>
                                        <!-- Time-based media show their length, styled like the rating badge; images need no marker -->
                                        <span
                                            v-if="
                                                (item.type === MediaType.VIDEO || item.type === MediaType.AUDIO) &&
                                                formatMediaDuration(item.duration)
                                            "
                                            class="absolute bottom-1 left-1 inline-flex h-5 items-center rounded-full bg-black/60 px-1.5 text-xs font-semibold tabular-nums text-white backdrop-blur-sm"
                                        >
                                            {{ formatMediaDuration(item.duration) }}
                                        </span>
                                        <RatingBadge :rating="item.rating" class="absolute bottom-1 right-1" />
                                    </div>
                                    <!-- The header already counts position (3 / 8), so a caption shows only a real title -->
                                    <span
                                        v-if="item.title"
                                        class="truncate px-0.5 text-xs transition-colors"
                                        :class="
                                            activeMediaId === item.id
                                                ? 'font-medium text-foreground'
                                                : 'text-muted-foreground group-hover/media-card:text-foreground'
                                        "
                                    >
                                        {{ item.title }}
                                    </span>
                                </button>
                            </div>
                        </section>
                        <div
                            v-else-if="!isLoadingMediaList"
                            class="flex flex-col items-center gap-3 rounded-lg border border-dashed px-4 py-5 text-center"
                        >
                            <p class="text-xs text-muted-foreground">{{ $t("post_detail.manage.no_media_attached") }}</p>
                            <div class="flex flex-wrap items-center justify-center gap-2">
                                <Button type="button" variant="default" size="sm" class="cursor-pointer" @click="isCreateMediaOpen = true">
                                    <Plus class="size-3.5" />
                                    {{ $t("post_detail.manage.upload_create") }}
                                </Button>
                                <Button type="button" variant="outline" size="sm" class="cursor-pointer" @click="isOrphanPickerOpen = true">
                                    <LinkIcon class="size-3.5" />
                                    {{ $t("post_detail.manage.link_orphan") }}
                                </Button>
                            </div>
                        </div>

                        <!-- Post Info Cards -->
                        <PostDetailInfo
                            :post="selectedPost"
                            :show-description="layout !== 'reading'"
                            @open-inline-image="(eid, items) => selectedPost && openInlineLightbox(selectedPost.id, eid, items)"
                        />

                        <NotesPanel
                            v-if="layout !== 'reading'"
                            :target="{ type: 'post', id: selectedPost.id }"
                            class="border-t border-border pt-5"
                        />
                    </div>
                </div>

                <MediaInspector
                    v-if="focus === 'media' && currentMedia"
                    v-model:tab="mediaInspectorTab"
                    :media-id="currentMedia.id"
                    @changed="refreshPostData(selectedPost.id)"
                    @trashed="handleInspectorTrashed(currentMedia.id)"
                    @search="handleAiSearch"
                />
            </section>
        </div>
    </FocusScope>

    <!-- A linked post that is not in the loaded list: loading, or failed to load. -->
    <FocusScope v-else-if="selectedPostId" as-child loop :trapped="isMounted">
        <div
            ref="panelRef"
            tabindex="-1"
            class="fixed inset-0 z-[150] flex flex-col bg-background text-foreground outline-none"
            role="dialog"
            aria-modal="true"
            :aria-label="$t('post_detail.title')"
        >
            <header class="flex h-14 shrink-0 items-center justify-end border-b px-4">
                <Button variant="ghost" size="icon" :aria-label="$t('post_detail.close')" @click="closeDetail">
                    <X />
                </Button>
            </header>
            <div v-if="isPostNotFound" role="alert" class="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-12 text-center">
                <FileX class="size-6 text-muted-foreground" aria-hidden="true" />
                <div class="space-y-1">
                    <p class="text-sm font-semibold text-foreground">{{ $t("common.post_not_found") }}</p>
                    <p class="text-xs text-muted-foreground">{{ $t("post_detail.not_found_desc") }}</p>
                </div>
                <Button variant="outline" size="sm" @click="closeDetail">
                    {{ $t("post_detail.back_to_posts") }}
                </Button>
            </div>
            <LoadError v-else-if="isPostLoadError" class="flex-1" :message="$t('common.load_error.post')" @retry="refetchPost()" />
            <div v-else role="status" class="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
                <Loader2 class="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                {{ $t("post_detail.loading") }}
            </div>
        </div>
    </FocusScope>

    <MediaLightbox
        v-if="lightbox"
        :key="`${lightbox.postId}:${lightbox.mediaId}`"
        :post="{ id: lightbox.postId, mediaId: lightbox.mediaId, previewMedia: lightbox.previewMedia }"
        @close="lightbox = null"
        @changed="handleLightboxChanged(lightbox.postId)"
        @search="handleAiSearch"
    />

    <MediaLightbox
        v-if="inlineLightbox"
        :key="`inline:${inlineLightbox.postId}:${inlineLightbox.eid}`"
        :inline="inlineLightbox"
        @close="inlineLightbox = null"
    />

    <MediaLightbox v-if="coverLightbox" :key="`cover:${coverLightbox.postId}`" :cover="coverLightbox" @close="coverLightbox = null" />

    <OrphanMediaPickerDialog
        :open="isOrphanPickerOpen"
        :library-id="selectedPost?.library_id"
        @update:open="isOrphanPickerOpen = $event"
        @attach="handleAttachOrphans"
    />

    <CreateMediaDialog
        v-if="selectedPost"
        :open="isCreateMediaOpen"
        :library-id="selectedPost.library_id"
        @update:open="isCreateMediaOpen = $event"
        @created="handleUploadMediaCreated"
    />

    <!-- Unlink Media Confirmation Dialog -->
    <Dialog
        :open="!!pendingUnlinkMediaId"
        @update:open="
            (val) => {
                if (!val) pendingUnlinkMediaId = null;
            }
        "
    >
        <DialogContent class="sm:max-w-md p-6 rounded-lg">
            <DialogHeader class="gap-2">
                <DialogTitle class="text-base font-bold text-foreground flex items-center gap-2">
                    <AlertTriangle class="w-5 h-5 text-warning shrink-0" />
                    {{ $t("post_detail.manage.unlink_confirm_title") }}
                </DialogTitle>
                <DialogDescription class="text-xs text-muted-foreground">
                    {{ $t("post_detail.manage.unlink_confirm_desc") }}
                </DialogDescription>
            </DialogHeader>
            <div class="flex items-center justify-end gap-2 mt-4 pt-3 border-t">
                <Button variant="outline" size="sm" @click="pendingUnlinkMediaId = null">
                    {{ $t("common.cancel") }}
                </Button>
                <Button size="sm" :disabled="isUnlinking" @click="confirmUnlinkMedia">
                    {{ $t("post_detail.manage.unlink_button") }}
                </Button>
            </div>
        </DialogContent>
    </Dialog>

    <!-- Trash Media Confirmation Dialog -->
    <Dialog
        :open="!!pendingTrashMediaId"
        @update:open="
            (val) => {
                if (!val) pendingTrashMediaId = null;
            }
        "
    >
        <DialogContent class="sm:max-w-md p-6 rounded-lg">
            <DialogHeader class="gap-2">
                <DialogTitle class="text-base font-bold text-foreground flex items-center gap-2">
                    <AlertTriangle class="w-5 h-5 text-destructive shrink-0" />
                    {{ $t("post_detail.manage.trash_confirm_title") }}
                </DialogTitle>
                <DialogDescription class="text-xs text-muted-foreground">
                    {{ $t("post_detail.manage.trash_confirm_desc") }}
                </DialogDescription>
            </DialogHeader>
            <div class="flex items-center justify-end gap-2 mt-4 pt-3 border-t">
                <Button variant="outline" size="sm" @click="pendingTrashMediaId = null">
                    {{ $t("common.cancel") }}
                </Button>
                <Button variant="destructive" size="sm" :disabled="isTrashing" @click="confirmTrashMedia">
                    {{ $t("post_detail.manage.trash_button") }}
                </Button>
            </div>
        </DialogContent>
    </Dialog>
</template>
