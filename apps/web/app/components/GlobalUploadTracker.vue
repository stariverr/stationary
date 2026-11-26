<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from "vue";
import { useImportStore } from "@/stores/import";
import { useUploadDraftFile } from "@/queries/drafts";
import { useActiveLibrary } from "@/queries/libraries";
import { Button } from "@/components/ui/button";
import { Upload, Loader2, CheckCircle2, ChevronUp, ChevronDown, X, ArrowRight } from "@lucide/vue";

const importStore = useImportStore();
const uploadDraftFile = useUploadDraftFile();
const router = useRouter();
const { t } = useI18n();

const isDragActive = ref(false);
const isExpanded = ref(false);
const showCompletedNotice = ref(false);
const completedCount = ref(0);
let dismissTimer: ReturnType<typeof setTimeout> | null = null;

const { activeLibraryId: libraryId } = useActiveLibrary();

const activeUploads = computed(() => importStore.uploadQueue.filter((q) => q.status === "uploading" || q.status === "pending"));

const overallProgress = computed(() => {
    if (activeUploads.value.length === 0) return 100;
    const sum = activeUploads.value.reduce((acc, curr) => acc + curr.progress, 0);
    return Math.round(sum / activeUploads.value.length);
});

// Drag & Drop handlers
let dragCounter = 0;

function isCreateMediaDialogOpen(): boolean {
    return document.querySelector("[data-create-media-dialog]") !== null;
}

function ignoreCreateMediaDrag(e: DragEvent): boolean {
    if (!isCreateMediaDialogOpen()) return false;
    e.preventDefault();
    dragCounter = 0;
    isDragActive.value = false;
    return true;
}

function handleDragEnter(e: DragEvent) {
    if (ignoreCreateMediaDrag(e)) return;
    e.preventDefault();
    dragCounter++;
    if (dragCounter === 1) {
        isDragActive.value = true;
    }
}

function handleDragLeave(e: DragEvent) {
    if (ignoreCreateMediaDrag(e)) return;
    e.preventDefault();
    dragCounter--;
    if (dragCounter === 0) {
        isDragActive.value = false;
    }
}

function handleDragOver(e: DragEvent) {
    if (ignoreCreateMediaDrag(e)) return;
    e.preventDefault();
}

const MAX_CONCURRENT_UPLOADS = 3;

async function uploadFilesWithLimit(files: FileList) {
    const libId = libraryId.value;
    if (!libId) return;

    const fileArray = Array.from(files);
    const iterator = fileArray.values();
    const currentTotal = fileArray.length;

    const worker = async () => {
        for (const file of iterator) {
            try {
                await uploadDraftFile(libId, file);
            } catch (err) {
                console.error(`Failed to upload ${file.name}:`, err);
            }
        }
    };

    const workers = Array.from({ length: Math.min(MAX_CONCURRENT_UPLOADS, fileArray.length) }, worker);
    await Promise.all(workers);

    // Upload batch completed: show notification with link to /drafts
    completedCount.value = currentTotal;
    showCompletedNotice.value = true;
    if (dismissTimer) clearTimeout(dismissTimer);
    dismissTimer = setTimeout(() => {
        showCompletedNotice.value = false;
    }, 8000);
}

async function handleDrop(e: DragEvent) {
    if (ignoreCreateMediaDrag(e)) return;
    e.preventDefault();
    dragCounter = 0;
    isDragActive.value = false;

    const files = e.dataTransfer?.files;
    if (files && files.length > 0 && libraryId.value) {
        await uploadFilesWithLimit(files);
    }
}

function navigateToDrafts() {
    showCompletedNotice.value = false;
    router.push("/drafts");
}

function dismissNotice() {
    showCompletedNotice.value = false;
    if (dismissTimer) clearTimeout(dismissTimer);
}

onMounted(() => {
    window.addEventListener("dragenter", handleDragEnter);
    window.addEventListener("dragleave", handleDragLeave);
    window.addEventListener("dragover", handleDragOver);
    window.addEventListener("drop", handleDrop);
});

onUnmounted(() => {
    window.removeEventListener("dragenter", handleDragEnter);
    window.removeEventListener("dragleave", handleDragLeave);
    window.removeEventListener("dragover", handleDragOver);
    window.removeEventListener("drop", handleDrop);
    if (dismissTimer) clearTimeout(dismissTimer);
});
</script>

