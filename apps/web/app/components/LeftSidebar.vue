<script setup lang="ts">
import { FileText, Tag, Trash2, Box, Settings, Sidebar, FolderPlus, Plus, Upload, Activity, X } from "@lucide/vue";
import { useDraftFilesQuery } from "@/queries/drafts";
import { useLayoutStore } from "@/stores/layout";
import { Button } from "@/components/ui/button";

const route = useRoute();
const router = useRouter();

const { toggleSidebar, closeSidebar } = useAppLayout();
const layoutStore = useLayoutStore();
const draftFilesQuery = useDraftFilesQuery();
const { draftFiles } = draftFilesQuery;
useServerPrefetch(draftFilesQuery);

const menuItems = computed(() => [
    { icon: Box, label: "common.media_assets", path: "/", active: route.path === "/" },
    { icon: FileText, label: "common.post_collections", path: "/posts", active: route.path.startsWith("/posts") },
    {
        icon: FolderPlus,
        label: "draft_box.title",
        path: "/drafts",
        active: route.path.startsWith("/drafts"),
        badge: draftFiles.value.length,
    },
    { icon: Tag, label: "common.tags", path: "/tags", active: route.path.startsWith("/tags") },
    { icon: Trash2, label: "common.trash", path: "/trash", active: route.path.startsWith("/trash") },
    { icon: Activity, label: "jobs.nav_title", path: "/jobs", active: route.path.startsWith("/jobs") },
]);

function triggerCreatePost() {
    closeSidebar();
    layoutStore.isCreatePostOpen = true;
    if (route.path !== "/posts") {
        router.push("/posts");
    }
}

function triggerCreateMedia() {
    closeSidebar();
    layoutStore.isCreateMediaOpen = true;
    if (route.path !== "/") {
        router.push("/");
    }
}
</script>

<template>
    <aside class="h-full bg-sidebar border-r flex flex-col text-sm select-none" :aria-label="$t('common.navigation')">
        <!-- Sidebar Header: Library Switcher & Collapse / Mobile Close Toggle -->
        <div class="h-14 border-b px-3.5 flex items-center justify-between gap-2 shrink-0 bg-muted/25">
            <div class="flex-1 min-w-0">
                <LibrarySwitcher />
            </div>
            <Button
                variant="ghost"
                size="icon-lg"
                class="-mr-1.5 shrink-0 rounded-lg text-muted-foreground hover:text-foreground active:scale-[0.96] md:hidden"
                :title="$t('common.close_navigation')"
                :aria-label="$t('common.close_navigation')"
                @click="closeSidebar"
            >
                <X class="size-4.5" aria-hidden="true" />
            </Button>
            <Button
                variant="ghost"
                size="icon-sm"
                class="hidden shrink-0 rounded-lg text-muted-foreground hover:text-foreground active:scale-[0.96] md:inline-flex"
                :title="`${$t('common.collapse', 'Collapse')} (⌘B)`"
                :aria-label="$t('common.collapse', 'Collapse')"
                @click="toggleSidebar"
            >
                <Sidebar class="size-4" aria-hidden="true" />
            </Button>
        </div>

        <!-- Creation Action Section (Spacious Full-Width) -->
        <div class="px-3.5 pt-4 pb-2 flex flex-col gap-2 shrink-0">
            <Button
                @click="triggerCreatePost"
                variant="default"
                class="w-full justify-center gap-2 shadow-xs active:scale-[0.96] cursor-pointer font-medium text-sm h-10 md:h-9 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring transition-colors"
            >
                <Plus class="w-4 h-4 shrink-0" />
                <span>{{ $t("post.create_btn") }}</span>
            </Button>
            <Button
                @click="triggerCreateMedia"
                variant="outline"
                class="w-full justify-center gap-2 shadow-xs active:scale-[0.96] cursor-pointer border-border bg-background hover:bg-accent hover:border-foreground/20 text-foreground hover:text-foreground font-medium text-sm h-10 md:h-9 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring transition-colors"
            >
                <Upload class="w-4 h-4 shrink-0 text-muted-foreground" />
                <span>{{ $t("media.create_btn") }}</span>
            </Button>
        </div>

        <!-- Menu Items -->
        <nav class="flex flex-col gap-1 px-3.5 py-3 flex-1 overflow-y-auto overscroll-contain">
            <NuxtLink
                v-for="item in menuItems"
                :key="item.label"
                :to="item.path"
                @click="closeSidebar"
                class="group h-10 md:h-9 flex items-center justify-between px-3 rounded-lg text-sm font-medium border transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring select-none cursor-pointer"
                :class="
                    item.active
                        ? 'bg-card text-foreground font-semibold shadow-xs border-border'
                        : 'border-transparent text-muted-foreground hover:bg-accent hover:text-foreground'
                "
            >
                <div class="flex items-center gap-3 min-w-0">
                    <component
                        :is="item.icon"
                        class="w-4.5 h-4.5 shrink-0 transition-colors"
                        :class="item.active ? 'text-foreground' : 'text-muted-foreground group-hover:text-foreground'"
                    />
                    <span class="truncate leading-none">{{ item.label.includes(".") ? $t(item.label) : item.label }}</span>
                </div>
                <span
                    v-if="item.badge && item.badge > 0"
                    class="text-xs px-2 py-0.5 rounded-full font-medium tabular-nums min-w-5 text-center shrink-0 transition-colors leading-none"
                    :class="
                        item.active
                            ? 'bg-primary text-primary-foreground'
                            : 'bg-muted/70 text-muted-foreground group-hover:bg-accent group-hover:text-foreground'
                    "
                >
                    {{ item.badge }}
                </span>
            </NuxtLink>
        </nav>

        <!-- Settings -->
        <div class="mt-auto p-3.5 pb-[calc(0.875rem+env(safe-area-inset-bottom))] md:pb-3.5 border-t flex flex-col gap-1 shrink-0">
            <NuxtLink
                to="/settings"
                @click="closeSidebar"
                class="group h-10 md:h-9 flex items-center gap-3 w-full text-sm font-medium px-3 rounded-lg border border-transparent text-muted-foreground hover:bg-accent hover:text-foreground transition-colors duration-150 cursor-pointer active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
                <component
                    :is="Settings"
                    class="w-4.5 h-4.5 text-muted-foreground group-hover:text-foreground transition-colors shrink-0"
                />
                <span class="truncate leading-none">{{ $t("common.settings") }}</span>
            </NuxtLink>
        </div>
    </aside>
</template>
