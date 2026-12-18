<script setup lang="ts">
import { ref, watch, nextTick, computed } from "vue";
import type { Post } from "@/types/post";
import { Play, Loader2, FileImage, Link as LinkIcon, Trash, Clock, AlertCircle, Sparkles, RotateCcw } from "@lucide/vue";
import { Checkbox } from "@/components/ui/checkbox";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu";
import { toast } from "vue-sonner";
import { useApi } from "@/composables/useApi";
import { useQueryClient } from "@tanstack/vue-query";
import { useQueuePostAi, useRetryPostSync } from "@/queries/posts";
import { postKeys, trashKeys } from "@/queries/keys";
import { useAppLayout } from "@/composables/useAppLayout";
import SourceErrorNote from "@/components/SourceErrorNote.vue";
import RatingBadge from "@/components/rating/RatingBadge.vue";
import { canRetry } from "@/utils/source-errors";
import { previewSrcset, previewThumbnailUrl } from "@/utils/media";
import { replyLine } from "@/utils/post-context";

const { post, isSelected, isChecked, showCheckbox } = defineProps<{
    post: Post;
    isSelected?: boolean;
    isChecked?: boolean;
    showCheckbox?: boolean;
}>();

const emit = defineEmits<{
    toggleChecked: [checked: boolean];
    click: [event: MouseEvent];
}>();

const videoRef = ref<HTMLVideoElement | null>(null);
const isHovered = ref(false);
const isRegenerating = ref(false);
const queryClient = useQueryClient();
const { mutateAsync: retrySync, isPending: isRetryingSync } = useRetryPostSync();
const { mutateAsync: queueAi, isPending: isQueueingAi } = useQueuePostAi();
const { postItemAspectRatio, postLayoutMode } = useAppLayout();
const { t } = useI18n();

const coverUrl = computed(() => previewThumbnailUrl(post.cover?.previews));
const quoteCoverUrl = computed(() => previewThumbnailUrl(post.quote_cover));
const replyLabel = computed(() => replyLine(post.reply_to, t));

const cardAspectRatioStyle = computed(() => {
    const ratio = postItemAspectRatio.value || "3:4";
    if (ratio === "auto") {
        return { aspectRatio: "auto" };
    }
    const parts = ratio.split(":");
    if (parts.length === 2) {
        return { aspectRatio: `${parts[0]} / ${parts[1]}` };
    }
    return { aspectRatio: "3 / 4" };
});

watch(isHovered, async (hovering) => {
    const firstMedia = post.media?.[0];
    if (post.type === "MULTI_MEDIA" && firstMedia?.type === "VIDEO") {
        if (hovering) {
            // Wait for DOM to update and mount the video element
            await nextTick();
            if (videoRef.value) {
                videoRef.value.play().catch(() => {});
            }
        } else {
            if (videoRef.value) {
                videoRef.value.pause();
                // Reset to first frame or keep where it is? Usually reset feels cleaner for previews.
                videoRef.value.currentTime = 0;
            }
        }
    }
});

interface ApiResponse {
    success: boolean;
}

