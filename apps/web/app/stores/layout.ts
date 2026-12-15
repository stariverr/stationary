import { defineStore, skipHydrate } from "pinia";
import { ref } from "vue";
import { useStorage } from "@vueuse/core";
import type { ImageDisplayMode } from "@/utils/image-display";

const VIEW_COOKIE_OPTIONS = {
    maxAge: 60 * 60 * 24 * 365,
    sameSite: "lax" as const,
};

export type PostItemAspectRatio = "4:3" | "3:4" | "16:9" | "1:1" | "3:2" | "9:16" | "auto";
export type PostLayoutMode = "grid" | "list";

export const useLayoutStore = defineStore("layout", () => {
    const isSidebarOpen = ref(false);
    const isSidebarCollapsed = ref(false);
    const isCreatePostOpen = ref(false);
    const isCreateMediaOpen = ref(false);

    // View settings that shape the server-rendered post grid live in cookies, so SSR renders
    // the same columns, card ratio and layout as the first client render.
    const postItemAspectRatio = useCookie<PostItemAspectRatio>("stationary-post-item-aspect-ratio", {
        ...VIEW_COOKIE_OPTIONS,
        default: () => "3:4",
    });
    const postItemColumns = useCookie<number>("stationary-post-item-columns", { ...VIEW_COOKIE_OPTIONS, default: () => 0 });
    const postItemTargetWidth = useStorage<number>("stationary-post-item-target-width", 200);
    const postLayoutMode = useCookie<PostLayoutMode>("stationary-post-layout-mode", { ...VIEW_COOKIE_OPTIONS, default: () => "grid" });
    // Stored per device (cookie, not synced to account) so SSR and client agree on initial image loading.
    const imageDisplayMode = useCookie<ImageDisplayMode>("stationary-image-display-mode", {
        ...VIEW_COOKIE_OPTIONS,
        default: () => "preview",
    });

    const toggleSidebar = () => {
        if (typeof window !== "undefined" && window.innerWidth < 768) {
            isSidebarOpen.value = !isSidebarOpen.value;
        } else {
            isSidebarCollapsed.value = !isSidebarCollapsed.value;
        }
    };

    const closeSidebar = () => {
        isSidebarOpen.value = false;
    };

    return {
        isSidebarOpen,
        isSidebarCollapsed,
        isCreatePostOpen,
        isCreateMediaOpen,
        postItemAspectRatio,
        postItemColumns,
        postItemTargetWidth: skipHydrate(postItemTargetWidth),
        postLayoutMode,
        imageDisplayMode,
        toggleSidebar,
        closeSidebar,
    };
});
