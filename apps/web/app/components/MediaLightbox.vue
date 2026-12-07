<script setup lang="ts">
import { ref, computed, watch, nextTick } from "vue";
import { X, ChevronLeft, ChevronRight, Info, FileImage, Loader2 } from "@lucide/vue";
import { useMediaFilters, useMediaViewState } from "@/composables/useMediaFilters";
import { useMediaListQuery, type MappedMediaItem, type MatchedDetails } from "@/queries/media";
import { useMediaDetailQuery, usePrefetchMediaDetail, useSetRating } from "@/queries/ratings";
import { type MediaDetail, type MediaPlayback, type MediaPreviews } from "@/types/post";
import { previewLargestUrl, previewPosterUrl, previewThumbnailUrl } from "@/utils/media";
import { ratingForKey } from "@/utils/rating-keys";
import { Swiper, SwiperSlide } from "swiper/vue";
import "swiper/css";
import { useApi } from "@/composables/useApi";
import MediaInspector from "@/components/MediaInspector.vue";

const { displayMode, keyword } = useMediaFilters();
const { selectedMediaId, selectMedia } = useMediaViewState();
const { medias, refetch: refetchMedia } = useMediaListQuery();
const selectedMedia = computed(() => medias.value.find((media) => media.id === selectedMediaId.value) ?? null);

const { t } = useI18n();
const formatMediaType = (type?: string | null) => getMediaTypeLabel(type, t);
const isSidebarOpen = ref(true);

const isVisible = computed(() => !!selectedMediaId.value);

const closeLightbox = () => {
    selectMedia(null);
};

const searchFor = (term: string) => {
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
});

const mapLibraryMedia = (m: MappedMediaItem): MappedSiblingMedia => ({
    ...m,
    matched_details: m.matched_details,
    score: m.score ?? undefined,
});

watch(selectedMediaId, async (newId) => {
    if (!newId) {
        postSiblings.value = [];
        return;
    }

    // In Stacked mode, if there is a post_id, fetch its siblings
    if (displayMode.value === "stacked" && selectedMedia.value?.post_id) {
        // Count of media items in the post
        const totalMediaCount = selectedMedia.value.media_count || 1;

        // Optimistically set postSiblings with placeholders, so we can display the first slide immediately
        // and keep the Swiper slides count stable.
        const initialSibling = selectedMedia.value ? mapLibraryMedia(selectedMedia.value) : null;
        const siblings: MappedSiblingMedia[] = [];
        if (initialSibling) {
            siblings.push(initialSibling);
            for (let i = 1; i < totalMediaCount; i++) {
                siblings.push({
                    id: `placeholder-${i}`,
                    type: "IMAGE",
                    url: null,
                    isPlaceholder: true,
                } as any);
            }
        }
        postSiblings.value = siblings;
        currentIndex.value = 0;
        nextTick(() => {
            if (swiperInstance.value) swiperInstance.value.slideTo(0, 0);
        });

        try {
            const mediaResponse = await useApi<{
                success: boolean;
                data: {
                    list: MediaDetail[];
                };
            }>(`/post/${selectedMedia.value.post_id}/media`, {
                query: {
                    limit: 100,
                },
            });

            if (mediaResponse && mediaResponse.success && mediaResponse.data) {
                const mapped = mediaResponse.data.list.map(toPostSibling);

                postSiblings.value = mapped;
                const index = mapped.findIndex((m) => m.id === newId);
                currentIndex.value = Math.max(0, index);
                nextTick(() => {
                    if (swiperInstance.value) swiperInstance.value.slideToLoop(currentIndex.value, 0);
                });
            } else {
                const sibling = selectedMedia.value ? mapLibraryMedia(selectedMedia.value) : null;
                postSiblings.value = sibling ? [sibling] : [];
            }
        } catch (e) {
            const sibling = selectedMedia.value ? mapLibraryMedia(selectedMedia.value) : null;
            postSiblings.value = sibling ? [sibling] : [];
        }
    } else {
        // Flat mode or independent media
        postSiblings.value = medias.value.map(mapLibraryMedia).filter((m): m is MappedSiblingMedia => !!m);
        const index = postSiblings.value.findIndex((m) => m.id === newId);
        currentIndex.value = Math.max(0, index);
        nextTick(() => {
            if (swiperInstance.value) swiperInstance.value.slideToLoop(currentIndex.value, 0);
        });
    }
});

