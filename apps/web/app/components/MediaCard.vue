<script setup lang="ts">
import { ref, watch, nextTick } from "vue";
import { useQueryClient } from "@tanstack/vue-query";
import { useQueueMediaAi, useRetryMediaSync, type MappedMediaItem } from "@/queries/media";
import { mediaKeys, trashKeys } from "@/queries/keys";
import { Play, Layers, Loader2, FileImage, Trash, Clock, AlertCircle, Sparkles, RotateCcw } from "@lucide/vue";
import LocalTime from "@/components/LocalTime.vue";
import SourceErrorNote from "@/components/SourceErrorNote.vue";
import RatingBadge from "@/components/rating/RatingBadge.vue";
import { canRetry } from "@/utils/source-errors";
import { Checkbox } from "@/components/ui/checkbox";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu";

import { toast } from "vue-sonner";
import { useApi } from "@/composables/useApi";

const { t } = useI18n();

const { media, isSelected, isChecked, canMove, showCheckbox } = defineProps<{
    media: MappedMediaItem;
    isSelected?: boolean;
    isChecked?: boolean;
    canMove?: boolean;
    showCheckbox?: boolean;
}>();

const emit = defineEmits<{
    toggleChecked: [checked: boolean];
    click: [event: MouseEvent];
    /** Open the media in the editor, where its failed sources can be fixed. */
    edit: [];
}>();

const videoRef = ref<HTMLVideoElement | null>(null);
const isHovered = ref(false);

watch(isHovered, async (hovering) => {
    if (media.type?.toLowerCase() === "video") {
        if (hovering) {
            await nextTick();
            if (videoRef.value) {
                videoRef.value.play().catch(() => {});
            }
        } else {
            if (videoRef.value) {
                videoRef.value.pause();
                videoRef.value.currentTime = 0;
            }
        }
    }
});

const handleMouseEnter = () => {
    if (typeof window !== "undefined" && window.matchMedia("(hover: hover)").matches) {
        isHovered.value = true;
    }
};

const handleMouseLeave = () => {
    isHovered.value = false;
};

const queryClient = useQueryClient();
const { mutateAsync: retrySync, isPending: isRetryingSync } = useRetryMediaSync();
const { mutateAsync: queueAi, isPending: isQueueingAi } = useQueueMediaAi();
const isRegenerating = ref(false);

interface ApiResponse {
    success: boolean;
}

const handleRegeneratePreviews = async () => {
    if (!media.id) return;

    isRegenerating.value = true;
    try {
        const response = await useApi<ApiResponse>(`/media/${media.id}/regenerate-previews`, {
            method: "POST",
        });
        if (response && response.success) {
            toast.success(t("media.previews.queued"));
        } else {
            throw new Error();
        }
    } catch {
        toast.error(t("media.previews.failed"));
    } finally {
        isRegenerating.value = false;
    }
};

const handleDelete = async () => {
    try {
        const response = await useApi<ApiResponse>(`/media/trash/${media.id}`, { method: "POST" });
        if (response && response.success) {
            toast.success(t("toasts.media_trashed", "Media moved to trash."));
            void queryClient.invalidateQueries({ queryKey: mediaKeys.all });
            void queryClient.invalidateQueries({ queryKey: trashKeys.all });
        } else {
            throw new Error();
        }
    } catch {
        toast.error(t("toasts.media_trash_failed", "Unable to move media to trash. Try again."));
    }
};

const handleRetrySync = async () => {
    try {
        const res = await retrySync([media.id]);
        const count = res.data?.retriedCount ?? 0;
        if (count > 0) toast.success(t("sync.retry_queued", { count }));
        else toast.info(t("sync.nothing_to_retry"));
    } catch {
        toast.error(t("sync.retry_failed"));
    }
};

const handleQueueAi = async () => {
    try {
        await queueAi([media.id]);
        toast.success(t("toasts.ai_queued", "AI enrichment queued."));
    } catch {
        toast.error(t("toasts.ai_queue_failed", "Unable to queue AI enrichment. Try again."));
    }
};
</script>

