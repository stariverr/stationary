<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount } from "vue";
import { useLibrariesQuery } from "@/queries/libraries";
import { useUserProfileQuery } from "@/queries/user";
import { useWindowSize, usePreferredReducedMotion } from "@vueuse/core";
import { FocusScope } from "reka-ui";

const { isSidebarOpen, isSidebarCollapsed, toggleSidebar, closeSidebar } = useAppLayout();
const route = useRoute();
const { t } = useI18n();

const DRAWER_SWIPE_LOCK_PX = 10;
const DRAWER_SWIPE_CLOSE_RATIO = 0.3;
const DRAWER_SWIPE_CLOSE_VELOCITY = 0.35; // px/ms
const DRAWER_VELOCITY_WINDOW_MS = 100;
const DRAWER_SNAP_MS = 200;

const drawerOverlayRef = ref<HTMLElement | null>(null);
const drawerPanelRef = ref<HTMLElement | null>(null);
const reducedMotion = usePreferredReducedMotion();

const dragOffsetX = ref(0);
const drawerWidth = ref(256);
const isDraggingDrawer = ref(false);
const isSnappingDrawer = ref(false);
const skipLeaveTransition = ref(false);

let activePointerId: number | null = null;
let dragStartX = 0;
let dragStartY = 0;
let dragAxis: "x" | "y" | null = null;
let dragSamples: { x: number; t: number }[] = [];
let snapTimer: ReturnType<typeof setTimeout> | null = null;
let clickSuppressCleanup: (() => void) | null = null;
const activePointers = new Set<number>();

const drawerTransitionDuration = computed(() => {
    if (skipLeaveTransition.value || reducedMotion.value === "reduce") return 0;
    return { enter: 250, leave: 200 };
});

const drawerPanelStyle = computed(() => {
    if (isDraggingDrawer.value) {
        return {
            transform: `translate3d(${dragOffsetX.value}px, 0, 0)`,
            transition: "none",
        };
    }
    if (isSnappingDrawer.value || skipLeaveTransition.value) {
        const duration = reducedMotion.value === "reduce" ? 0 : DRAWER_SNAP_MS;
        return {
            transform: `translate3d(${dragOffsetX.value}px, 0, 0)`,
            transition: duration ? `transform ${duration}ms cubic-bezier(0.22, 1, 0.36, 1)` : "none",
        };
    }
    return {};
});

const drawerBackdropStyle = computed(() => {
    const width = drawerWidth.value || 256;
    const progress = Math.max(0, Math.min(1, 1 + dragOffsetX.value / width));
    if (isDraggingDrawer.value) {
        return {
            opacity: String(progress),
            transition: "none",
        };
    }
    if (isSnappingDrawer.value || skipLeaveTransition.value) {
        const duration = reducedMotion.value === "reduce" ? 0 : DRAWER_SNAP_MS;
        return {
            opacity: String(progress),
            transition: duration ? `opacity ${duration}ms ease-out` : "none",
        };
    }
    return {};
});

function clearSnapTimer() {
    if (snapTimer) {
        clearTimeout(snapTimer);
        snapTimer = null;
    }
}

function resetDragState() {
    activePointerId = null;
    dragAxis = null;
    dragSamples = [];
    isDraggingDrawer.value = false;
}

function suppressNextClick() {
    clickSuppressCleanup?.();
    const onClick = (event: MouseEvent) => {
        event.preventDefault();
        event.stopPropagation();
        cleanup();
    };
    const timer = setTimeout(() => cleanup(), 80);
    const cleanup = () => {
        clearTimeout(timer);
        window.removeEventListener("click", onClick, { capture: true });
        clickSuppressCleanup = null;
    };
    clickSuppressCleanup = cleanup;
    window.addEventListener("click", onClick, { capture: true, once: true });
}

function handleDrawerPointerDown(event: PointerEvent) {
    if (!isSidebarOpen.value || event.button !== 0 || isSnappingDrawer.value) return;
    activePointers.add(event.pointerId);
    if (activePointers.size > 1) {
        if (dragAxis === "x") {
            finishDrawerSwipe(0, 0, true);
        }
        resetDragState();
        return;
    }
    activePointerId = event.pointerId;
    dragStartX = event.clientX;
    dragStartY = event.clientY;
    dragAxis = null;
    dragSamples = [{ x: event.clientX, t: event.timeStamp }];
}