const scrollPrev = () => {
    if (displayMode.value === "stacked" && selectedMedia.value?.post_id) {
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
    if (displayMode.value === "stacked" && selectedMedia.value?.post_id) {
        swiperInstance.value?.slideNext();
    } else {
        // Flat mode navigation across the entire grid
        if (currentIndex.value < postSiblings.value.length - 1) {
            const nextMedia = postSiblings.value[currentIndex.value + 1];
            if (nextMedia) selectMedia(nextMedia.id);
        }
    }
};

// Handle keyboard navigation
const handleKeydown = (e: KeyboardEvent) => {
    if (!isVisible.value || e.defaultPrevented) return;
    const target = e.target as HTMLElement | null;
    if (e.key === "Escape") {
        if (target?.closest("[role='dialog'], [role='menu'], [role='listbox']")) return;
        closeLightbox();
        return;
    }
    if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
    if (e.key === "ArrowLeft") scrollPrev();
    if (e.key === "ArrowRight") scrollNext();
    const rating = ratingForKey(e);
    if (rating !== undefined && currentMediaId.value) {
        setRating({ type: "media", id: currentMediaId.value, value: rating });
        e.preventDefault();
    }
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

onMounted(() => {
    window.addEventListener("keydown", handleKeydown);
});

onUnmounted(() => {
    window.removeEventListener("keydown", handleKeydown);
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
    refetchMedia();
};

/** A media moved to the trash leaves the library, so the lightbox showing it closes. */
const handleMediaTrashed = () => {
    refetchMedia();
    closeLightbox();
};

/** Post siblings carry their playback; a library item takes it from its detail once that has loaded. */
const playbackOf = (media: MappedSiblingMedia): MediaPlayback | null =>
    media.playback ?? (currentDetail.value?.id === media.id ? currentDetail.value.playback : null);
</script>

<template>
    <ClientOnly>
        <Teleport to="body">
            <Transition name="fade">
                <div
                    v-if="isVisible"
                    class="dark fixed inset-0 z-[200] flex bg-black/95 text-foreground backdrop-blur-sm pointer-events-auto"
                >
                    <!-- Main Lightbox Area -->
                    <div class="flex-1 relative flex items-center justify-center group/lightbox min-w-0">
                        <!-- Close Button -->
                        <button
                            @click="closeLightbox"
                            class="absolute top-4 left-4 p-2 rounded-full bg-white/5 border border-white/10 text-white backdrop-blur-md hover:bg-white/10 hover:scale-102 active:scale-98 transition-[background-color,transform] z-[210] cursor-pointer"
                            title="Close preview"
                        >
                            <X class="w-5 h-5" />
                        </button>

                        <!-- Floating Top Right Controls -->
                        <div class="absolute top-4 right-4 flex items-center gap-2 z-[210]">
                            <!-- Sidebar Toggle Button -->
                            <button
                                @click="isSidebarOpen = !isSidebarOpen"
                                class="p-2 rounded-full bg-white/5 border border-white/10 text-white backdrop-blur-md hover:bg-white/10 hover:scale-102 active:scale-98 transition-[background-color,transform] cursor-pointer"
                                :title="isSidebarOpen ? 'Hide asset details' : 'Show asset details'"
                            >
                                <Info class="w-5 h-5" />
                            </button>

                            <!-- Counter -->
                            <div
                                v-if="displayMode === 'stacked' && postSiblings.length > 1"
                                class="px-3.5 py-1.5 rounded-full bg-white/5 border border-white/10 text-white text-xs font-semibold font-mono tracking-wider backdrop-blur-md shadow-xs"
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
                                    <div class="w-full h-full flex items-center justify-center p-4 md:p-12">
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
                                            class="max-h-full max-w-full object-contain rounded-sm"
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
                                            class="max-h-full max-w-full object-contain rounded-sm"
                                        />
                                        <img
                                            v-else-if="previewLargestUrl(media.previews)"
                                            :src="previewLargestUrl(media.previews)!"
                                            :alt="media.title || ''"
                                            class="max-h-full max-w-full object-contain rounded-sm"
                                        />
                                        <div v-else class="flex flex-col items-center gap-2 text-muted-foreground">
                                            <FileImage class="w-10 h-10" />
                                            <span class="text-xs">{{ formatMediaType(media.type) }}</span>
                                        </div>
                                    </div>
                                </swiper-slide>
                            </swiper>
                        </div>

                        <!-- Navigation Arrows -->
                        <button
                            v-if="displayMode === 'stacked' || currentIndex > 0"
                            class="absolute left-6 top-1/2 -translate-y-1/2 p-3 rounded-full bg-black/40 text-white backdrop-blur-sm md:opacity-0 md:group-hover/lightbox:opacity-100 md:focus-visible:opacity-100 transition-[opacity,background-color,transform] hover:bg-black/80 hover:scale-110 z-[210] cursor-pointer"
                            @pointerdown.stop
                            @click.stop="scrollPrev"
                        >
                            <ChevronLeft class="w-8 h-8" />
                        </button>
                        <button
                            v-if="displayMode === 'stacked' || currentIndex < postSiblings.length - 1"
                            class="absolute right-6 top-1/2 -translate-y-1/2 p-3 rounded-full bg-black/40 text-white backdrop-blur-sm md:opacity-0 md:group-hover/lightbox:opacity-100 md:focus-visible:opacity-100 transition-[opacity,background-color,transform] hover:bg-black/80 hover:scale-110 z-[210] cursor-pointer"
                            @pointerdown.stop
                            @click.stop="scrollNext"
                        >
                            <ChevronRight class="w-8 h-8" />
                        </button>

                        <!-- Bottom Filmstrip (Only for Stacked mode with siblings) -->
                        <div
                            v-if="displayMode === 'stacked' && postSiblings.length > 1"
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
                            show-post
                            @changed="handleMediaEdited"
                            @trashed="handleMediaTrashed"
                            @search="searchFor"
                        />
                    </div>
                </div>
            </Transition>
        </Teleport>
    </ClientOnly>
</template>

<style scoped>
.fade-enter-active,
.fade-leave-active {
    transition: opacity 0.2s ease;
}

.fade-enter-from,
.fade-leave-to {
    opacity: 0;
}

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