<template>
    <!-- Full-screen Drag & Drop Overlay -->
    <Transition name="fade">
        <div
            v-if="isDragActive"
            class="fixed inset-0 z-50 flex flex-col items-center justify-center bg-zinc-950/70 backdrop-blur-md pointer-events-none transition-all duration-300 ease-in-out"
        >
            <div
                class="m-8 p-12 border-2 border-dashed border-white/50 rounded-3xl flex flex-col items-center gap-4 max-w-lg text-center bg-white/5 backdrop-blur-lg shadow-2xl"
            >
                <div class="w-20 h-20 rounded-2xl bg-white/10 flex items-center justify-center">
                    <Upload class="w-10 h-10 text-white animate-bounce" />
                </div>
                <h2 class="text-2xl font-semibold text-white tracking-tight">{{ $t("draft_box.drop_title") }}</h2>
                <p class="text-white/70 text-sm leading-relaxed">
                    {{ $t("draft_box.drop_desc") }}
                </p>
            </div>
        </div>
    </Transition>

    <!-- Sleek Bottom-Right Upload Tracker Widget -->
    <Transition name="slide-up">
        <div
            v-if="activeUploads.length > 0 || showCompletedNotice"
            class="fixed bottom-5 right-5 z-40 w-[calc(100vw-2.5rem)] sm:w-96 bg-popover/95 backdrop-blur-md border rounded-2xl shadow-xl shadow-zinc-950/5 overflow-hidden text-xs select-none transition-all duration-200"
        >
            <!-- 1. Active Uploading State -->
            <div v-if="activeUploads.length > 0" class="p-3.5 flex flex-col gap-2.5">
                <div class="flex items-center justify-between">
                    <div class="flex items-center gap-2 font-medium text-foreground">
                        <Loader2 class="w-4 h-4 animate-spin text-foreground" />
                        <span>{{ $t("draft_box.uploading") }}</span>
                        <span class="text-xs bg-muted px-1.5 py-0.5 rounded-full font-semibold text-muted-foreground">
                            {{ activeUploads.length }}
                        </span>
                    </div>

                    <div class="flex items-center gap-1">
                        <span class="font-semibold text-foreground tabular-nums"> {{ overallProgress }}% </span>
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            class="-mr-1 text-muted-foreground hover:text-foreground cursor-pointer"
                            :title="isExpanded ? $t('common.collapse') : $t('common.expand')"
                            :aria-label="isExpanded ? $t('common.collapse') : $t('common.expand')"
                            @click="isExpanded = !isExpanded"
                        >
                            <ChevronUp v-if="!isExpanded" class="size-3.5" />
                            <ChevronDown v-else class="size-3.5" />
                        </Button>
                    </div>
                </div>

                <!-- Global Progress Bar -->
                <div class="w-full bg-muted rounded-full h-1.5 overflow-hidden">
                    <div class="bg-primary h-full transition-all duration-300 rounded-full" :style="{ width: `${overallProgress}%` }" />
                </div>

                <!-- Detailed File Task List (Collapsible) -->
                <div v-if="isExpanded" class="mt-1 max-h-40 overflow-y-auto space-y-2 border-t pt-2">
                    <div v-for="task in activeUploads" :key="task.id" class="flex items-center justify-between gap-3 text-muted-foreground">
                        <span class="truncate flex-1 font-mono text-xs">{{ task.name }}</span>
                        <div class="w-16 bg-muted rounded-full h-1 overflow-hidden shrink-0">
                            <div class="bg-primary h-full transition-all duration-200" :style="{ width: `${task.progress}%` }" />
                        </div>
                        <span class="w-8 text-right text-xs tabular-nums shrink-0">{{ task.progress }}%</span>
                    </div>
                </div>
            </div>

            <!-- 2. Completed State Notice -->
            <div v-else-if="showCompletedNotice" class="p-3.5 flex items-center justify-between gap-3 bg-zinc-900 text-white">
                <div class="flex items-center gap-2.5 min-w-0">
                    <CheckCircle2 class="w-4 h-4 text-emerald-400 shrink-0" />
                    <span class="truncate font-medium text-xs">
                        {{ $t("draft_box.toasts.import_success", { count: completedCount }) }}
                    </span>
                </div>

                <div class="flex items-center gap-1.5 shrink-0">
                    <Button
                        size="sm"
                        variant="secondary"
                        class="h-7 px-2.5 text-xs font-medium gap-1 bg-background text-foreground hover:bg-accent cursor-pointer shadow-xs active:scale-95"
                        @click="navigateToDrafts"
                    >
                        <span>{{ $t("draft_box.view_in_drafts") }}</span>
                        <ArrowRight class="w-3 h-3" />
                    </Button>
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        class="text-zinc-400 hover:bg-white/10 hover:text-white cursor-pointer"
                        :aria-label="$t('common.close')"
                        @click="dismissNotice"
                    >
                        <X class="size-3.5" />
                    </Button>
                </div>
            </div>
        </div>
    </Transition>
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

.slide-up-enter-active,
.slide-up-leave-active {
    transition: all 0.25s cubic-bezier(0.16, 1, 0.3, 1);
}

.slide-up-enter-from,
.slide-up-leave-to {
    opacity: 0;
    transform: translateY(12px) scale(0.97);
}
</style>
