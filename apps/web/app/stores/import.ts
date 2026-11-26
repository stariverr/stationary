import { defineStore } from "pinia";
import { ref } from "vue";

export interface UploadQueueItem {
    id: string;
    name: string;
    size: number;
    progress: number;
    status: "pending" | "uploading" | "success" | "error";
    error?: string;
}

/** The upload tray: files being uploaded to the draft box and whether the tray shows. */
export const useImportStore = defineStore("import", () => {
    const uploadQueue = ref<UploadQueueItem[]>([]);
    const isTrayOpen = ref(false);
    const isMinimized = ref(false);

    return { uploadQueue, isTrayOpen, isMinimized };
});
