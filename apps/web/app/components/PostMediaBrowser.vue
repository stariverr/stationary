<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import {
    ArrowDown,
    ArrowUp,
    ChevronLeft,
    ChevronRight,
    FileImage,
    FileText,
    Film,
    FileStack,
    Info,
    Link as LinkIcon,
    MoreVertical,
    Music,
    Plus,
    Search,
    Trash2,
    Unlink,
    X,
} from "@lucide/vue";
import { Button } from "@/components/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { MediaType, type MediaDetail } from "@/types/post";

type MediaTypeFilter = MediaType | "";
type MediaTypeSelection = MediaType | "ALL";

const props = defineProps<{
    list: MediaDetail[];
    activeMediaId: string | null;
    isLoading: boolean;
    total: number;
    page?: number;
    totalPages?: number;
}>();

const emit = defineEmits<{
    (event: "select-media", id: string): void;
    (event: "prefetch-media", id: string): void;
    (event: "inspect-media", id: string): void;
    (event: "prev-page"): void;
    (event: "next-page"): void;
    (event: "search-change", value: string): void;
    (event: "type-change", value: MediaTypeFilter): void;
    (event: "upload-media"): void;
    (event: "link-orphan"): void;
    (event: "shift-media", mediaId: string, direction: "left" | "right"): void;
    (event: "unlink-media", mediaId: string): void;
    (event: "trash-media", mediaId: string): void;
    (event: "edit-media", mediaId: string): void;
}>();

const { t } = useI18n();
const searchValue = ref("");
const selectedType = ref<MediaTypeSelection>("ALL");
let debounceTimer: ReturnType<typeof setTimeout> | null = null;

watch(searchValue, (value) => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => emit("search-change", value.trim()), 300);
});

onBeforeUnmount(() => {
    if (debounceTimer) clearTimeout(debounceTimer);
});

const clearSearch = () => {
    searchValue.value = "";
};

const selectType = (type: MediaTypeSelection) => {
    selectedType.value = type;
    emit("type-change", type === "ALL" ? "" : type);
};

const mediaTypes = [
    { labelKey: "common.all_media_types", value: "ALL" },
    { labelKey: "common.media_type_video", value: MediaType.VIDEO, icon: Film },
    { labelKey: "common.media_type_image", value: MediaType.IMAGE, icon: FileImage },
    { labelKey: "common.media_type_live_photo", value: MediaType.LIVE_PHOTO, icon: FileImage },
    { labelKey: "common.media_type_audio", value: MediaType.AUDIO, icon: Music },
    { labelKey: "common.media_type_pdf", value: MediaType.PDF, icon: FileText },
] as const;

const displayRange = computed(() => {
    if (props.list.length === 0) return t("post_detail.manage.items_empty");
    return t("post_detail.manage.items_range", {
        from: (props.list[0]?.position ?? 0) + 1,
        to: (props.list[props.list.length - 1]?.position ?? 0) + 1,
        total: props.total,
    });
});

const mediaTypeLabel = (type: MediaType) => getMediaTypeLabel(type, t);
const fallbackTitle = (position: number) => t("post_detail.media_item", { number: position + 1 });

const mediaListWithPreview = computed(() =>
    props.list.map((item) => ({
        ...item,
        previewUrl: previewThumbnailUrl(item.previews),
    })),
);
</script>

