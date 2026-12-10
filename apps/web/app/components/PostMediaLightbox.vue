<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ChevronLeft, ChevronRight, Info, X } from "@lucide/vue";
import { DialogContent, DialogDescription, DialogPortal, DialogRoot, DialogTitle } from "reka-ui";
import { usePostMediaQuery, type SeedMedia } from "@/queries/posts";
import { usePrefetchMediaDetail, useSetRating } from "@/queries/ratings";
import { MediaType } from "@/types/post";
import { ratingForKey } from "@/utils/rating-keys";
import MediaInspector from "./MediaInspector.vue";

/**
 * The media of one post, full screen, for the reading layout (DESIGN.md "Post detail"). It moves through that post's
 * media only, looping at the ends, and holds every media interaction: the inspector beside it and the 1–5 keys act on
 * the item it shows.
 */
const props = defineProps<{
    postId: string;
    /** The item to open on. */
    mediaId: string;
    /** What the caller already knows of the post's media, shown until the full items load. */
    previewMedia?: SeedMedia[];
}>();
const emit = defineEmits<{ close: []; changed: [] }>();

const mediaQuery = usePostMediaQuery(
    () => props.postId,
    () => props.previewMedia,
);
const { list, page, total, totalPages, isPlaceholderData } = mediaQuery;
const prefetchMediaDetail = usePrefetchMediaDetail();
const { mutate: setRating } = useSetRating();

const currentId = ref(props.mediaId);
const current = computed(() => list.value.find((media) => media.id === currentId.value) ?? null);
const index = computed(() => list.value.findIndex((media) => media.id === currentId.value));
const isSidebarOpen = ref(true);
const inspectorTab = ref<"details" | "files">("details");
const zoom = ref(1);

/** Which end of a page being loaded to land on once it arrives, when navigation crossed a page boundary. */
const landOnEdge = ref<"first" | "last" | null>(null);
watch(list, (items) => {
    if (isPlaceholderData.value) return;
    const edge = landOnEdge.value;
    if (edge && items.length > 0) {
        landOnEdge.value = null;
        currentId.value = (edge === "first" ? items[0] : items[items.length - 1])!.id;
    } else if (!edge && !items.some((media) => media.id === currentId.value)) {
        // The item left the post (trashed from the inspector): show another, or close once none is left.
        if (items[0]) currentId.value = items[0].id;
        else emit("close");
    }
});

const goToPage = (target: number, edge: "first" | "last") => {
    if (target === page.value) {
        const items = list.value;
        const media = edge === "first" ? items[0] : items[items.length - 1];
        if (media) currentId.value = media.id;
        return;
    }
    landOnEdge.value = edge;
    page.value = target;
};

const step = (direction: 1 | -1) => {
    if (total.value <= 1 || index.value < 0) return;
    const next = list.value[index.value + direction];
    if (next) {
        currentId.value = next.id;
        return;
    }
    // Past the end of this page: the next page, or round to the other end of the post.
    if (direction === 1) goToPage(page.value < totalPages.value ? page.value + 1 : 1, "first");
    else goToPage(page.value > 1 ? page.value - 1 : totalPages.value, "last");
};

watch(
    current,
    (media) => {
        zoom.value = 1;
        inspectorTab.value = "details";
        if (!media) return;
        prefetchMediaDetail(media.id);
        for (const offset of [-1, 1]) {
            const neighbour = list.value[index.value + offset];
            if (neighbour) prefetchMediaDetail(neighbour.id);
        }
    },
    { immediate: true },
);

const isZoomable = computed(() => current.value?.type === MediaType.IMAGE || current.value?.type === MediaType.LIVE_PHOTO);
const counter = computed(() => (current.value ? `${current.value.position + 1} / ${total.value}` : ""));

