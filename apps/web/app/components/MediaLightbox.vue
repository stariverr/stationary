<script setup lang="ts">
import { ref, computed, watch, nextTick } from "vue";
import { X, ChevronLeft, ChevronRight, Info, FileImage, Loader2, Download } from "@lucide/vue";
import { DialogContent, DialogDescription, DialogPortal, DialogRoot, DialogTitle } from "reka-ui";
import { useMediaFilters, useMediaViewState } from "@/composables/useMediaFilters";
import { useMediaDownload } from "@/composables/useMediaDownload";
import { useMediaListQuery, type MappedMediaItem, type MatchedDetails } from "@/queries/media";
import type { SeedMedia } from "@/queries/posts";
import { useMediaDetailQuery, usePrefetchMediaDetail, useSetRating } from "@/queries/ratings";
import { type MediaDetail, type MediaOriginal, type MediaPlayback, type MediaPreviews } from "@/types/post";
import { mainOriginal, previewLargestUrl, previewPosterUrl, previewThumbnailUrl } from "@/utils/media";
import { ratingForKey } from "@/utils/rating-keys";
import { Swiper, SwiperSlide } from "swiper/vue";
import "swiper/css";
import { useApi } from "@/composables/useApi";
import MediaInspector from "@/components/MediaInspector.vue";
import MediaContextMenu from "@/components/MediaContextMenu.vue";

/**
 * Media full screen, with the inspector beside it. On the media page it follows the page's selection: in the flat
 * view it moves through the library's list, in the stacked view through the post of the selected media. Given a
 * `post`, it shows that post's media only, opening on `post.mediaId` (the reading layout, DESIGN.md "Post detail").
 * The 1–5 keys and the inspector act on the item it shows.
 */
const props = defineProps<{
    post?: {
        id: string;
        mediaId: string;
        /** What the caller already knows of the post's media, shown until the full items load. */
        previewMedia?: SeedMedia[];
    };
}>();
const emit = defineEmits<{ close: []; changed: []; search: [term: string] }>();

const { displayMode, keyword } = useMediaFilters();
const { selectedMediaId, selectMedia } = useMediaViewState();
// The library list only drives the media page; a lightbox for one post never reads it.
const { medias, refetch: refetchMedia } = useMediaListQuery({ enabled: () => !props.post });
const selectedMedia = computed(() => (props.post ? null : (medias.value.find((media) => media.id === selectedMediaId.value) ?? null)));

const { t } = useI18n();
const formatMediaType = (type?: string | null) => getMediaTypeLabel(type, t);
const isSidebarOpen = ref(true);

/** The item the lightbox opened on. */
const openedId = computed(() => props.post?.mediaId ?? selectedMediaId.value);
const isVisible = computed(() => !!openedId.value);
/** The post whose media the lightbox moves through, or null when it moves through the library's list. */
const postScopeId = computed(() => props.post?.id ?? (displayMode.value === "stacked" ? (selectedMedia.value?.post_id ?? null) : null));

const closeLightbox = () => {
    if (props.post) emit("close");
    else selectMedia(null);
};

const searchFor = (term: string) => {
    if (props.post) {
        emit("search", term);
        return;
    }
    keyword.value = term;
    closeLightbox();
};

interface MappedSiblingMedia {
    id: string;
    eid?: string;
    source?: string;
    title?: string | null;
    description?: string | null;
    type: string;
    url: string | null;
    mime_type?: string | null;
    width?: number;
    height?: number;
    previews?: MediaPreviews;
    poster?: string | null;
    thumbnail?: string | null;
    /** Only post siblings carry it; a library item gets it from its detail once it is the current one. */
    playback?: MediaPlayback | null;
    originals?: MediaOriginal[];
    matched_details?: MatchedDetails;
    score?: number;
    create_time?: string;
    published_time?: string | null;
    tags?: string[];
    isPlaceholder?: boolean;
}

interface SwiperInstanceType {
    slideTo: (index: number, speed?: number) => void;
    slideToLoop: (index: number, speed?: number) => void;
    slidePrev: () => void;
    slideNext: () => void;
}

// Sibling media within a post (for Stacked mode)
const postSiblings = ref<MappedSiblingMedia[]>([]);

const currentIndex = ref(0);
const swiperInstance = ref<SwiperInstanceType | null>(null);

