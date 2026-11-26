<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from "vue";
import {
    X,
    ChevronLeft,
    ChevronRight,
    RotateCcw,
    Trash2,
    Loader2,
    Layers,
    ExternalLink,
    AlertTriangle,
    Image as ImageIcon,
    Video as VideoIcon,
    FileText,
} from "@lucide/vue";
import { Button } from "@/components/ui/button";
import HeicImage from "./HeicImage.vue";
import { isHeic } from "@/utils/heic-decoder";
import type { TrashItem, TrashPostItem } from "@/queries/trash";
import type { MediaDetail, MediaPreviews, MediaType } from "@/types/post";
import { useApi } from "@/composables/useApi";
import { getMediaTypeLabel, previewLargestUrl, previewPosterUrl, previewThumbnailUrl } from "@/utils/media";

const props = defineProps<{
    open: boolean;
    item: TrashItem | null;
}>();

const emit = defineEmits<{
    "update:open": [value: boolean];
    restore: [item: TrashItem];
    delete: [item: TrashItem];
}>();

const { t, te, locale } = useI18n();

const formatSource = (source?: string | null): string => {
    if (!source) return "";
    const key = `platforms.${source}`;
    return te(key) ? t(key) : source;
};

const getItemTitle = (item: TrashItem | null): string => {
    if (!item) return "";
    const title = item.title?.trim();
    if (title && title.toLowerCase() !== "untitled") return title;
    const desc = item.description?.trim();
    if (desc) return desc;
    return item.item_type === "post" ? t("trash.untitled_post") : t("trash.untitled_media");
};

const formatRecycleTime = (isoString: string | null | undefined): string => {
    if (!isoString) return "";
    try {
        return Temporal.Instant.from(isoString).toZonedDateTimeISO(Temporal.Now.timeZoneId()).toLocaleString(locale.value, {
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
        });
    } catch {
        return isoString;
    }
};

const formatMediaType = (type?: string | null): string => {
    return getMediaTypeLabel(type, t);
};

interface PreviewMediaItem {
    id: string;
    type: MediaType | string;
    title: string | null;
    url: string | null;
    previews: MediaPreviews;
}

const isLoading = ref(false);
const mediaList = ref<PreviewMediaItem[]>([]);
const currentIndex = ref(0);

const isPost = computed(() => props.item?.item_type === "post");
const postItem = computed<TrashPostItem | null>(() => (isPost.value ? (props.item as TrashPostItem) : null));

const currentMedia = computed<PreviewMediaItem | null>(() => {
    if (mediaList.value.length === 0) return null;
    return mediaList.value[currentIndex.value] ?? mediaList.value[0] ?? null;
});

const canPrevious = computed(() => currentIndex.value > 0);
const canNext = computed(() => currentIndex.value < mediaList.value.length - 1);

const close = () => {
    emit("update:open", false);
};

const previous = () => {
    if (canPrevious.value) {
        currentIndex.value--;
    }
};

const next = () => {
    if (canNext.value) {
        currentIndex.value++;
    }
};

const handleRestore = () => {
    if (!props.item) return;
    emit("restore", props.item);
};

const handleDelete = () => {
    if (!props.item) return;
    emit("delete", props.item);
};

const getMediaDisplayUrl = (media: PreviewMediaItem | null): string => {
    if (!media) return "";
    return media.url ?? "";
};

const fetchPostMedia = async (postId: string) => {
    isLoading.value = true;
    try {
        const res = await useApi<{
            success: boolean;
            data: {
                list: MediaDetail[];
                total: number;
            };
        }>(`/post/${postId}/media`, {
            query: { limit: 100 },
        });

        if (res && res.success && res.data?.list) {
            mediaList.value = res.data.list.map((m) => ({
                id: m.id,
                type: m.type,
                title: m.title || null,
                url: m.url || null,
                previews: m.previews,
            }));
        }
    } catch (err) {
        console.error("Failed to load trashed post media:", err);
    } finally {
        isLoading.value = false;
    }
};

watch(
    () => [props.open, props.item] as const,
    ([isOpen, item]) => {
        if (!isOpen || !item) {
            mediaList.value = [];
            currentIndex.value = 0;
            return;
        }

        currentIndex.value = 0;

        if (item.item_type === "post") {
            // Seed the post's preview as a placeholder for instant feedback
            const initialPreview = previewLargestUrl(item.previews);
            if (initialPreview) {
                mediaList.value = [
                    {
                        id: "initial-preview",
                        type: "IMAGE",
                        title: item.title,
                        url: initialPreview,
                        previews: item.previews,
                    },
                ];
            } else {
                mediaList.value = [];
            }

            void fetchPostMedia(item.id);
        } else {
            // Standalone media item
            mediaList.value = [
                {
                    id: item.id,
                    type: item.type,
                    title: item.title || item.description || null,
                    url: item.url,
                    previews: item.previews,
                },
            ];
            isLoading.value = false;
        }
    },
    { immediate: true },
);

// Keyboard navigation
const handleKeydown = (e: KeyboardEvent) => {
    if (!props.open) return;

    if (e.key === "Escape") {
        close();
    } else if (e.key === "ArrowLeft") {
        previous();
    } else if (e.key === "ArrowRight") {
        next();
    }
};