<template>
    <div class="flex h-full min-h-0 flex-col">
        <div class="shrink-0 space-y-3 border-b pb-3">
            <div class="flex items-center gap-2">
                <div class="relative flex flex-1 items-center">
                    <Search class="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-muted-foreground" />
                    <input
                        v-model="searchValue"
                        type="search"
                        :placeholder="$t('post_detail.manage.search_placeholder')"
                        class="h-8 w-full rounded-md border bg-background py-0 pl-8 pr-9 text-base md:text-xs text-foreground outline-none transition placeholder:text-muted-foreground hover:border-foreground/20 focus:border-ring focus:ring-2 focus:ring-ring/20"
                    />
                    <Button
                        v-if="searchValue"
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        class="absolute right-0.5 text-muted-foreground hover:text-foreground cursor-pointer"
                        :title="$t('post_detail.manage.clear_search')"
                        :aria-label="$t('post_detail.manage.clear_search')"
                        @click="clearSearch"
                    >
                        <X class="size-3.5" />
                    </Button>
                </div>
                <Button
                    type="button"
                    variant="outline"
                    size="icon-sm"
                    class="cursor-pointer"
                    :title="$t('post_detail.manage.upload_create')"
                    :aria-label="$t('post_detail.manage.upload_create')"
                    @click="emit('upload-media')"
                >
                    <Plus />
                </Button>
                <Button
                    type="button"
                    variant="outline"
                    size="icon-sm"
                    class="cursor-pointer"
                    :title="$t('post_detail.manage.link_orphan')"
                    :aria-label="$t('post_detail.manage.link_orphan')"
                    @click="emit('link-orphan')"
                >
                    <LinkIcon />
                </Button>
            </div>

            <div
                class="flex h-9 items-center gap-1 overflow-x-auto rounded-lg border border-border/60 bg-muted/80 p-1 scrollbar-none"
                role="tablist"
                :aria-label="$t('common.media_type')"
            >
                <button
                    v-for="type in mediaTypes"
                    :key="type.value"
                    type="button"
                    role="tab"
                    :aria-selected="selectedType === type.value"
                    class="h-full shrink-0 rounded-sm px-2.5 text-xs whitespace-nowrap transition-[color,background-color,box-shadow,transform] duration-150 cursor-pointer active:scale-[0.96] focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                    :class="
                        selectedType === type.value
                            ? 'border border-border/80 bg-card font-semibold text-foreground shadow-xs'
                            : 'border border-transparent font-medium text-muted-foreground hover:text-foreground'
                    "
                    @click="selectType(type.value)"
                >
                    {{ $t(type.labelKey) }}
                </button>
            </div>
        </div>

        <div class="min-h-0 flex-1 space-y-2 overflow-y-auto py-3 scrollbar-thin">
            <div
                v-if="isLoading && list.length === 0"
                class="flex items-center justify-center gap-2 p-8 text-muted-foreground"
                aria-busy="true"
            >
                <div class="h-4 w-4 animate-spin rounded-full border-2 border-input border-t-foreground"></div>
                <span class="text-xs">{{ $t("post_detail.manage.loading_playlist") }}</span>
            </div>

            <div
                v-else-if="list.length === 0"
                class="flex flex-col items-center justify-center gap-1.5 p-8 text-center text-muted-foreground"
            >
                <FileImage class="h-8 w-8 text-muted-foreground" />
                <p class="text-xs font-medium">{{ $t("post_detail.manage.no_media_found") }}</p>
                <p class="text-xs text-muted-foreground">{{ $t("post_detail.manage.adjust_filters_hint") }}</p>
            </div>

            <template v-else>
                <div
                    v-for="item in mediaListWithPreview"
                    :key="item.id"
                    class="group relative flex w-full items-center gap-3 rounded-lg border p-2 text-left transition-[background-color,border-color,box-shadow] duration-150"
                    :class="
                        activeMediaId === item.id
                            ? 'border-primary/40 bg-accent shadow-[inset_3px_0_0_var(--primary)]'
                            : 'bg-card hover:border-foreground/20 hover:bg-accent/50'
                    "
                >
                    <span
                        class="relative flex h-10 w-16 shrink-0 items-center justify-center overflow-hidden rounded-sm bg-muted outline-1 -outline-offset-1 outline-foreground/10"
                    >
                        <img
                            v-if="item.previewUrl"
                            :src="item.previewUrl"
                            :alt="item.title || fallbackTitle(item.position)"
                            class="h-full w-full object-cover"
                            loading="lazy"
                        />
                        <component
                            v-else
                            :is="item.type === 'VIDEO' ? Film : item.type === 'AUDIO' ? Music : FileImage"
                            class="h-4 w-4 text-muted-foreground"
                        />
                    </span>

                    <span class="min-w-0 flex-1">
                        <span class="flex items-center justify-between gap-2">
                            <span class="truncate text-xs font-medium text-foreground">{{
                                item.title || fallbackTitle(item.position)
                            }}</span>
                            <span class="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">#{{ item.position + 1 }}</span>
                        </span>
                        <span class="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                            <span
                                class="rounded-sm border border-border/60 bg-muted/80 px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground"
                                >{{ mediaTypeLabel(item.type) }}</span
                            >
                        </span>
                    </span>

                    <!-- Covers the row to select it. The actions menu stays a sibling above it, since a button cannot hold another. -->
                    <button
                        type="button"
                        class="absolute inset-0 rounded-lg cursor-pointer"
                        :aria-label="item.title || fallbackTitle(item.position)"
                        @pointerenter="emit('prefetch-media', item.id)"
                        @focus="emit('prefetch-media', item.id)"
                        @pointerdown="emit('prefetch-media', item.id)"
                        @click="emit('select-media', item.id)"
                    ></button>

                    <span
                        class="relative shrink-0 opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 has-[[aria-expanded=true]]:opacity-100"
                    >
                        <DropdownMenu>
                            <DropdownMenuTrigger as-child>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-sm"
                                    class="text-muted-foreground hover:text-foreground cursor-pointer"
                                    :title="$t('post_detail.manage.actions')"
                                    :aria-label="$t('post_detail.manage.actions')"
                                >
                                    <MoreVertical />
                                </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" class="z-[200] w-48">
                                <DropdownMenuItem
                                    :disabled="item.position === 0"
                                    class="cursor-pointer gap-2 py-2 text-xs"
                                    @click="emit('shift-media', item.id, 'left')"
                                >
                                    <ArrowUp class="h-4 w-4 text-muted-foreground" />
                                    {{ $t("post_detail.manage.move_up") }}
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                    :disabled="item.position === total - 1"
                                    class="cursor-pointer gap-2 py-2 text-xs"
                                    @click="emit('shift-media', item.id, 'right')"
                                >
                                    <ArrowDown class="h-4 w-4 text-muted-foreground" />
                                    {{ $t("post_detail.manage.move_down") }}
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem class="cursor-pointer gap-2 py-2 text-xs" @click="emit('inspect-media', item.id)">
                                    <Info class="h-4 w-4 text-muted-foreground" />
                                    {{ $t("post_detail.inspect_media") }}
                                </DropdownMenuItem>
                                <DropdownMenuItem class="cursor-pointer gap-2 py-2 text-xs" @click="emit('edit-media', item.id)">
                                    <FileStack class="h-4 w-4 text-muted-foreground" />
                                    {{ $t("post_detail.manage.edit_media") }}
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                    class="cursor-pointer gap-2 py-2 text-xs text-warning focus:bg-warning/10 focus:text-warning"
                                    @click="emit('unlink-media', item.id)"
                                >
                                    <Unlink class="h-4 w-4 text-warning" />
                                    {{ $t("post_detail.manage.unlink_from_post") }}
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                    class="cursor-pointer gap-2 py-2 text-xs text-destructive focus:bg-destructive/10 focus:text-destructive"
                                    @click="emit('trash-media', item.id)"
                                >
                                    <Trash2 class="h-4 w-4 text-destructive" />
                                    {{ $t("post_detail.manage.delete_to_trash") }}
                                </DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    </span>
                </div>
            </template>
        </div>

        <div class="flex shrink-0 items-center justify-between gap-3 border-t pt-3 text-xs">
            <span class="font-mono text-xs text-muted-foreground">{{ displayRange }}</span>
            <div class="flex items-center gap-1">
                <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    class="text-muted-foreground hover:text-foreground cursor-pointer"
                    :disabled="!(page && page > 1) || isLoading"
                    :title="$t('post_detail.previous_page')"
                    :aria-label="$t('post_detail.previous_page')"
                    @click="emit('prev-page')"
                >
                    <ChevronLeft />
                </Button>
                <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    class="text-muted-foreground hover:text-foreground cursor-pointer"
                    :disabled="!(page && totalPages && page < totalPages) || isLoading"
                    :title="$t('post_detail.next_page')"
                    :aria-label="$t('post_detail.next_page')"
                    @click="emit('next-page')"
                >
                    <ChevronRight />
                </Button>
            </div>
        </div>
    </div>
</template>