function handleDrawerPointerMove(event: PointerEvent) {
    if (event.pointerId !== activePointerId) return;
    if (!dragAxis) {
        const dx = event.clientX - dragStartX;
        const dy = event.clientY - dragStartY;
        if (Math.hypot(dx, dy) < DRAWER_SWIPE_LOCK_PX) return;
        // Only claim horizontal leftward swipes; let vertical scrolling and rightward drags pass through.
        if (Math.abs(dy) >= Math.abs(dx) || dx > 0) {
            dragAxis = "y";
            return;
        }
        dragAxis = "x";
        drawerWidth.value = drawerPanelRef.value?.offsetWidth || 256;
        isDraggingDrawer.value = true;
        dragStartX = event.clientX;
        try {
            drawerOverlayRef.value?.setPointerCapture(event.pointerId);
        } catch {}
    }
    if (dragAxis !== "x") return;

    dragSamples.push({ x: event.clientX, t: event.timeStamp });
    while (dragSamples.length > 2 && event.timeStamp - dragSamples[0]!.t > DRAWER_VELOCITY_WINDOW_MS) {
        dragSamples.shift();
    }
    dragOffsetX.value = Math.max(-drawerWidth.value, Math.min(0, event.clientX - dragStartX));
}

function finishDrawerSwipe(dx: number, velocity: number, cancelled: boolean) {
    const width = drawerWidth.value || 256;
    const shouldClose = !cancelled && (Math.abs(dx) > width * DRAWER_SWIPE_CLOSE_RATIO || velocity < -DRAWER_SWIPE_CLOSE_VELOCITY);

    isDraggingDrawer.value = false;
    isSnappingDrawer.value = true;
    clearSnapTimer();

    const snapMs = reducedMotion.value === "reduce" ? 0 : DRAWER_SNAP_MS;

    if (shouldClose) {
        dragOffsetX.value = -width;
        snapTimer = setTimeout(() => {
            snapTimer = null;
            skipLeaveTransition.value = true;
            closeSidebar();
        }, snapMs);
    } else {
        dragOffsetX.value = 0;
        snapTimer = setTimeout(() => {
            snapTimer = null;
            isSnappingDrawer.value = false;
        }, snapMs);
    }
}

function handleDrawerPointerUp(event: PointerEvent) {
    activePointers.delete(event.pointerId);
    if (event.pointerId !== activePointerId) return;
    const claimed = dragAxis === "x";
    const width = drawerWidth.value || 256;
    const dx = Math.max(-width, Math.min(0, event.clientX - dragStartX));
    const first = dragSamples[0];
    const velocity = first && event.timeStamp > first.t ? (event.clientX - first.x) / (event.timeStamp - first.t) : 0;
    resetDragState();
    if (!claimed) return;
    suppressNextClick();
    finishDrawerSwipe(dx, velocity, event.type === "pointercancel");
}

function handleDrawerAfterLeave() {
    clearSnapTimer();
    skipLeaveTransition.value = false;
    isSnappingDrawer.value = false;
    dragOffsetX.value = 0;
}

watch(isSidebarOpen, (open) => {
    if (open) {
        clearSnapTimer();
        skipLeaveTransition.value = false;
        isSnappingDrawer.value = false;
        dragOffsetX.value = 0;
        resetDragState();
    }
});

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
    clearSnapTimer();
    clickSuppressCleanup?.();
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
        <Transition name="mobile-drawer" :duration="drawerTransitionDuration" @after-leave="handleDrawerAfterLeave">
            <FocusScope v-if="isSidebarOpen" as-child :trapped="true" :loop="true">
                <div
                    ref="drawerOverlayRef"
                    class="fixed inset-0 z-40 flex overscroll-contain touch-pan-y md:hidden"
                    :class="{ 'is-swipe-closed': skipLeaveTransition }"
                    role="dialog"
                    aria-modal="true"
                    :aria-label="$t('common.navigation')"
                    @pointerdown="handleDrawerPointerDown"
                    @pointermove="handleDrawerPointerMove"
                    @pointerup="handleDrawerPointerUp"
                    @pointercancel="handleDrawerPointerUp"
                >
                    <div class="drawer-backdrop fixed inset-0 bg-black/50" :style="drawerBackdropStyle" @click="closeSidebar"></div>
                    <div ref="drawerPanelRef" class="drawer-panel relative z-50 h-full shrink-0" :style="drawerPanelStyle">
                        <LeftSidebar class="w-64 max-w-[calc(100vw-3rem)] h-full shadow-xl" />
                    </div>
                </div>
            </FocusScope>
        </Transition>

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

<style scoped>
.mobile-drawer-enter-active .drawer-backdrop {
    transition: opacity 220ms ease-out;
}

.mobile-drawer-leave-active:not(.is-swipe-closed) .drawer-backdrop {
    transition: opacity 180ms ease-in;
}

.mobile-drawer-enter-active .drawer-panel {
    transition: transform 250ms cubic-bezier(0.22, 1, 0.36, 1);
}

.mobile-drawer-leave-active:not(.is-swipe-closed) .drawer-panel {
    transition: transform 200ms cubic-bezier(0.4, 0, 1, 1);
}

.mobile-drawer-enter-from .drawer-backdrop,
.mobile-drawer-leave-to .drawer-backdrop {
    opacity: 0;
}

.mobile-drawer-enter-from .drawer-panel,
.mobile-drawer-leave-to .drawer-panel {
    transform: translate3d(-100%, 0, 0);
}
</style>