onMounted(() => {
    window.addEventListener("keydown", handleKeydown);
});

onUnmounted(() => {
    window.removeEventListener("keydown", handleKeydown);
});
</script>

<template>
    <div
        v-if="open && item"
        class="dark fixed inset-0 z-50 flex flex-col bg-background/95 text-foreground backdrop-blur-md select-none transition-opacity duration-200"
        role="dialog"
        aria-modal="true"
        :aria-label="$t('trash.preview.title')"
    >
        <!-- Top Toolbar Strip -->
        <header class="h-14 sm:h-16 px-4 sm:px-6 shrink-0 border-b flex items-center justify-between gap-3 sm:gap-4 bg-background/90 z-20">
            <!-- Left: Status badge & Title / Author info -->
            <div class="flex items-center gap-2.5 sm:gap-3.5 min-w-0 flex-1">
                <span
                    class="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-bold bg-warning/12 text-warning border border-warning/30 tracking-tight"
                >
                    <AlertTriangle class="w-3 h-3 text-warning" />
                    <span>{{ $t("trash.preview.badge") }}</span>
                </span>

                <div class="min-w-0 flex flex-col justify-center">
                    <div class="flex items-center gap-2">
                        <h2 class="text-xs sm:text-sm font-bold text-foreground truncate max-w-xs sm:max-w-md md:max-w-lg">
                            {{ getItemTitle(item) }}
                        </h2>
                    </div>

                    <div class="flex items-center gap-2 text-xs text-muted-foreground mt-0.5 truncate">
                        <span v-if="postItem?.author_name" class="font-medium text-foreground truncate">
                            {{ postItem.author_name }}
                        </span>
                        <span
                            v-if="item.source && item.source !== 'UNKNOWN'"
                            class="text-xs px-1 py-0.2 bg-muted text-muted-foreground rounded-sm border"
                        >
                            {{ formatSource(item.source) }}
                        </span>
                        <span class="text-muted-foreground">•</span>
                        <span class="font-mono text-muted-foreground text-xs tabular-nums">
                            {{ formatRecycleTime(item.recycle_time) }}
                        </span>
                    </div>
                </div>
            </div>

            <!-- Right: Counter & Actions -->
            <div class="flex items-center gap-2 sm:gap-3 shrink-0">
                <!-- Media Counter -->
                <span
                    v-if="mediaList.length > 1"
                    class="hidden sm:inline-flex items-center px-2.5 py-1 rounded-md text-xs font-mono font-medium text-foreground bg-card border tabular-nums shadow-xs"
                >
                    {{ currentIndex + 1 }} / {{ mediaList.length }}
                </span>

                <!-- Restore Button -->
                <Button
                    @click="handleRestore"
                    variant="outline"
                    class="h-8.5 px-3 rounded-lg text-xs font-bold gap-1.5 shadow-xs cursor-pointer active:scale-95"
                >
                    <RotateCcw class="w-3.5 h-3.5 text-muted-foreground" />
                    <span>{{ $t("trash.preview.restore") }}</span>
                </Button>

                <!-- Permanent Delete Button -->
                <Button
                    @click="handleDelete"
                    variant="destructive"
                    class="h-8.5 px-3 rounded-lg text-xs font-bold gap-1.5 shadow-xs cursor-pointer active:scale-95"
                >
                    <Trash2 class="w-3.5 h-3.5" />
                    <span>{{ $t("trash.preview.permanent_delete") }}</span>
                </Button>

                <div class="h-4 w-[1px] bg-border mx-0.5" />

                <!-- Close Button -->
                <button
                    type="button"
                    @click="close"
                    class="w-8.5 h-8.5 rounded-lg flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-accent transition-[color,background-color,transform] cursor-pointer active:scale-95"
                    :title="$t('common.close')"
                >
                    <X class="w-5 h-5" />
                </button>
            </div>
        </header>

        <!-- Main Media Stage -->
        <main class="flex-1 min-h-0 relative flex items-center justify-center p-4 sm:p-6 overflow-hidden">
            <!-- Left Chevron -->
            <button
                v-if="mediaList.length > 1"
                type="button"
                @click="previous"
                :disabled="!canPrevious"
                class="absolute left-3 sm:left-6 z-30 w-10 h-10 sm:w-11 sm:h-11 rounded-full bg-card/80 hover:bg-accent text-foreground border flex items-center justify-center shadow-xl backdrop-blur-sm cursor-pointer disabled:opacity-20 disabled:pointer-events-none active:scale-95 transition-[color,background-color,opacity,transform]"
                :aria-label="$t('common.previous')"
            >
                <ChevronLeft class="w-5 h-5" />
            </button>

            <!-- Media Viewport -->
            <div class="relative w-full h-full flex items-center justify-center">
                <!-- Loading State -->
                <div
                    v-if="isLoading && mediaList.length === 0"
                    class="flex flex-col items-center justify-center gap-3 text-muted-foreground"
                >
                    <Loader2 class="w-8 h-8 animate-spin text-muted-foreground" />
                    <span class="text-xs font-medium">{{ $t("trash.preview.loading") }}</span>
                </div>

                <!-- Empty State -->
                <div v-else-if="!currentMedia" class="flex flex-col items-center justify-center gap-2 text-muted-foreground">
                    <FileText class="w-10 h-10 stroke-[1.5]" />
                    <span class="text-xs font-medium">{{ $t("trash.preview.no_media") }}</span>
                </div>

                <!-- Active Image View -->
                <div
                    v-else-if="currentMedia.type === 'IMAGE' || currentMedia.type === 'LIVE_PHOTO'"
                    class="relative max-w-full max-h-full flex items-center justify-center"
                >
                    <HeicImage
                        v-if="isHeic(getMediaDisplayUrl(currentMedia))"
                        :src="getMediaDisplayUrl(currentMedia)"
                        :alt="currentMedia.title || $t('trash.preview.media_alt')"
                        class="max-w-full max-h-[calc(100vh-160px)] object-contain rounded-lg shadow-2xl ring-1 ring-border"
                        loading="eager"
                    />
                    <img
                        v-else
                        :src="getMediaDisplayUrl(currentMedia)"
                        :alt="currentMedia.title || $t('trash.preview.media_alt')"
                        class="max-w-full max-h-[calc(100vh-160px)] object-contain rounded-lg shadow-2xl ring-1 ring-border"
                        loading="eager"
                    />
                </div>

                <!-- Active Video View -->
                <div v-else-if="currentMedia.type === 'VIDEO'" class="relative max-w-full max-h-full flex items-center justify-center">
                    <video
                        controls
                        playsinline
                        autoplay
                        :src="getMediaDisplayUrl(currentMedia)"
                        :poster="previewPosterUrl(currentMedia.previews) || undefined"
                        class="max-w-full max-h-[calc(100vh-160px)] rounded-lg shadow-2xl ring-1 ring-border bg-black"
                    ></video>
                </div>

                <!-- Fallback Media View -->
                <div v-else class="relative max-w-full max-h-full flex items-center justify-center">
                    <img
                        v-if="previewLargestUrl(currentMedia.previews)"
                        :src="previewLargestUrl(currentMedia.previews)!"
                        :alt="currentMedia.title || $t('trash.preview.media_alt')"
                        class="max-w-full max-h-[calc(100vh-160px)] object-contain rounded-lg shadow-2xl ring-1 ring-border"
                    />
                    <div v-else class="text-muted-foreground text-xs flex flex-col items-center gap-2">
                        <ImageIcon class="w-10 h-10" />
                        <span>{{ formatMediaType(currentMedia.type) }}</span>
                    </div>
                </div>
            </div>

            <!-- Right Chevron -->
            <button
                v-if="mediaList.length > 1"
                type="button"
                @click="next"
                :disabled="!canNext"
                class="absolute right-3 sm:right-6 z-30 w-10 h-10 sm:w-11 sm:h-11 rounded-full bg-card/80 hover:bg-accent text-foreground border flex items-center justify-center shadow-xl backdrop-blur-sm cursor-pointer disabled:opacity-20 disabled:pointer-events-none active:scale-95 transition-[color,background-color,opacity,transform]"
                :aria-label="$t('common.next')"
            >
                <ChevronRight class="w-5 h-5" />
            </button>
        </main>

        <!-- Bottom Thumbnail Strip -->
        <footer
            v-if="mediaList.length > 1"
            class="h-16 sm:h-20 shrink-0 px-4 sm:px-6 py-2 border-t bg-background/90 flex items-center justify-center gap-2 overflow-x-auto z-20"
        >
            <div class="flex items-center gap-2 max-w-full overflow-x-auto py-1 px-2 scrollbar-none">
                <button
                    v-for="(m, idx) in mediaList"
                    :key="m.id || idx"
                    type="button"
                    @click="currentIndex = idx"
                    class="relative h-11 sm:h-13 aspect-square rounded-md overflow-hidden shrink-0 border transition-[opacity,border-color,box-shadow,transform] cursor-pointer focus:outline-none"
                    :class="
                        currentIndex === idx
                            ? 'ring-2 ring-primary border-primary scale-105 shadow-md'
                            : 'border-border opacity-60 hover:opacity-100 hover:border-foreground/40'
                    "
                    :title="m.title || $t('trash.preview.media_item_title', { index: idx + 1 })"
                >
                    <img
                        v-if="previewThumbnailUrl(m.previews)"
                        :src="previewThumbnailUrl(m.previews)!"
                        :alt="m.title || $t('trash.preview.thumb_alt')"
                        class="w-full h-full object-cover"
                        loading="lazy"
                    />

                    <!-- Video badge -->
                    <div
                        v-if="m.type === 'VIDEO'"
                        class="absolute bottom-0.5 right-0.5 w-3.5 h-3.5 bg-black/70 rounded-xs flex items-center justify-center text-white"
                    >
                        <VideoIcon class="w-2.5 h-2.5" />
                    </div>
                </button>
            </div>
        </footer>
    </div>
</template>
