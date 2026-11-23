<script setup lang="ts">
import { ref, watch } from "vue";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import MediaEditor from "@/components/MediaEditor.vue";
import type { MediaPreviews } from "@/types/post";

const props = defineProps<{
    open: boolean;
    mediaList: any[];
    initialMediaId?: string | null;
}>();

const emit = defineEmits<{
    (e: "update:open", value: boolean): void;
    (e: "change-media", mediaId: string): void;
    /** A media was edited; what it plays or shows may have changed. */
    (e: "changed"): void;
}>();

const editingMediaId = ref<string | undefined>(undefined);

watch(
    () => props.open,
    (isOpen) => {
        if (isOpen) {
            editingMediaId.value = props.initialMediaId || props.mediaList[0]?.id;
        }
    },
);

watch(
    () => props.initialMediaId,
    (newId) => {
        if (props.open && newId) {
            editingMediaId.value = newId;
        }
    },
);

const { t } = useI18n();
const formatMediaType = (type?: string | null) => getMediaTypeLabel(type, t);
const getMediaThumb = (med: { previews?: MediaPreviews }) => previewThumbnailUrl(med.previews);
const handleTrashed = () => {
    emit("changed");
    emit("update:open", false);
};
</script>

<template>
    <Dialog :open="open" @update:open="emit('update:open', $event)">
        <DialogContent class="sm:max-w-2xl max-h-[85vh] flex flex-col gap-0 p-0 overflow-hidden bg-white rounded-xl">
            <DialogHeader class="px-6 py-4 pr-12 border-b border-zinc-100 shrink-0">
                <DialogTitle class="text-base font-semibold tracking-tight text-zinc-900">
                    {{ $t("post_detail.manage.edit_media") }}
                </DialogTitle>
                <DialogDescription class="text-xs text-zinc-500 mt-0.5">
                    {{ $t("post_detail.manage.edit_media_desc") }}
                </DialogDescription>
            </DialogHeader>

            <!-- Media Switcher (only shown if post has multiple media items) -->
            <div
                v-if="mediaList && mediaList.length > 1"
                class="flex flex-col gap-2 border-b border-zinc-100 bg-zinc-50/40 px-6 py-3 shrink-0"
            >
                <div class="flex items-center justify-between text-xs text-zinc-500">
                    <span class="font-medium">{{ $t("post_detail.manage.select_media_asset") }}</span>
                    <span class="font-mono text-[11px] text-zinc-500 tabular-nums">
                        {{ mediaList.findIndex((m) => m.id === editingMediaId) + 1 }} / {{ mediaList.length }}
                    </span>
                </div>
                <div class="flex items-center gap-2 overflow-x-auto py-0.5 scrollbar-thin">
                    <button
                        v-for="(med, idx) in mediaList"
                        :key="med.id"
                        type="button"
                        @click="editingMediaId = med.id"
                        class="group relative shrink-0 size-13 rounded-lg overflow-hidden bg-zinc-100 transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-950"
                        :class="
                            editingMediaId === med.id
                                ? 'ring-2 ring-zinc-900 ring-offset-1'
                                : 'ring-1 ring-inset ring-black/10 opacity-75 hover:opacity-100'
                        "
                    >
                        <img v-if="getMediaThumb(med)" :src="getMediaThumb(med)!" class="w-full h-full object-cover" />
                        <div
                            v-else
                            class="w-full h-full flex items-center justify-center bg-zinc-100 text-[11px] text-zinc-500 font-medium font-mono"
                        >
                            #{{ idx + 1 }}
                        </div>
                        <span
                            class="absolute bottom-0.5 right-0.5 rounded px-1 py-px text-[9px] font-medium bg-black/65 text-white leading-tight"
                        >
                            {{ formatMediaType(med.type) }}
                        </span>
                    </button>
                </div>
            </div>

            <div class="flex-1 overflow-y-auto min-h-0 px-6 py-5">
                <MediaEditor v-if="editingMediaId" :media-id="editingMediaId" @changed="emit('changed')" @trashed="handleTrashed" />
            </div>
        </DialogContent>
    </Dialog>
</template>