const onSwiper = (swiper: unknown) => {
    swiperInstance.value = swiper as SwiperInstanceType;
    // Do not reset currentIndex here, as it may overwrite the watch logic
};

const onSlideChange = (swiper: unknown) => {
    currentIndex.value = (swiper as { realIndex: number }).realIndex;
};

const toPostSibling = (m: MediaDetail): MappedSiblingMedia => ({
    id: m.id,
    type: m.type,
    url: m.url,
    previews: m.previews,
    thumbnail: previewThumbnailUrl(m.previews),
    poster: previewPosterUrl(m.previews),
    width: m.width ?? undefined,
    height: m.height ?? undefined,
    title: m.title,
    playback: m.playback,
    originals: m.originals,
});

/** A preview the caller passed: it stands in for the item, as a still, until the post's media load. */
const fromSeed = (m: SeedMedia): MappedSiblingMedia => ({
    id: m.id,
    type: m.type,
    url: m.type === "VIDEO" ? null : previewLargestUrl(m.previews),
    previews: m.previews,
    thumbnail: previewThumbnailUrl(m.previews),
    poster: previewPosterUrl(m.previews),
    title: m.title,
});

const mapLibraryMedia = (m: MappedMediaItem): MappedSiblingMedia => ({
    ...m,
    matched_details: m.matched_details,
    score: m.score ?? undefined,
});

const showSibling = (index: number) => {
    currentIndex.value = Math.max(0, index);
    nextTick(() => {
        if (swiperInstance.value) swiperInstance.value.slideToLoop(currentIndex.value, 0);
    });
};

/** Loads every media of the post, keeping the current item in view. */
const loadPostSiblings = async (postId: string, focusId: string) => {
    try {
        const mediaResponse = await useApi<{ success: boolean; data: { list: MediaDetail[] } }>(`/post/${postId}/media`, {
            query: { limit: 100 },
        });
        // The lightbox has moved on to another post or closed while this loaded.
        if (postScopeId.value !== postId) return;
        if (mediaResponse?.success && mediaResponse.data) {
            const mapped = mediaResponse.data.list.map(toPostSibling);
            if (mapped.length === 0) {
                closeLightbox();
                return;
            }
            postSiblings.value = mapped;
            showSibling(mapped.findIndex((m) => m.id === focusId));
            return;
        }
    } catch {
        // Falls through to what is already known of the item.
    }
    if (postScopeId.value !== postId) return;
    const sibling = selectedMedia.value ? mapLibraryMedia(selectedMedia.value) : postSiblings.value.find((m) => m.id === focusId);
    postSiblings.value = sibling ? [sibling] : [];
};

watch(
    openedId,
    async (newId) => {
        if (!newId) {
            postSiblings.value = [];
            return;
        }

        const postId = postScopeId.value;
        if (postId) {
            // Show the opened item at once, and keep the slide count stable while the post's media load.
            const seeds = props.post?.previewMedia?.map(fromSeed) ?? [];
            const opened = selectedMedia.value ? mapLibraryMedia(selectedMedia.value) : seeds.find((m) => m.id === newId);
            const count = props.post ? Math.max(seeds.length, 1) : selectedMedia.value?.media_count || 1;
            const siblings: MappedSiblingMedia[] = props.post && seeds.length > 0 ? seeds : opened ? [opened] : [];
            for (let i = siblings.length; i < count; i++) {
                siblings.push({ id: `placeholder-${i}`, type: "IMAGE", url: null, isPlaceholder: true });
            }
            postSiblings.value = siblings;
            showSibling(siblings.findIndex((m) => m.id === newId));
            await loadPostSiblings(postId, newId);
        } else {
            // Flat mode or independent media
            postSiblings.value = medias.value.map(mapLibraryMedia).filter((m): m is MappedSiblingMedia => !!m);
            showSibling(postSiblings.value.findIndex((m) => m.id === newId));
        }
    },
    { immediate: true },
);

const scrollPrev = () => {
    if (postScopeId.value) {
        swiperInstance.value?.slidePrev();
    } else {
        // Flat mode navigation across the entire grid
        if (currentIndex.value > 0) {
            const prevMedia = postSiblings.value[currentIndex.value - 1];
            if (prevMedia) selectMedia(prevMedia.id);
        }
    }
};