const handleRegeneratePreviews = async () => {
    const firstMedia = post.media?.[0];
    if (!firstMedia || !firstMedia.id) return;

    isRegenerating.value = true;
    try {
        const response = await useApi<ApiResponse>(`/media/${firstMedia.id}/regenerate-previews`, {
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

const handleCopyLink = () => {
    const url = window.location.origin + "/posts/" + post.id;
    navigator.clipboard.writeText(url);
    toast.success(t("toasts.link_copied", "Post link copied to clipboard."));
};

const handleDelete = async () => {
    try {
        const response = await useApi<ApiResponse>(`/post/trash/${post.id}`, { method: "POST" });
        if (response && response.success) {
            toast.success(t("toasts.post_trashed", "Post moved to trash."));
            void queryClient.invalidateQueries({ queryKey: postKeys.lists() });
            void queryClient.invalidateQueries({ queryKey: trashKeys.all });
        } else {
            throw new Error();
        }
    } catch {
        toast.error(t("toasts.post_trash_failed", "Unable to move post to trash. Try again."));
    }
};

const handleRetrySync = async () => {
    try {
        const res = await retrySync([post.id]);
        const count = res.data?.retriedCount ?? 0;
        if (count > 0) toast.success(t("sync.retry_queued", { count }));
        else toast.info(t("sync.nothing_to_retry"));
    } catch {
        toast.error(t("sync.retry_failed"));
    }
};

const handleQueueAi = async () => {
    try {
        await queueAi([post.id]);
        toast.success(t("toasts.ai_queued", "AI enrichment queued."));
    } catch {
        toast.error(t("toasts.ai_queue_failed", "Unable to queue AI enrichment. Try again."));
    }
};
const handleMouseEnter = () => {
    if (typeof window !== "undefined" && window.matchMedia("(hover: hover)").matches) {
        isHovered.value = true;
    }
};

const handleMouseLeave = () => {
    isHovered.value = false;
};

const getPlatformBadgeClass = (platform: string) => {
    switch (platform) {
        case "XHS":
            return "tone-red-500 bg-tone/12 border-tone/27";
        case "BILIBILI":
            return "tone-pink-500 bg-tone/12 border-tone/27";
        case "DOUYIN":
        case "TIKTOK":
            return "bg-foreground text-background border-foreground";
        case "YOUTUBE":
            return "tone-rose-500 bg-tone/12 border-tone/27";
        case "INSTAGRAM":
            return "tone-purple-500 bg-tone/12 border-tone/27";
        case "ZHIHU":
            return "tone-blue-500 bg-tone/12 border-tone/27";
        case "X":
            return "bg-foreground text-background border-foreground";
        default:
            return "bg-muted/50 text-muted-foreground border-border";
    }
};
</script>

<template>
    <ContextMenu>
        <ContextMenuTrigger as-child>
            <div
                class="group relative flex rounded-xl transition-[background-color,border-color,box-shadow] duration-200 cursor-pointer"
                :class="[
                    postLayoutMode === 'list'
                        ? 'flex-row items-center gap-4 p-3 border border-border bg-card hover:bg-accent hover:border-border'
                        : 'flex-col gap-2 p-2 hover:bg-accent',
                    isSelected ? 'bg-accent ring-2 ring-primary' : '',
                ]"
                @mouseenter="handleMouseEnter"
                @mouseleave="handleMouseLeave"
                @click="emit('click', $event)"
            >
                <!-- Shown on hover or focus; hidden, it lets taps through to the card. -->
                <div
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
                        :aria-label="$t('common.select_item', { name: post.title || $t('post_detail.untitled_post') })"
                        @update:model-value="emit('toggleChecked', $event === true)"
                    />
                </div>

                <div
                    class="relative rounded-lg overflow-hidden border bg-muted/50 shrink-0"
                    :style="postLayoutMode === 'list' ? undefined : cardAspectRatioStyle"
                    :class="[
                        postLayoutMode === 'list' ? 'w-28 sm:w-36 h-20 sm:h-24' : postItemAspectRatio === 'auto' ? 'min-h-36 max-h-80' : '',
                    ]"
                >
                    <!-- The post's own cover comes first, before its media (docs/content_model.zh-Hans.md "4.4") -->
                    <img
                        v-if="coverUrl"
                        :src="coverUrl"
                        :srcset="previewSrcset(post.cover?.previews) ?? undefined"
                        sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 25vw"
                        :alt="post.title"
                        class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                        loading="lazy"
                    />
                    <!-- Its cover has no preview yet -->
                    <div v-else-if="post.cover" class="w-full h-full flex items-center justify-center bg-muted/50 text-muted-foreground">
                        <FileImage class="w-8 h-8" />
                    </div>

                    <!-- No cover or media of its own: the quoted post's first media, else the text itself -->
                    <img
                        v-else-if="post.type === 'TEXT' && quoteCoverUrl"
                        :src="quoteCoverUrl"
                        :srcset="previewSrcset(post.quote_cover) ?? undefined"
                        sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 25vw"
                        :alt="post.title"
                        class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                        loading="lazy"
                    />
                    <!-- The text runs on past the card's height; the fade marks that it is cut, not finished. -->
                    <div v-else-if="post.type === 'TEXT'" class="w-full h-full overflow-hidden bg-card p-3 mask-b-from-75% mask-b-to-100%">
                        <p
                            class="whitespace-pre-line break-words text-foreground/80"
                            :class="postLayoutMode === 'list' ? 'text-xs line-clamp-4' : 'text-sm leading-relaxed line-clamp-[10]'"
                        >
                            {{ post.excerpt || post.title || $t("post_detail.untitled_post") }}
                        </p>
                    </div>

                    <!-- Image Card -->
                    <img
                        v-else-if="post.type === 'MULTI_MEDIA' && post.media?.[0]?.type !== 'VIDEO' && post.media?.[0]?.thumbnail"
                        :src="post.media[0].thumbnail"
                        :srcset="post.media?.[0]?.srcset ?? undefined"
                        sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 25vw"
                        :alt="post.title"
                        class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                        loading="lazy"
                    />

                    <!-- No preview yet -->
                    <div
                        v-else-if="post.type === 'MULTI_MEDIA' && post.media?.[0]?.type !== 'VIDEO'"
                        class="w-full h-full flex items-center justify-center bg-muted/50 text-muted-foreground"
                    >
                        <FileImage class="w-8 h-8" />
                    </div>

                    <!-- Video Card -->
                    <div v-else-if="post.type === 'MULTI_MEDIA' && post.media?.[0]?.type === 'VIDEO'" class="w-full h-full relative">
                        <video
                            v-if="isHovered"
                            ref="videoRef"
                            :src="`${post.media?.[0]?.url}#t=0.01`"
                            :poster="post.media?.[0]?.poster || undefined"
                            class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                            muted
                            playsinline
                            loop
                            preload="metadata"
                        ></video>

                        <img
                            v-if="post.media?.[0]?.poster && !isHovered"
                            :src="post.media?.[0]?.poster || ''"
                            :srcset="post.media?.[0]?.srcset ?? undefined"
                            sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 25vw"
                            :alt="post.title"
                            class="absolute inset-0 w-full h-full object-cover transition-transform duration-300 group-hover:scale-105 pointer-events-none"
                            loading="lazy"
                        />

                        <!-- Fallback placeholder if no poster and not hovered -->
                        <div
                            v-else-if="!post.media?.[0]?.poster && !isHovered"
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
                    <RatingBadge :rating="post.rating" class="absolute bottom-2 right-2 z-10" />
                </div>

                <div :class="postLayoutMode === 'list' ? 'flex-1 min-w-0 flex flex-col gap-1 justify-center' : 'flex flex-col px-1 gap-1'">
                    <!-- Author & Platform Info -->
                    <div class="flex items-center justify-between mt-1 gap-2">
                        <div v-if="post.author || post.author_avatar_url" class="flex items-center gap-1.5 min-w-0">
                            <img
                                v-if="post.author_avatar_url"
                                :src="post.author_avatar_url"
                                :alt="post.author || $t('post_detail.reading.unknown_author')"
                                class="w-5 h-5 rounded-full object-cover shrink-0"
                                loading="lazy"
                            />
                            <div
                                v-else-if="post.author"
                                class="w-5 h-5 rounded-full bg-muted flex items-center justify-center text-xs font-medium text-muted-foreground shrink-0"
                            >
                                {{ post.author.charAt(0).toUpperCase() }}
                            </div>
                            <span v-if="post.author" class="text-xs text-muted-foreground font-medium truncate">
                                {{ post.author }}
                            </span>
                        </div>
                        <span
                            v-if="post.platform"
                            class="ml-auto text-xs px-1.5 py-0.5 rounded font-semibold border shrink-0"
                            :class="getPlatformBadgeClass(post.platform)"
                        >
                            {{ $t("platforms." + post.platform) }}
                        </span>
                    </div>

                    <!-- What a reply answers, like the platform's "Replying to" (docs/content_model.zh-Hans.md "4.4") -->
                    <p v-if="replyLabel" class="truncate text-xs text-muted-foreground" :title="replyLabel">
                        {{ replyLabel }}
                    </p>

                    <h2
                        class="text-sm font-medium text-foreground group-hover:text-foreground group-hover:underline transition-colors mt-0.5"
                    >
                        <!-- The card's keyboard path: Enter clicks the card, the context-menu key opens its menu. -->
                        <button
                            type="button"
                            class="block w-full truncate text-start outline-none after:pointer-events-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-3 focus-visible:after:ring-ring/50"
                        >
                            {{ post.title || $t("post_detail.untitled_post") }}
                        </button>
                    </h2>
                    <div class="text-xs text-muted-foreground flex items-center gap-2 mt-0.5">
                        <span
                            v-if="
                                post.type !== 'TEXT' && (post.media?.[0]?.width || post.width) && (post.media?.[0]?.height || post.height)
                            "
                            >{{ post.media?.[0]?.width || post.width }}x{{ post.media?.[0]?.height || post.height }}</span
                        >
                        <span v-if="post.type !== 'TEXT' && post.size">{{ post.size }}</span>
                    </div>
                    <div class="flex items-center gap-2 mt-1">
                        <!-- Post Sync Status (Low Presence); the post detail lists what failed and how to fix it -->
                        <SourceErrorNote :status="post.sync_status" :kind="post.error_kind" compact />

                        <!-- AI Status Badge (Low Presence) -->
                        <template v-if="post.media?.[0]?.ai_status">
                            <span
                                v-if="post.media[0].ai_status === 'COMPLETED'"
                                class="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground select-none"
                            >
                                <Sparkles class="size-3 text-muted-foreground shrink-0" />
                                <span>AI Ready</span>
                            </span>
                            <span
                                v-else-if="post.media[0].ai_status === 'PENDING'"
                                class="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground"
                            >
                                <Clock class="size-3 shrink-0" />
                                <span>AI Pending</span>
                            </span>
                            <span
                                v-else-if="post.media[0].ai_status === 'FAILED'"
                                class="inline-flex items-center gap-1 text-xs font-medium text-destructive cursor-help"
                                :title="post.media[0].ai_error || 'AI Enrichment failed'"
                            >
                                <AlertCircle class="size-3 shrink-0" />
                                <span>AI Failed</span>
                            </span>
                        </template>
                    </div>
                    <div v-if="post.tags && post.tags.length > 0" class="flex flex-wrap gap-1.5 mt-2">
                        <span
                            v-for="tag in post.tags"
                            :key="tag"
                            class="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-muted/50 border text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                        >
                            {{ tag }}
                        </span>
                    </div>
                </div>
            </div>
        </ContextMenuTrigger>
        <ContextMenuContent class="w-52">
            <ContextMenuItem
                v-if="post.type === 'MULTI_MEDIA' && post.media?.[0]"
                :disabled="isRegenerating"
                class="flex items-center gap-2"
                @click.stop="handleRegeneratePreviews"
            >
                <Loader2 v-if="isRegenerating" class="w-4 h-4 animate-spin" />
                <FileImage v-else class="w-4 h-4" />
                <span>{{ $t("media.actions.regenerate_previews") }}</span>
            </ContextMenuItem>
            <ContextMenuItem
                v-if="canRetry(post.sync_status, post.error_kind)"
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
                <Sparkles v-else class="w-4 h-4" />
                <span>{{ $t("post.actions.queue_ai", "Queue for AI") }}</span>
            </ContextMenuItem>
            <ContextMenuItem class="flex items-center gap-2" @click.stop="handleCopyLink">
                <LinkIcon class="w-4 h-4" />
                <span>{{ $t("common.copy_link", "Copy Link") }}</span>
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
