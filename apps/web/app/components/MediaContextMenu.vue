<script setup lang="ts">
import { computed, ref } from "vue";
import { Download, ExternalLink, Link as LinkIcon, Loader2 } from "@lucide/vue";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu";
import { useMediaDownload } from "@/composables/useMediaDownload";

/**
 * Desktop-only right-click menu on image and Live Photo media.
 * Touch and pen pointers keep `ContextMenuTrigger` disabled so mobile never triggers long-press
 * and never competes with pinch, pan, or iOS Safari's native image callout.
 */
const props = withDefaults(
    defineProps<{
        enabled?: boolean;
        mediaId?: string | null;
        originalId?: string | null;
        originalUrl?: string | null;
    }>(),
    {
        enabled: false,
        mediaId: null,
        originalId: null,
        originalUrl: null,
    },
);

const { isDownloading, downloadOriginal, openOriginal, copyOriginalLink } = useMediaDownload();
const isTouchInput = ref(false);

const onPointerDownCapture = (event: PointerEvent) => {
    isTouchInput.value = event.pointerType !== "mouse";
};

const onKeyDownCapture = (event: KeyboardEvent) => {
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
        isTouchInput.value = false;
    }
};

const triggerDisabled = computed(() => !props.enabled || !props.mediaId || !props.originalId || isTouchInput.value);

const handleDownload = () => {
    if (!props.mediaId || !props.originalId) return;
    void downloadOriginal(props.mediaId, props.originalId);
};

const handleOpenOriginal = () => {
    openOriginal(props.originalUrl);
};

const handleCopyLink = () => {
    void copyOriginalLink(props.originalUrl);
};
</script>

<template>
    <ContextMenu>
        <ContextMenuTrigger
            as-child
            :disabled="triggerDisabled"
            @pointerdown.capture="onPointerDownCapture"
            @keydown.capture="onKeyDownCapture"
        >
            <slot />
        </ContextMenuTrigger>
        <ContextMenuContent class="w-56">
            <ContextMenuItem class="cursor-pointer" :disabled="isDownloading" @select="handleDownload">
                <Loader2 v-if="isDownloading" class="animate-spin" aria-hidden="true" />
                <Download v-else aria-hidden="true" />
                <span>{{ $t("post_detail.download_original") }}</span>
            </ContextMenuItem>
            <ContextMenuItem class="cursor-pointer" :disabled="!originalUrl" @select="handleOpenOriginal">
                <ExternalLink aria-hidden="true" />
                <span>{{ $t("post_detail.viewer.open_original") }}</span>
            </ContextMenuItem>
            <ContextMenuItem class="cursor-pointer" :disabled="!originalUrl" @select="handleCopyLink">
                <LinkIcon aria-hidden="true" />
                <span>{{ $t("common.copy_link") }}</span>
            </ContextMenuItem>
        </ContextMenuContent>
    </ContextMenu>
</template>
