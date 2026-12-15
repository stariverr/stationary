import { ref } from "vue";
import * as v from "valibot";
import { toast } from "vue-sonner";
import { apiErrorMessage, apiResponseSchema, ensureData, useApiClient } from "@/composables/useApi";

const DownloadUrlResponseSchema = apiResponseSchema(v.object({ url: v.string() }));

/** Resolves a relative or absolute media URL against the current origin for opening or copying. */
export function resolveOriginalUrl(url: string | null | undefined, origin?: string): string | null {
    if (!url) return null;
    const base = origin ?? (typeof window !== "undefined" ? window.location.origin : undefined);
    if (!base) return url;
    try {
        return new URL(url, base).href;
    } catch {
        return url;
    }
}

/**
 * Shared download, open-in-new-tab, and copy-link actions for original media files.
 * Calls `GET /media/:id/originals/:originalId/download-url` and surfaces server errors via toast.
 */
export function useMediaDownload() {
    const { t } = useI18n();
    const api = useApiClient();
    const isDownloading = ref(false);

    const downloadOriginal = async (mediaId: string, originalId: string): Promise<boolean> => {
        if (isDownloading.value) return false;
        isDownloading.value = true;
        try {
            const response = await api(`/media/${mediaId}/originals/${originalId}/download-url`, {
                schema: DownloadUrlResponseSchema,
            });
            const { url } = ensureData(response, t("post_detail.toasts.download_failed"));
            // The URL answers with Content-Disposition: attachment, so the browser saves it without leaving the page.
            const link = document.createElement("a");
            link.href = url;
            link.rel = "noopener";
            link.click();
            return true;
        } catch (error: unknown) {
            toast.error(t("post_detail.toasts.download_failed"), {
                description: apiErrorMessage(error, t("common.load_error.hint")),
            });
            return false;
        } finally {
            isDownloading.value = false;
        }
    };

    const openOriginal = (url: string | null | undefined) => {
        const resolved = resolveOriginalUrl(url);
        if (!resolved || typeof window === "undefined") return;
        window.open(resolved, "_blank", "noopener,noreferrer");
    };

    const copyOriginalLink = async (url: string | null | undefined) => {
        const resolved = resolveOriginalUrl(url);
        if (!resolved) return;
        try {
            await navigator.clipboard.writeText(resolved);
            toast.success(t("post_detail.toasts.copy_media_link_success"));
        } catch {
            toast.error(t("post_detail.toasts.copy_media_link_failed"));
        }
    };

    return {
        isDownloading,
        downloadOriginal,
        openOriginal,
        copyOriginalLink,
    };
}