const scrollNext = () => {
    if (postScopeId.value) {
        swiperInstance.value?.slideNext();
    } else {
        // Flat mode navigation across the entire grid
        if (currentIndex.value < postSiblings.value.length - 1) {
            const nextMedia = postSiblings.value[currentIndex.value + 1];
            if (nextMedia) selectMedia(nextMedia.id);
        }
    }
};

// Keys pressed in the lightbox; the dialog closes on Escape itself, and controls that use a key have handled it.
const handleKeydown = (e: KeyboardEvent) => {
    if (e.defaultPrevented) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
    if (e.key === "ArrowLeft") scrollPrev();
    else if (e.key === "ArrowRight") scrollNext();
    else {
        const rating = ratingForKey(e);
        if (rating === undefined || !currentMediaId.value) return;
        setRating({ type: "media", id: currentMediaId.value, value: rating });
    }
    e.preventDefault();
};

const sidebarWidth = ref(380);
const isResizing = ref(false);

const startResize = (e: PointerEvent) => {
    isResizing.value = true;
    window.addEventListener("pointermove", handleResize);
    window.addEventListener("pointerup", stopResize);
    window.addEventListener("pointercancel", stopResize);
    e.preventDefault();
};

const handleResize = (e: PointerEvent) => {
    if (!isResizing.value) return;
    const newWidth = window.innerWidth - e.clientX;
    if (newWidth >= 300 && newWidth <= window.innerWidth * 0.6) {
        sidebarWidth.value = newWidth;
    }
};

const stopResize = () => {
    isResizing.value = false;
    window.removeEventListener("pointermove", handleResize);
    window.removeEventListener("pointerup", stopResize);
    window.removeEventListener("pointercancel", stopResize);
};

onUnmounted(() => {
    window.removeEventListener("pointermove", handleResize);
    window.removeEventListener("pointerup", stopResize);
    window.removeEventListener("pointercancel", stopResize);
});

const currentMediaItem = computed(() => {
    return postSiblings.value[currentIndex.value] || selectedMedia.value;
});

const currentMediaId = computed(() => {
    const item = currentMediaItem.value;
    return !item || ("isPlaceholder" in item && item.isPlaceholder) ? null : item.id;
});
// The inspector reads the same cached detail.
const { data: currentDetail } = useMediaDetailQuery(currentMediaId);
const prefetchMediaDetail = usePrefetchMediaDetail();
const { mutate: setRating } = useSetRating();
const inspectorTab = ref<"details" | "files">("details");

watch(
    [currentMediaId, currentIndex, postSiblings],
    ([mediaId, index, siblings]) => {
        if (!mediaId) return;
        prefetchMediaDetail(mediaId);
        if (siblings.length <= 1) return;
        for (const offset of [-1, 1]) {
            const neighbour = siblings[(index + offset + siblings.length) % siblings.length];
            if (neighbour && !neighbour.isPlaceholder) prefetchMediaDetail(neighbour.id);
        }
    },
    { immediate: true },
);

watch(currentMediaId, () => {
    inspectorTab.value = "details";
});

/** An edit changes what the media plays and its previews: reload the list around it. */
const handleMediaEdited = () => {
    if (props.post) {
        emit("changed");
        if (currentMediaId.value) void loadPostSiblings(props.post.id, currentMediaId.value);
    } else {
        refetchMedia();
    }
};

/** A media moved to the trash leaves the library, so the lightbox showing it closes. */
const handleMediaTrashed = () => {
    if (props.post) emit("changed");
    else refetchMedia();
    closeLightbox();
};

/** Post siblings carry their playback; a library item takes it from its detail once that has loaded. */
/** "Media 2", naming the item for the dialog. */
const mediaLabel = computed(() => t("post_detail.media_item", { number: currentIndex.value + 1 }));

const playbackOf = (media: MappedSiblingMedia): MediaPlayback | null =>
    media.playback ?? (currentDetail.value?.id === media.id ? currentDetail.value.playback : null);

const originalOf = (media: MappedSiblingMedia): MediaOriginal | undefined => {
    const detail = currentDetail.value?.id === media.id ? currentDetail.value : null;
    const url = detail?.url ?? media.url ?? null;
    const originals = detail?.originals ?? media.originals ?? [];
    return url && originals.length ? mainOriginal({ url, originals }) : undefined;
};

