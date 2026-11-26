<script setup lang="ts">
import { watch, onMounted, onBeforeUnmount } from "vue";
import { useLibrariesQuery } from "@/queries/libraries";
import { useUserProfileQuery } from "@/queries/user";
import { useWindowSize } from "@vueuse/core";
import { FocusScope } from "reka-ui";
import { X } from "@lucide/vue";

const { isSidebarOpen, isSidebarCollapsed, toggleSidebar, closeSidebar } = useAppLayout();
const route = useRoute();
const { t } = useI18n();

function handleKeydown(event: KeyboardEvent) {
    if (event.key === "Escape" && isSidebarOpen.value) {
        closeSidebar();
        return;
    }

    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "b") {
        const target = event.target as HTMLElement | null;
        const isInteractive =
            target &&
            (target.tagName === "INPUT" ||
                target.tagName === "TEXTAREA" ||
                target.isContentEditable ||
                target.getAttribute("role") === "textbox");

        if (!isInteractive) {
            event.preventDefault();
            toggleSidebar();
        }
    }
}

// Pages read the active library, so the libraries are loaded before the page renders on the server.
const librariesQuery = useLibrariesQuery();
const userProfileQuery = useUserProfileQuery();
useServerPrefetch(librariesQuery, userProfileQuery);
// Every workspace page works in the active library, so without the list there is nothing to show.
const { isLoadingError: isLibrariesLoadError, refetch: refetchLibraries } = librariesQuery;

const routeTitleKey = computed(() => {
    if (route.path === "/") return "common.media_assets";
    if (route.path.startsWith("/posts")) return "common.post_collections";
    if (route.path.startsWith("/drafts")) return "draft_box.title";
    if (route.path.startsWith("/tags")) return "tags.title";
    if (route.path.startsWith("/trash")) return "trash.title";
    if (route.path.startsWith("/jobs")) return "jobs.nav_title";
    return "common.error_page.generic_title";
});

useHead(() => (isLibrariesLoadError.value ? { title: t(routeTitleKey.value) } : {}));

onMounted(() => {
    window.addEventListener("keydown", handleKeydown);
});

onBeforeUnmount(() => {
    window.removeEventListener("keydown", handleKeydown);
});

// Watch the route path to automatically close the mobile sidebar menu on page change
watch(
    () => route.fullPath,
    () => {
        closeSidebar();
    },
);

// Close the mobile sidebar when resizing up to desktop, so focus is never trapped by a hidden overlay
const { width: windowWidth } = useWindowSize();
watch(windowWidth, (width) => {
    if (width >= 768) {
        closeSidebar();
    }
});
</script>

<template>
    <div class="w-full min-h-screen md:h-screen bg-background flex md:overflow-hidden font-sans text-foreground">
        <!-- Skip to main content (first focusable element) -->
        <a
            href="#main-content"
            class="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[100] focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-foreground focus:shadow-lg"
        >
            {{ $t("common.skip_to_content") }}
        </a>

        <!-- Left Sidebar (Desktop) -->
        <LeftSidebar
            :inert="isSidebarOpen || isSidebarCollapsed || undefined"
            class="hidden md:flex shrink-0 transition-[width,opacity] duration-300 ease-in-out"
            :class="isSidebarCollapsed ? 'w-0 !px-0 !border-r-0 opacity-0 overflow-hidden pointer-events-none' : 'w-64'"
        />

        <!-- Left Sidebar (Mobile Overlay) -->
        <FocusScope v-if="isSidebarOpen" as-child :trapped="true" :loop="true">
            <div class="fixed inset-0 z-40 flex md:hidden" role="dialog" aria-modal="true" :aria-label="$t('common.navigation')">
                <div class="fixed inset-0 bg-black/50" @click="closeSidebar"></div>
                <LeftSidebar class="relative z-50 w-64 h-full shadow-xl" />
                <button
                    type="button"
                    :aria-label="$t('common.close_navigation')"
                    class="absolute left-[calc(16rem+0.75rem)] top-3 z-50 flex h-9 w-9 items-center justify-center rounded-full bg-background/90 text-foreground shadow-lg hover:bg-background active:scale-95 transition"
                    @click="closeSidebar"
                >
                    <X class="h-4 w-4" />
                </button>
            </div>
        </FocusScope>

        <!-- Main Content Area -->
        <div :inert="isSidebarOpen || undefined" class="flex-1 flex flex-col min-w-0 min-h-0 bg-background relative">
            <!-- AI Provider Outage Notice -->
            <GlobalProviderNotice />

            <main id="main-content" class="flex-1 flex w-full min-h-0 relative">
                <!-- Main View Container -->
                <div class="flex-1 min-w-0 min-h-0 flex flex-col relative">
                    <LoadError
                        v-if="isLibrariesLoadError"
                        class="flex-1"
                        :message="$t('common.load_error.libraries')"
                        @retry="refetchLibraries()"
                    />
                    <slot v-else />
                </div>
            </main>

            <!-- Full-Screen Post Detail Overlay -->
            <PostDetail />

            <!-- Global Upload & Progress Tracker -->
            <GlobalUploadTracker />
        </div>
    </div>
</template>