const handleKeydown = (event: KeyboardEvent) => {
    // Controls that use the key themselves, such as the inspector's tabs, have already handled it.
    if (event.defaultPrevented) return;
    const target = event.target;
    if (target instanceof HTMLElement && target.closest("input, textarea, select, [contenteditable='true']")) return;
    if (event.key === "ArrowLeft") step(-1);
    else if (event.key === "ArrowRight") step(1);
    else {
        const rating = ratingForKey(event);
        if (rating === undefined || !current.value) return;
        setRating({ type: "media", id: current.value.id, value: rating });
    }
    event.preventDefault();
};

const controlClass =
    "flex size-10 items-center justify-center rounded-full bg-black/45 text-white/90 backdrop-blur-md transition-[background-color,scale] duration-200 hover:bg-black/70 hover:text-white active:scale-95 cursor-pointer outline-none focus-visible:ring-3 focus-visible:ring-ring/50";
</script>

<template>
    <DialogRoot :open="true" @update:open="(open) => !open && emit('close')">
        <DialogPortal>
            <DialogContent
                class="dark fixed inset-0 z-[200] flex flex-col bg-black text-foreground outline-none md:flex-row"
                @keydown="handleKeydown"
            >
                <DialogTitle class="sr-only">{{ $t("post_detail.reading.lightbox_title") }}</DialogTitle>
                <DialogDescription class="sr-only">{{ counter }}</DialogDescription>

                <section class="relative isolate flex min-h-0 min-w-0 flex-1 select-none">
                    <UniversalMediaViewer
                        :key="current?.id ?? 'loading'"
                        :media="current"
                        :is-loading="!current"
                        :interactive="isZoomable"
                        :zoom="zoom"
                        :hide-badge="false"
                        autoplay
                        @zoom-change="zoom = $event"
                    />

                    <div
                        class="absolute inset-x-3 top-[max(12px,env(safe-area-inset-top))] z-40 flex items-center justify-between gap-2 md:inset-x-4"
                    >
                        <button
                            type="button"
                            :class="controlClass"
                            :aria-label="$t('post_detail.reading.close_lightbox')"
                            @click="emit('close')"
                        >
                            <X class="size-5" />
                        </button>
                        <div class="flex items-center gap-2">
                            <span
                                v-if="total > 1 && current"
                                class="flex h-9 items-center rounded-full bg-black/45 px-3 font-mono text-xs font-medium tabular-nums text-white/90 backdrop-blur-md"
                                aria-hidden="true"
                            >
                                {{ counter }}
                            </span>
                            <button
                                type="button"
                                :class="controlClass"
                                :aria-pressed="isSidebarOpen"
                                :aria-label="isSidebarOpen ? $t('post_detail.hide_details') : $t('post_detail.show_details')"
                                @click="isSidebarOpen = !isSidebarOpen"
                            >
                                <Info class="size-5" />
                            </button>
                        </div>
                    </div>

                    <template v-if="total > 1">
                        <button
                            type="button"
                            :class="[controlClass, 'absolute top-1/2 left-3 z-30 -translate-y-1/2 md:left-4']"
                            :aria-label="$t('post_detail.previous_media')"
                            @click="step(-1)"
                        >
                            <ChevronLeft class="size-5 -translate-x-px" />
                        </button>
                        <button
                            type="button"
                            :class="[controlClass, 'absolute top-1/2 right-3 z-30 -translate-y-1/2 md:right-4']"
                            :aria-label="$t('post_detail.next_media')"
                            @click="step(1)"
                        >
                            <ChevronRight class="size-5 translate-x-px" />
                        </button>
                    </template>
                </section>

                <aside
                    v-if="isSidebarOpen && current"
                    class="flex h-[45vh] w-full shrink-0 flex-col border-t bg-background md:h-full md:w-96 md:border-t-0 md:border-l lg:w-[440px]"
                >
                    <MediaInspector
                        v-model:tab="inspectorTab"
                        :media-id="current.id"
                        @changed="emit('changed')"
                        @trashed="emit('changed')"
                    />
                </aside>
            </DialogContent>
        </DialogPortal>
    </DialogRoot>
</template>