const currentOriginal = computed(() => {
    const item = currentMediaItem.value;
    if (currentDetail.value && (!item || currentDetail.value.id === item.id)) {
        return mainOriginal(currentDetail.value);
    }
    if (item && "originals" in item && item.originals?.length && item.url) {
        return mainOriginal({ url: item.url, originals: item.originals });
    }
    return undefined;
});

const isImageContextMenuMedia = (media: MappedSiblingMedia) => {
    if (media.isPlaceholder) return false;
    const type = media.type?.toLowerCase();
    return type === "image" || type === "live_photo";
};

const { isDownloading, downloadOriginal } = useMediaDownload();
const downloadCurrentMedia = async () => {
    const mediaId = currentMediaId.value;
    const original = currentOriginal.value;
    if (!mediaId || !original) return;
    await downloadOriginal(mediaId, original.id);
};
</script>

<template>
    <ClientOnly>
        <!-- A dialog, so it stacks over the post detail and takes Escape before it does. -->
        <DialogRoot :open="isVisible" @update:open="(open) => !open && closeLightbox()">
            <DialogPortal>
                <DialogContent
                    class="dark fixed inset-0 z-[200] flex bg-black/95 text-foreground outline-none backdrop-blur-sm pointer-events-auto duration-200 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0"
                    @keydown="handleKeydown"
                >
                    <DialogTitle class="sr-only">{{ mediaLabel }}</DialogTitle>
                    <DialogDescription class="sr-only">{{
                        currentMediaItem?.title || formatMediaType(currentMediaItem?.type)
                    }}</DialogDescription>
                    <!-- Main Lightbox Area -->
                    <div class="flex-1 relative flex items-center justify-center group/lightbox min-w-0">
                        <!-- Close Button -->
                        <button
                            type="button"
                            @pointerdown.stop
                            @click="closeLightbox"
                            class="absolute top-[max(1rem,env(safe-area-inset-top))] left-4 flex size-10 md:size-9 items-center justify-center rounded-full bg-white/5 border border-white/10 text-white backdrop-blur-md hover:bg-white/10 hover:scale-102 active:scale-98 transition-[background-color,transform] z-[210] cursor-pointer focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                            :title="$t('common.close')"
                            :aria-label="$t('common.close')"
                        >
                            <X class="w-5 h-5" aria-hidden="true" />
                        </button>

                        <!-- Floating Top Right Controls -->
                        <div class="absolute top-[max(1rem,env(safe-area-inset-top))] right-4 flex items-center gap-2 z-[210]">
                            <!-- Download Original Button (visible on desktop and mobile) -->
                            <button
                                v-if="currentOriginal"
                                type="button"
                                :disabled="isDownloading"
                                @pointerdown.stop
                                @click="downloadCurrentMedia"
                                class="flex size-10 md:size-9 items-center justify-center rounded-full bg-white/5 border border-white/10 text-white backdrop-blur-md hover:bg-white/10 hover:scale-102 active:scale-98 disabled:opacity-50 disabled:cursor-not-allowed transition-[background-color,transform,opacity] cursor-pointer focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                                :title="$t('post_detail.download_original')"
                                :aria-label="$t('post_detail.download_original')"
                            >
                                <Loader2 v-if="isDownloading" class="w-5 h-5 animate-spin" aria-hidden="true" />
                                <Download v-else class="w-5 h-5" aria-hidden="true" />
                            </button>

                            <!-- Sidebar Toggle Button (desktop only; sidebar is hidden below md) -->
                            <button
                                type="button"
                                @pointerdown.stop
                                @click="isSidebarOpen = !isSidebarOpen"
                                class="hidden md:flex size-9 items-center justify-center rounded-full bg-white/5 border border-white/10 text-white backdrop-blur-md hover:bg-white/10 hover:scale-102 active:scale-98 transition-[background-color,transform] cursor-pointer focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                                :aria-pressed="isSidebarOpen"
                                :title="isSidebarOpen ? $t('post_detail.hide_details') : $t('post_detail.show_details')"
                                :aria-label="isSidebarOpen ? $t('post_detail.hide_details') : $t('post_detail.show_details')"
                            >
                                <Info class="w-5 h-5" aria-hidden="true" />
                            </button>

                            <!-- Counter -->
                            <div
                                v-if="postScopeId && postSiblings.length > 1"
                                aria-hidden="true"
                                class="flex h-10 md:h-9 items-center px-3.5 rounded-full bg-white/5 border border-white/10 text-white text-xs font-semibold font-mono tracking-wider backdrop-blur-md shadow-xs"
                            >
                                {{ currentIndex + 1 }} / {{ postSiblings.length }}
                            </div>
                        </div>

                        <!-- Media Carousel -->
                        <div class="w-full h-full">
                            <swiper
                                :slides-per-view="1"
                                :loop="true"
                                :initial-slide="currentIndex"
                                @swiper="onSwiper"
                                @slideChange="onSlideChange"
                                class="w-full h-full"
                            >
                                <swiper-slide
                                    v-for="(media, index) in postSiblings"
                                    :key="media.id || index"
                                    class="flex items-center justify-center"
                                >
                                    <MediaContextMenu
                                        :enabled="isImageContextMenuMedia(media)"
                                        :media-id="media.isPlaceholder ? null : media.id"
                                        :original-id="originalOf(media)?.id"
                                        :original-url="originalOf(media)?.url"
                                    >
                                        <div
                                            class="w-full h-full flex items-center justify-center p-4 md:p-12 select-none"
                                            style="-webkit-touch-callout: none"
                                        >
                                            <div
                                                v-if="media.isPlaceholder"
                                                class="flex flex-col items-center justify-center gap-2 text-muted-foreground"
                                            >
                                                <Loader2 class="w-8 h-8 animate-spin text-muted-foreground" />
                                            </div>
                                            <MediaVideoPlayer
                                                v-else-if="media.type?.toLowerCase() === 'video' && playbackOf(media)"
                                                :playback="playbackOf(media)!"
                                                :poster="media.poster || undefined"
                                                :width="media.width"
                                                :height="media.height"
                                                :autoplay="index === currentIndex"
                                                class="max-h-full max-w-full h-full w-auto rounded-sm"
                                            />
                                            <img
                                                v-else-if="media.type?.toLowerCase() === 'video' && media.poster"
                                                :src="media.poster"
                                                :alt="media.title || ''"
                                                draggable="false"
                                                class="max-h-full max-w-full object-contain rounded-sm select-none pointer-events-none"
                                            />
                                            <LivePhotoPlayer
                                                v-else-if="media.type?.toLowerCase() === 'live_photo'"
                                                :src="media.url || ''"
                                                :live-src="playbackOf(media)?.direct_url || ''"
                                                :mime-type="media.mime_type || undefined"
                                                :width="media.width"
                                                :height="media.height"
                                                badge-position="top-left-below-header"
                                                class="max-h-full max-w-full object-contain rounded-sm"
                                            />
                                            <HeicImage
                                                v-else-if="media.type?.toLowerCase() === 'image'"
                                                :src="media.url || ''"
                                                :mime-type="media.mime_type || undefined"
                                                draggable="false"
                                                class="max-h-full max-w-full object-contain rounded-sm select-none pointer-events-none"
                                            />
                                            <img
                                                v-else-if="previewLargestUrl(media.previews)"
                                                :src="previewLargestUrl(media.previews)!"
                                                :alt="media.title || ''"
                                                draggable="false"
                                                class="max-h-full max-w-full object-contain rounded-sm select-none pointer-events-none"
                                            />
                                            <div v-else class="flex flex-col items-center gap-2 text-muted-foreground">
                                                <FileImage class="w-10 h-10" />
                                                <span class="text-xs">{{ formatMediaType(media.type) }}</span>
                                            </div>
                                        </div>
                                    </MediaContextMenu>
                                </swiper-slide>
                            </swiper>
                        </div>

                        <!-- Navigation Arrows -->
                        <button
                            v-if="postScopeId ? postSiblings.length > 1 : currentIndex > 0"
                            type="button"
                            :aria-label="$t('post_detail.previous_media')"
                            class="absolute left-6 top-1/2 -translate-y-1/2 p-3 rounded-full bg-black/40 text-white backdrop-blur-sm md:opacity-0 md:group-hover/lightbox:opacity-100 md:focus-visible:opacity-100 transition-[opacity,background-color,transform] hover:bg-black/80 hover:scale-110 z-[210] cursor-pointer"
                            @pointerdown.stop
                            @click.stop="scrollPrev"
                        >
                            <ChevronLeft class="w-8 h-8" />
                        </button>
                        <button
                            v-if="postScopeId ? postSiblings.length > 1 : currentIndex < postSiblings.length - 1"
                            type="button"
                            :aria-label="$t('post_detail.next_media')"
                            class="absolute right-6 top-1/2 -translate-y-1/2 p-3 rounded-full bg-black/40 text-white backdrop-blur-sm md:opacity-0 md:group-hover/lightbox:opacity-100 md:focus-visible:opacity-100 transition-[opacity,background-color,transform] hover:bg-black/80 hover:scale-110 z-[210] cursor-pointer"
                            @pointerdown.stop
                            @click.stop="scrollNext"
                        >
                            <ChevronRight class="w-8 h-8" />
                        </button>

                        <!-- Bottom Filmstrip (Only for Stacked mode with siblings) -->
                        <div
                            v-if="postScopeId && postSiblings.length > 1"
                            class="absolute bottom-6 left-1/2 -translate-x-1/2 flex items-center gap-2.5 p-2 bg-black/45 border border-white/5 backdrop-blur-md rounded-xl z-[210] max-w-[80%] overflow-x-auto custom-scrollbar shadow-lg"
                        >
                            <div
                                v-for="(media, index) in postSiblings"
                                :key="media.id || index"
                                @pointerdown.stop="!media.isPlaceholder && prefetchMediaDetail(media.id)"
                                @pointerenter="!media.isPlaceholder && prefetchMediaDetail(media.id)"
                                @click="swiperInstance?.slideToLoop(index)"
                                class="w-12 h-12 shrink-0 rounded-md overflow-hidden border-2 cursor-pointer transition-[opacity,border-color,transform] duration-200 hover:opacity-100"
                                :class="
                                    index === currentIndex
                                        ? 'border-primary opacity-100 scale-105 shadow-xs'
                                        : 'border-transparent opacity-40 hover:opacity-75'
                                "
                            >
                                <div v-if="media.isPlaceholder" class="w-full h-full bg-card flex items-center justify-center">
                                    <Loader2 class="w-3 h-3 animate-spin text-muted-foreground" />
                                </div>
                                <img v-else-if="media.thumbnail" :src="media.thumbnail" alt="" class="w-full h-full object-cover" />
                                <div
                                    v-else
                                    class="w-full h-full bg-card border flex items-center justify-center text-foreground text-xs font-bold"
                                >
                                    {{ formatMediaType(media.type) }}
                                </div>
                            </div>
                        </div>
                    </div>

                    <!-- Resizing Overlay to prevent iframe/video event stealing -->
                    <div v-if="isResizing" class="fixed inset-0 z-[300] cursor-col-resize select-none"></div>

                    <!-- Resize Drag Handle -->
                    <div
                        v-if="isSidebarOpen"
                        @pointerdown="startResize"
                        class="w-1 hover:w-1.5 bg-border hover:bg-info/50 cursor-col-resize h-full shrink-0 relative z-[220] transition-[width,background-color] hidden md:block"
                        :class="isResizing ? 'bg-info/70 w-1.5 border-x border-border' : 'border-x border-background'"
                    ></div>

                    <!-- Right Sidebar (Info & Provenance) -->
                    <div
                        v-if="isSidebarOpen"
                        :style="{ width: `${sidebarWidth}px` }"
                        class="bg-background border-l h-full shrink-0 flex flex-col shadow-2xl relative z-[210] overflow-hidden hidden md:flex"
                    >
                        <div class="p-5 border-b bg-card flex items-center justify-between shrink-0">
                            <h3 class="font-semibold text-foreground flex items-center gap-2">
                                <Info class="w-4 h-4 text-info" />
                                {{ $t("common.details", "Asset Details") }}
                            </h3>
                        </div>

                        <MediaInspector
                            v-if="currentMediaId"
                            v-model:tab="inspectorTab"
                            :media-id="currentMediaId"
                            :matched-details="currentMediaItem?.matched_details"
                            :show-post="!post"
                            @changed="handleMediaEdited"
                            @trashed="handleMediaTrashed"
                            @search="searchFor"
                        />
                    </div>
                </DialogContent>
            </DialogPortal>
        </DialogRoot>
    </ClientOnly>
</template>

<style scoped>
.custom-scrollbar::-webkit-scrollbar {
    height: 6px;
}

.custom-scrollbar::-webkit-scrollbar-track {
    background: transparent;
}

.custom-scrollbar::-webkit-scrollbar-thumb {
    background-color: color-mix(in oklab, var(--muted-foreground) 35%, transparent);
    border-radius: 10px;
}
</style>
