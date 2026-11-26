import { computed } from "vue";
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { useApiClient } from "@/composables/useApi";
import { useImportStore, type UploadQueueItem } from "@/stores/import";
import type { ApiResponse } from "@/types/api";
import type { MediaDraftPayload } from "@/utils/draft-media-rules";
import { useActiveLibrary } from "./libraries";
import { draftKeys, mediaKeys } from "./keys";

export interface DraftFileItem {
    id: string;
    file_id: string;
    name: string;
    size: number;
    mime_type: string;
    url: string;
    create_time: string;
}

/** Files uploaded to the active library's draft box and not made into media yet. */
export function useDraftFilesQuery() {
    const api = useApiClient();
    const { activeLibraryId } = useActiveLibrary();
    const query = useQuery({
        queryKey: computed(() => draftKeys.files(activeLibraryId.value)),
        enabled: computed(() => !!activeLibraryId.value),
        queryFn: async () => {
            const res = await api<ApiResponse<DraftFileItem[]>>("/import/draft/files", { query: { library_id: activeLibraryId.value } });
            if (!res?.data) throw new Error(res?.message || "Failed to load draft files");
            return res.data;
        },
    });
    return { ...query, draftFiles: computed(() => query.data.value ?? []) };
}

export function useDeleteDraftFile() {
    const api = useApiClient();
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (draftFileId: string) => {
            const res = await api<ApiResponse<unknown>>(`/import/draft/files/${draftFileId}/delete`, { method: "POST" });
            if (!res?.success) throw new Error(res?.message || "Failed to delete draft file");
        },
        onSuccess: () => queryClient.invalidateQueries({ queryKey: draftKeys.all }),
    });
}

/** Makes media from draft files; the files leave the draft box. */
export function useCommitMedia() {
    const api = useApiClient();
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({ libraryId, mediaDrafts }: { libraryId: string; mediaDrafts: MediaDraftPayload[] }) => {
            const res = await api<ApiResponse<{ media_ids: string[] }>>("/import/draft/commit-media", {
                method: "POST",
                body: { library_id: libraryId, media_drafts: mediaDrafts },
            });
            if (!res?.data) throw new Error(res?.message || "Failed to commit media");
            return res.data;
        },
        onSuccess: () => Promise.all([draftKeys.all, mediaKeys.all].map((queryKey) => queryClient.invalidateQueries({ queryKey }))),
    });
}

/** Reads width, height and duration in the browser, for the server to store with the file. */
async function readMediaMetadata(file: File) {
    let width: number | null = null;
    let height: number | null = null;
    let duration: number | null = null;

    if (file.type.startsWith("image/")) {
        try {
            const img = new Image();
            img.src = URL.createObjectURL(file);
            await new Promise((resolve, reject) => {
                img.onload = resolve;
                img.onerror = reject;
            });
            width = img.width;
            height = img.height;
            URL.revokeObjectURL(img.src);
        } catch (err) {
            console.warn("Failed to read image dimensions:", err);
        }
    } else if (file.type.startsWith("video/") || file.type.startsWith("audio/")) {
        try {
            const media = document.createElement(file.type.startsWith("video/") ? "video" : "audio");
            media.src = URL.createObjectURL(file);
            await new Promise((resolve, reject) => {
                media.onloadedmetadata = () => {
                    if (media instanceof HTMLVideoElement) {
                        width = media.videoWidth;
                        height = media.videoHeight;
                    }
                    duration = media.duration;
                    resolve(null);
                };
                media.onerror = reject;
            });
            URL.revokeObjectURL(media.src);
        } catch (err) {
            console.warn("Failed to read video/audio metadata:", err);
        }
    }

    return { width, height, duration };
}

/**
 * Uploads a file into a library's draft box: presigns, PUTs it to storage with progress shown in the
 * upload tray, then confirms it. The confirmed file is added to the draft files query.
 */
export function useUploadDraftFile() {
    const api = useApiClient();
    const queryClient = useQueryClient();
    const importStore = useImportStore();

    return async (libraryId: string, file: File): Promise<DraftFileItem> => {
        importStore.uploadQueue.push({ id: crypto.randomUUID(), name: file.name, size: file.size, progress: 0, status: "pending" });
        // The reactive entry, so progress updates show in the tray.
        const queueItem = importStore.uploadQueue[importStore.uploadQueue.length - 1] as UploadQueueItem;
        importStore.isTrayOpen = true;

        try {
            queueItem.status = "uploading";
            const presignRes = await api<
                ApiResponse<{ url: string; path: string; bucket: string; mime_type: string; upload_token: string; draft_file_id: string }>
            >("/import/draft/presign", {
                method: "POST",
                body: { library_id: libraryId, fileName: file.name },
            });
            if (!presignRes?.data) throw new Error("Failed to get presigned URL");
            const { url, path, bucket, mime_type, upload_token, draft_file_id } = presignRes.data;

            const metadata = await readMediaMetadata(file);

            // XMLHttpRequest, for upload progress.
            await new Promise((resolve, reject) => {
                const xhr = new XMLHttpRequest();
                xhr.open("PUT", url);
                xhr.setRequestHeader("Content-Type", mime_type);
                xhr.upload.onprogress = (event) => {
                    if (event.lengthComputable) {
                        queueItem.progress = Math.round((event.loaded / event.total) * 100);
                    }
                };
                xhr.onload = () => {
                    if (xhr.status >= 200 && xhr.status < 300) resolve(null);
                    else reject(new Error(`S3 upload failed with status ${xhr.status}`));
                };
                xhr.onerror = () => reject(new Error("Network error during S3 upload"));
                xhr.send(file);
            });

            const confirmRes = await api<ApiResponse<DraftFileItem>>("/import/draft/confirm", {
                method: "POST",
                body: {
                    library_id: libraryId,
                    draft_file_id,
                    fileName: file.name,
                    path,
                    bucket,
                    mime_type,
                    size: file.size,
                    ...metadata,
                    upload_token,
                },
            });
            if (!confirmRes?.data) throw new Error("Failed to confirm upload");

            queueItem.status = "success";
            queueItem.progress = 100;

            const draftFile = confirmRes.data;
            queryClient.setQueryData<DraftFileItem[]>(draftKeys.files(libraryId), (files) =>
                files ? [draftFile, ...files.filter((item) => item.id !== draftFile.id)] : files,
            );
            return draftFile;
        } catch (e: unknown) {
            console.error("Upload error for file", file.name, e);
            queueItem.status = "error";
            queueItem.error = e instanceof Error ? e.message : String(e);
            throw e;
        }
    };
}