<template>
    <ContextMenu>
        <ContextMenuTrigger as-child>
            <div
                class="group relative flex flex-col gap-2 p-2 rounded-xl transition-[background-color,border-color,box-shadow] duration-200 cursor-pointer"
                :class="isSelected ? 'bg-accent ring-2 ring-primary' : 'hover:bg-accent'"
                @mouseenter="handleMouseEnter"
                @mouseleave="handleMouseLeave"
                @click="emit('click', $event)"
            >
                <!-- Shown on hover or focus; hidden, it lets taps through to the card. -->
                <div
                    v-if="canMove !== false"
                    class="absolute top-4 left-4 z-20"
                    :class="
                        showCheckbox
                            ? ''
                            : 'pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100'
                    "
                    @click.stop
                >
                    <Checkbox
                        :model-value="isChecked"
                        class="size-5 border-white/80 bg-white/90 shadow-sm data-[state=checked]:bg-primary data-[state=checked]:border-primary data-[state=checked]:text-primary-foreground"
                        :aria-label="$t('common.select_item', { name: media.title || $t('media.untitled') })"
                        @update:model-value="emit('toggleChecked', $event === true)"
                    />
                </div>

                <div class="relative aspect-4/3 rounded-lg overflow-hidden border bg-muted/50">
                    <!-- Stack Indicator (1/N) -->
                    <div
                        v-if="media.media_count > 1"
                        class="absolute top-2 right-2 z-10 bg-black/60 text-white text-xs font-medium px-1.5 py-0.5 rounded flex items-center gap-1 backdrop-blur-sm"
                    >
                        <Layers class="w-3 h-3" />
                        {{ media.media_count }}
                    </div>
                    <RatingBadge :rating="media.rating" class="absolute bottom-2 right-2 z-10" />

                    <!-- Image Card -->
                    <img
                        v-if="media.type?.toLowerCase() !== 'video' && media.thumbnail"
                        :src="media.thumbnail"
                        :srcset="media.srcset ?? undefined"
                        sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 25vw"
                        :alt="media.title || 'Image'"
                        class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                        loading="lazy"
                    />

                    <!-- No preview yet -->
                    <div
                        v-else-if="media.type?.toLowerCase() !== 'video'"
                        class="w-full h-full flex items-center justify-center text-muted-foreground"
                    >
                        <FileImage class="w-8 h-8" />
                    </div>

                    <!-- Video Card -->
                    <div v-else class="w-full h-full relative">
                        <video
                            v-if="isHovered"
                            ref="videoRef"
                            :src="`${media.url}#t=0.01`"
                            :poster="media.poster || undefined"
                            class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                            muted
                            playsinline
                            loop
                            preload="metadata"
                        ></video>

                        <img
                            v-if="media.poster && !isHovered"
                            :src="media.poster || ''"
                            :srcset="media.srcset ?? undefined"
                            sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 25vw"
                            :alt="media.title || 'Video Cover'"
                            class="absolute inset-0 w-full h-full object-cover transition-transform duration-300 group-hover:scale-105 pointer-events-none"
                            loading="lazy"
                        />

                        <!-- Fallback placeholder if no poster and not hovered -->
                        <div
                            v-else-if="!media.poster && !isHovered"
                            class="absolute inset-0 flex flex-col items-center justify-center bg-muted/50 text-muted-foreground pointer-events-none"
                        >
                            <Play class="w-8 h-8 opacity-40" />
                        </div>

                        <div
                            class="absolute inset-0 flex items-center justify-center bg-black/10 group-hover:bg-transparent transition-colors pointer-events-none"
                        >
                            <div v-if="!isHovered" class="bg-white/90 p-2 rounded-full shadow-sm backdrop-blur-sm">
                                <Play class="w-4 h-4 text-black fill-black ml-0.5" />
                            </div>
                        </div>
                    </div>
                </div>

                <div class="flex flex-col px-1">
                    <h2 class="text-sm font-medium text-foreground group-hover:text-foreground group-hover:underline transition-colors">
                        <!-- The card's keyboard path: Enter clicks the card, the context-menu key opens its menu. -->
                        <button
                            type="button"
                            class="block w-full truncate text-start outline-none after:pointer-events-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-3 focus-visible:after:ring-ring/50"
                        >
                            {{ media.title || $t("media.untitled") }}
                        </button>
                    </h2>
                    <div class="text-xs text-muted-foreground flex items-center gap-2 mt-0.5">
                        <LocalTime :value="media.published_time ?? media.create_time" />
                    </div>
                    <div class="flex items-center gap-2 mt-1">
                        <!-- Media Sync Status (Low Presence): a failure opens the editor, where it is fixed -->
                        <button
                            v-if="media.error_kind"
                            type="button"
                            class="min-w-0 text-left hover:underline"
                            :title="$t('sync.edit')"
                            @click.stop="emit('edit')"
                        >
                            <SourceErrorNote :status="media.sync_status" :kind="media.error_kind" compact />
                        </button>
                        <SourceErrorNote v-else :status="media.sync_status" :kind="null" compact />

                        <!-- Media AI Status Badge (Low Presence) -->
                        <template v-if="media.ai_status">
                            <span
                                v-if="media.ai_status === 'COMPLETED'"
                                class="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground select-none"
                            >
                                <Sparkles class="size-3 text-muted-foreground shrink-0" />
                                <span>AI Ready</span>
                            </span>
                            <span
                                v-else-if="media.ai_status === 'PENDING'"
                                class="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground"
                            >
                                <Clock class="size-3 shrink-0" />
                                <span>AI Pending</span>
                            </span>
                            <span
                                v-else-if="media.ai_status === 'FAILED'"
                                class="inline-flex items-center gap-1 text-xs font-medium text-destructive cursor-help"
                                :title="media.ai_error || 'AI Enrichment failed'"
                            >
                                <AlertCircle class="size-3 shrink-0" />
                                <span>AI Failed</span>
                            </span>
                        </template>
                    </div>
                    <div v-if="media.matched_details" class="flex flex-wrap gap-1 mt-1.5 animate-fade-in">
                        <span
                            v-if="media.matched_details.keyword"
                            class="text-xs px-1.5 py-0.5 rounded font-medium tone-blue-500 bg-tone/12 border border-tone/27"
                            :title="$t('search.keyword_search', 'Keyword Search')"
                        >
                            Keyword
                        </span>
                        <span
                            v-if="media.matched_details.text_semantic"
                            class="text-xs px-1.5 py-0.5 rounded font-medium tone-purple-500 bg-tone/12 border border-tone/27"
                            :title="`${$t('search.text_embedding')}: ${media.matched_details.text_semantic.distance?.toFixed(4)}`"
                        >
                            Text AI
                        </span>
                        <span
                            v-if="media.matched_details.visual_semantic"
                            class="text-xs px-1.5 py-0.5 rounded font-medium tone-amber-500 bg-tone/12 border border-tone/27"
                            :title="`${$t('search.image_embedding')}: ${media.matched_details.visual_semantic.distance?.toFixed(4)}`"
                        >
                            Visual AI
                        </span>
                    </div>
                </div>
            </div>
        </ContextMenuTrigger>
        <ContextMenuContent class="w-52">
            <ContextMenuItem :disabled="isRegenerating" class="flex items-center gap-2" @click.stop="handleRegeneratePreviews">
                <Loader2 v-if="isRegenerating" class="w-4 h-4 animate-spin" />
                <FileImage v-else class="w-4 h-4" />
                <span>{{ $t("media.actions.regenerate_previews") }}</span>
            </ContextMenuItem>
            <ContextMenuItem
                v-if="canRetry(media.sync_status, media.error_kind)"
                :disabled="isRetryingSync"
                class="flex items-center gap-2"
                @click.stop="handleRetrySync"
            >
                <Loader2 v-if="isRetryingSync" class="w-4 h-4 animate-spin" />
                <RotateCcw v-else class="w-4 h-4" />
                <span>{{ $t("sync.retry") }}</span>
            </ContextMenuItem>
            <ContextMenuItem :disabled="isQueueingAi" class="flex items-center gap-2" @click.stop="handleQueueAi">
                <Loader2 v-if="isQueueingAi" class="w-4 h-4 animate-spin" />
                <Sparkles class="w-4 h-4" />
                <span>{{ $t("media.actions.queue_ai", "Queue for AI") }}</span>
            </ContextMenuItem>
            <ContextMenuItem
                class="flex items-center gap-2 text-destructive focus:text-destructive focus:bg-destructive/10"
                @click.stop="handleDelete"
            >
                <Trash class="w-4 h-4" />
                <span>{{ $t("common.delete", "Delete") }}</span>
            </ContextMenuItem>
        </ContextMenuContent>
    </ContextMenu>
</template>
