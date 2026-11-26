<script setup lang="ts">
import { ref, computed, watch } from "vue";
import { useCreateTag, useDeleteTag, useMergeTags, useTagsQuery, useUpdateTag, type TagItem } from "@/queries/tags";
import { useActiveLibrary } from "@/queries/libraries";
import {
    Plus,
    Search,
    Edit2,
    GitMerge,
    Trash2,
    RotateCcw,
    Check,
    Ban,
    Loader2,
    AlertCircle,
    SlidersHorizontal,
    FolderCheck,
    X,
    FileText,
    Layers,
    Sparkles,
    ShieldAlert,
    ChevronRight,
    Info,
} from "@lucide/vue";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "vue-sonner";
import { apiErrorMessage } from "@/composables/useApi";
import PageHeader from "@/components/PageHeader.vue";

const { activeLibrary } = useActiveLibrary();
const tagsQuery = useTagsQuery();
const { tags, activeTags, candidateTags, ignoredTags, isLoading, isLoadingError, refetch: refetchTags } = tagsQuery;
useServerPrefetch(tagsQuery);
const { mutateAsync: createTag, isPending: isCreating } = useCreateTag();
const { mutateAsync: updateTag, isPending: isUpdating } = useUpdateTag();
const { mutateAsync: deleteTag } = useDeleteTag();
const { mutateAsync: mergeTags, isPending: isMerging } = useMergeTags();

const searchQuery = ref("");
const activeTab = ref("active");

// Selected Tag for Inspector (clicked pill)
const selectedTag = ref<TagItem | null>(null);

// Multi-selection states
const checkedTagIds = ref<string[]>([]);
const isBatchLoading = ref(false);
const sortBy = ref<"name" | "post_count" | "media_count">("name");

// Active Inspector Tag & State
const activeInspectorTag = computed(() => {
    if (checkedTagIds.value.length === 1) {
        return tags.value.find((tag) => tag.id === checkedTagIds.value[0]) || null;
    }
    return selectedTag.value;
});

const isBatchInspector = computed(() => checkedTagIds.value.length > 1);
const showSidebar = ref(false);

const openTagInspector = (tag: TagItem) => {
    selectedTag.value = tag;
    checkedTagIds.value = [];
    showSidebar.value = true;
};

// Forms State (synchronized when activeInspectorTag changes)
const editName = ref("");
const editColor = ref<string>();
const editAliasesStr = ref("");
const mergeTargetId = ref<string | null>(null);
const aliasTargetId = ref<string | null>(null);

// Batch Color State
const batchColor = ref<string>();
const hasBatchColorSelected = ref(false);

watch(activeInspectorTag, (newTag) => {
    if (newTag) {
        editName.value = newTag.name;
        editColor.value = newTag.color || undefined;
        editAliasesStr.value = Array.isArray(newTag.aliases) ? newTag.aliases.join(", ") : "";
        mergeTargetId.value = null;
        aliasTargetId.value = null;
    } else {
        editName.value = "";
        editColor.value = undefined;
        editAliasesStr.value = "";
        mergeTargetId.value = null;
        aliasTargetId.value = null;
    }
});

watch(
    checkedTagIds,
    (newIds) => {
        if (newIds.length === 0) {
            batchColor.value = undefined;
            hasBatchColorSelected.value = false;
            if (!selectedTag.value) {
                showSidebar.value = false;
            }
        } else if (newIds.length === 1) {
            const tag = tags.value.find((tag) => tag.id === newIds[0]);
            if (tag) {
                batchColor.value = tag.color || undefined;
                hasBatchColorSelected.value = true;
            }
        }
    },
    { deep: true },
);

// Color preset definitions
const colorPresets = [
    { name: "None", value: null },
    { name: "Rose", value: "#f43f5e" },
    { name: "Orange", value: "#f97316" },
    { name: "Amber", value: "#eab308" },
    { name: "Emerald", value: "#10b981" },
    { name: "Blue", value: "#3b82f6" },
    { name: "Indigo", value: "#6366f1" },
    { name: "Violet", value: "#8b5cf6" },
    { name: "Pink", value: "#ec4899" },
    { name: "OKLCH Emerald", value: "oklch(0.68 0.19 148)" },
    { name: "OKLCH Indigo", value: "oklch(0.55 0.22 274)" },
    { name: "OKLCH Amber", value: "oklch(0.77 0.17 76)" },
];

// Input validation handlers
const handleColorInput = (event: Event) => {
    const target = event.target as HTMLInputElement;
    let val = target.value.trim();
    if (val) {
        if (/^(oklch|rgb|hsl|#)/i.test(val)) {
            // Keep as is
        } else if (/^[0-9a-fA-F]{3,8}$/.test(val)) {
            val = "#" + val;
        }
    }
    editColor.value = val || undefined;
};

const handleNewColorInput = (event: Event) => {
    const target = event.target as HTMLInputElement;
    let val = target.value.trim();
    if (val) {
        if (/^(oklch|rgb|hsl|#)/i.test(val)) {
            // Keep as is
        } else if (/^[0-9a-fA-F]{3,8}$/.test(val)) {
            val = "#" + val;
        }
    }
    newTagColor.value = val || undefined;
};

const handleBatchColorInput = (event: Event) => {
    const target = event.target as HTMLInputElement;
    let val = target.value.trim();
    if (val) {
        if (/^(oklch|rgb|hsl|#)/i.test(val)) {
            // Keep as is
        } else if (/^[0-9a-fA-F]{3,8}$/.test(val)) {
            val = "#" + val;
        }
        hasBatchColorSelected.value = true;
    } else {
        hasBatchColorSelected.value = false;
    }
    batchColor.value = val || undefined;
};

// Filtered tags based on search query
const filteredActiveTags = computed(() => {
    const query = searchQuery.value.trim().toLowerCase();
    if (!query) return activeTags.value;
    return activeTags.value.filter(
        (t) => t.name.toLowerCase().includes(query) || (t.aliases && t.aliases.some((alias) => alias.toLowerCase().includes(query))),
    );
});

const filteredCandidateTags = computed(() => {
    const query = searchQuery.value.trim().toLowerCase();
    if (!query) return candidateTags.value;
    return candidateTags.value.filter(
        (t) => t.name.toLowerCase().includes(query) || (t.aliases && t.aliases.some((alias) => alias.toLowerCase().includes(query))),
    );
});

const filteredIgnoredTags = computed(() => {
    const query = searchQuery.value.trim().toLowerCase();
    if (!query) return ignoredTags.value;
    return ignoredTags.value.filter(
        (t) => t.name.toLowerCase().includes(query) || (t.aliases && t.aliases.some((alias) => alias.toLowerCase().includes(query))),
    );
});

// Total counts for summary calculations
const totalAssociations = computed(() => {
    return activeTags.value.reduce((sum, t) => sum + (t.post_count || 0) + (t.media_count || 0), 0);
});

// CREATE TAG STATE
const isCreateOpen = ref(false);
const newTagName = ref("");
const newTagColor = ref<string>();
const newTagAliasesStr = ref("");

const handleCreateTag = async () => {
    if (!newTagName.value.trim()) {
        toast.warning(t("tags.toast_name_required"));
        return;
    }
    try {
        const parsedAliases = newTagAliasesStr.value
            .split(",")
            .map((a) => a.trim())
            .filter(Boolean);

        const created = await createTag({
            name: newTagName.value.trim(),
            color: newTagColor.value,
            aliases: parsedAliases,
        });
        toast.success(t("tags.toast_create_success", { name: created.name }));
        isCreateOpen.value = false;
        newTagName.value = "";
        newTagColor.value = undefined;
        newTagAliasesStr.value = "";

        // Select the newly created tag automatically
        const allTags = tags.value;
        const matched = allTags.find((tag) => tag.normalized_name === created.normalized_name);
        if (matched) {
            selectedTag.value = matched;
            checkedTagIds.value = [];
            showSidebar.value = true;
        }
    } catch (e: any) {
        toast.error(t("tags.toast_create_failed"), {
            description: apiErrorMessage(e, t("common.load_error.hint")),
        });
    }
};

// SAVE TAG CHANGES FROM INSPECTOR
const handleSaveInspectorChanges = async () => {
    if (!activeInspectorTag.value) return;
    if (!editName.value.trim()) {
        toast.warning(t("tags.toast_name_required"));
        return;
    }
    try {
        const parsedAliases = editAliasesStr.value
            .split(",")
            .map((a) => a.trim())
            .filter(Boolean);

        const updated = await updateTag({
            id: activeInspectorTag.value.id,
            name: editName.value.trim(),
            color: editColor.value === undefined ? null : editColor.value,
            aliases: parsedAliases,
        });
        toast.success(t("tags.toast_update_success"));

        // Update local reference
        if (selectedTag.value && selectedTag.value.id === updated.id) {
            selectedTag.value = { ...selectedTag.value, ...updated };
        }
        const idx = checkedTagIds.value.indexOf(updated.id);
        if (idx > -1) {
            // Keep checked
        }
    } catch (e: any) {
        toast.error(t("tags.toast_update_failed"), {
            description: apiErrorMessage(e, t("common.load_error.hint")),
        });
    }
};

const confirmModal = ref<{
    open: boolean;
    title: string;
    description: string;
    confirmText: string;
    variant: "default" | "destructive";
    action: () => Promise<void> | void;
}>({
    open: false,
    title: "",
    description: "",
    confirmText: "",
    variant: "destructive",
    action: () => {},
});

const openConfirm = (opts: {
    title: string;
    description: string;
    confirmText?: string;
    variant?: "default" | "destructive";
    action: () => Promise<void> | void;
}) => {
    confirmModal.value = {
        open: true,
        title: opts.title,
        description: opts.description,
        confirmText: opts.confirmText || t("tags.delete"),
        variant: opts.variant || "destructive",
        action: opts.action,
    };
};

const handleExecuteConfirm = async () => {
    confirmModal.value.open = false;
    await confirmModal.value.action();
};

const handleDeleteTag = (tagId: string) => {
    openConfirm({
        title: t("tags.delete"),
        description: confirmDeleteText.value,
        variant: "destructive",
        action: async () => {
            try {
                await deleteTag(tagId);
                toast.success(t("tags.toast_delete_success"));
                selectedTag.value = null;
                checkedTagIds.value = checkedTagIds.value.filter((id) => id !== tagId);
            } catch (e: any) {
                toast.error(t("tags.toast_delete_failed"), {
                    description: apiErrorMessage(e, t("common.load_error.hint")),
                });
            }
        },
    });
};

const executeMerge = async (targetId: string, retainAsAlias: boolean) => {
    if (!activeInspectorTag.value) return;
    try {
        await mergeTags({
            sourceTagId: activeInspectorTag.value.id,
            targetTagId: targetId,
            retainAsAlias,
        });
        if (retainAsAlias) {
            toast.success(t("tags.toast_merge_success"));
        } else {
            toast.success(t("tags.toast_merge_delete_success"));
        }
        selectedTag.value = null;
        checkedTagIds.value = checkedTagIds.value.filter((id) => id !== activeInspectorTag.value?.id);
    } catch (e: any) {
        if (retainAsAlias) {
            toast.error(t("tags.toast_merge_failed"), {
                description: apiErrorMessage(e, t("common.load_error.hint")),
            });
        } else {
            toast.error(t("tags.toast_merge_delete_failed"), {
                description: apiErrorMessage(e, t("common.load_error.hint")),
            });
        }
    }
};

const handleMergeTags = async (retainAsAlias: boolean) => {
    const targetId = retainAsAlias ? aliasTargetId.value : mergeTargetId.value;
    if (!activeInspectorTag.value || !targetId) return;

    const targetTag = tags.value.find((t) => t.id === targetId);
    if (!targetTag) return;

    if (!retainAsAlias) {
        const confirmMsg = t("tags.confirm_merge_delete_prompt", {
            source: activeInspectorTag.value.name,
            target: targetTag.name,
        });
        openConfirm({
            title: t("tags.merge"),
            description: confirmMsg,
            confirmText: t("tags.merge"),
            variant: "destructive",
            action: () => executeMerge(targetId, retainAsAlias),
        });
        return;
    }

    await executeMerge(targetId, retainAsAlias);
};

// QUICK ACTIONS FOR CANDIDATES & IGNORED
const handlePromoteTag = async (tag: TagItem) => {
    try {
        await updateTag({
            id: tag.id,
            status: "ACTIVE",
        });
        toast.success(t("tags.toast_approve_success", { name: tag.name }));
        if (activeInspectorTag.value?.id === tag.id) {
            selectedTag.value = null;
            checkedTagIds.value = checkedTagIds.value.filter((id) => id !== tag.id);
        }
    } catch (e: any) {
        toast.error(t("tags.toast_approve_failed", { name: tag.name }), {
            description: apiErrorMessage(e, t("common.load_error.hint")),
        });
    }
};

const handleIgnoreTag = (tag: TagItem) => {
    openConfirm({
        title: t("tags.ignore"),
        description: confirmIgnoreText.value,
        confirmText: t("tags.ignore"),
        variant: "destructive",
        action: async () => {
            try {
                await updateTag({
                    id: tag.id,
                    status: "IGNORED",
                });
                toast.success(t("tags.toast_ignore_success", { name: tag.name }));
                if (activeInspectorTag.value?.id === tag.id) {
                    selectedTag.value = null;
                    checkedTagIds.value = checkedTagIds.value.filter((id) => id !== tag.id);
                }
            } catch (e: any) {
                toast.error(t("tags.toast_ignore_failed", { name: tag.name }), {
                    description: apiErrorMessage(e, t("common.load_error.hint")),
                });
            }
        },
    });
};

const handleRestoreTag = async (tag: TagItem) => {
    try {
        await updateTag({
            id: tag.id,
            status: "ACTIVE",
        });
        toast.success(t("tags.toast_restore_success", { name: tag.name }));
        if (activeInspectorTag.value?.id === tag.id) {
            selectedTag.value = null;
            checkedTagIds.value = checkedTagIds.value.filter((id) => id !== tag.id);
        }
    } catch (e: any) {
        toast.error(t("tags.toast_restore_failed", { name: tag.name }), {
            description: apiErrorMessage(e, t("common.load_error.hint")),
        });
    }
};

// Dropdown options of other active tags for merging
const mergeOptions = computed(() => {
    if (!activeInspectorTag.value) return [];
    return activeTags.value.filter((t) => t.id !== activeInspectorTag.value?.id);
});

const sortedFlatTags = computed(() => {
    const list = [...currentFilteredTags.value];
    if (sortBy.value === "post_count") {
        return list.sort((a, b) => b.post_count - a.post_count);
    }
    if (sortBy.value === "media_count") {
        return list.sort((a, b) => b.media_count - a.media_count);
    }
    return list.sort((a, b) => a.name.localeCompare(b.name, "zh"));
});

// Watch tab switches to clear selection
watch(activeTab, () => {
    selectedTag.value = null;
    checkedTagIds.value = [];
    showSidebar.value = false;
});

const subtitleText = computed(() => {
    const libName = activeLibrary.value?.name;
    if (!libName || libName === "Default Library") {
        return "";
    }
    return libName;
});

const currentFilteredTags = computed(() => {
    if (activeTab.value === "active") return filteredActiveTags.value;
    if (activeTab.value === "candidate") return filteredCandidateTags.value;
    return filteredIgnoredTags.value;
});

const isAllSelected = computed(() => {
    const tags = currentFilteredTags.value;
    if (tags.length === 0) return false;
    return tags.every((t) => checkedTagIds.value.includes(t.id));
});

const isSomeSelected = computed(() => {
    const tags = currentFilteredTags.value;
    if (tags.length === 0) return false;
    return tags.some((t) => checkedTagIds.value.includes(t.id));
});

const toggleSelectAll = () => {
    if (isAllSelected.value) {
        // Deselect all for current tab
        const idsToRemove = currentFilteredTags.value.map((t) => t.id);
        checkedTagIds.value = checkedTagIds.value.filter((id) => !idsToRemove.includes(id));
    } else {
        // Select all for current tab
        const idsToAdd = currentFilteredTags.value.map((t) => t.id);
        const newIds = new Set([...checkedTagIds.value, ...idsToAdd]);
        checkedTagIds.value = Array.from(newIds);
    }
};

const isChecked = (id: string) => checkedTagIds.value.includes(id);

const toggleCheck = (id: string) => {
    console.log("[debug toggleCheck] toggling tag ID:", id);
    const idx = checkedTagIds.value.indexOf(id);
    if (idx > -1) {
        checkedTagIds.value.splice(idx, 1);
    } else {
        checkedTagIds.value.push(id);
    }
    console.log("[debug toggleCheck] checkedTagIds current state:", JSON.stringify(checkedTagIds.value));
};

const handleBatchPromote = async () => {
    const ids = [...checkedTagIds.value];
    if (ids.length === 0) return;
    isBatchLoading.value = true;
    try {
        await Promise.all(
            ids.map((id) =>
                updateTag({
                    id,
                    status: "ACTIVE",
                }),
            ),
        );
        toast.success(t("tags.toast_batch_approve_success", { count: ids.length }));
        checkedTagIds.value = [];
        selectedTag.value = null;
    } catch (e: any) {
        toast.error(t("tags.toast_batch_approve_failed"), {
            description: apiErrorMessage(e, t("common.load_error.hint")),
        });
    } finally {
        isBatchLoading.value = false;
    }
};

const handleBatchIgnore = () => {
    const ids = [...checkedTagIds.value];
    if (ids.length === 0) return;
    openConfirm({
        title: t("tags.ignore_selected"),
        description: t("tags.confirm_ignore_batch", { count: ids.length }),
        confirmText: t("tags.ignore"),
        variant: "destructive",
        action: async () => {
            isBatchLoading.value = true;
            try {
                await Promise.all(
                    ids.map((id) =>
                        updateTag({
                            id,
                            status: "IGNORED",
                        }),
                    ),
                );
                toast.success(t("tags.toast_batch_ignore_success", { count: ids.length }));
                checkedTagIds.value = [];
                selectedTag.value = null;
            } catch (e: any) {
                toast.error(t("tags.toast_batch_ignore_failed"), {
                    description: apiErrorMessage(e, t("common.load_error.hint")),
                });
            } finally {
                isBatchLoading.value = false;
            }
        },
    });
};

const handleBatchRestore = async () => {
    const ids = [...checkedTagIds.value];
    if (ids.length === 0) return;
    isBatchLoading.value = true;
    try {
        await Promise.all(
            ids.map((id) =>
                updateTag({
                    id,
                    status: "ACTIVE",
                }),
            ),
        );
        toast.success(t("tags.toast_batch_restore_success", { count: ids.length }));
        checkedTagIds.value = [];
        selectedTag.value = null;
    } catch (e: any) {
        toast.error(t("tags.toast_batch_restore_failed"), {
            description: apiErrorMessage(e, t("common.load_error.hint")),
        });
    } finally {
        isBatchLoading.value = false;
    }
};

const handleBatchDelete = () => {
    const ids = [...checkedTagIds.value];
    if (ids.length === 0) return;
    openConfirm({
        title: t("tags.delete_selected"),
        description: t("tags.confirm_delete_batch", { count: ids.length }),
        confirmText: t("tags.delete"),
        variant: "destructive",
        action: async () => {
            isBatchLoading.value = true;
            try {
                await Promise.all(ids.map((id) => deleteTag(id)));
                toast.success(t("tags.toast_batch_delete_success", { count: ids.length }));
                checkedTagIds.value = [];
                selectedTag.value = null;
            } catch (e: any) {
                toast.error(t("tags.toast_batch_delete_failed"), {
                    description: apiErrorMessage(e, t("common.load_error.hint")),
                });
            } finally {
                isBatchLoading.value = false;
            }
        },
    });
};

const handleBatchSaveColor = async () => {
    const ids = [...checkedTagIds.value];
    if (ids.length === 0) return;
    isBatchLoading.value = true;
    try {
        await Promise.all(
            ids.map((id) =>
                updateTag({
                    id,
                    color: batchColor.value === undefined ? null : batchColor.value,
                }),
            ),
        );
        toast.success(t("tags.toast_batch_color_success", { count: ids.length }));
    } catch (e: any) {
        toast.error(t("tags.toast_batch_color_failed"), {
            description: apiErrorMessage(e, t("common.load_error.hint")),
        });
    } finally {
        isBatchLoading.value = false;
    }
};

// Localizations
const { t } = useI18n();
const pageTitle = computed(() => t("tags.title") || "Tag Management");
useHead({ title: pageTitle });
const activeTabLabel = computed(() => t("tags.active_tab") || "Active Tags");
const candidateTabLabel = computed(() => t("tags.candidate_tab") || "Candidate Tags");
const ignoredTabLabel = computed(() => t("tags.ignored_tab") || "Ignored Tags");
const createBtnText = computed(() => t("tags.create_btn") || "Create Tag");
const searchPlaceholder = computed(() => t("tags.search_placeholder") || "Search tag name...");
const noTagsText = computed(() => t("tags.no_tags") || "No tags found");
const selectAllText = computed(() => t("tags.select_all") || "Select All");
const confirmDeleteText = computed(
    () =>
        t("tags.confirm_delete") ||
        "Are you sure you want to permanently delete this tag? This will clear all existing associations and cannot be recovered!",
);
const confirmIgnoreText = computed(
    () =>
        t("tags.confirm_ignore") ||
        "Are you sure you want to ignore this tag? This will clear all existing associations, and future imports of this tag will be automatically skipped!",
);

const getInitialLetter = (name: string): string => {
    if (!name) return "#";
    const firstChar = name.trim().charAt(0);
    if (/^[A-Za-z]/.test(firstChar)) {
        return firstChar.toUpperCase();
    }
    if (/^[0-9]/.test(firstChar)) {
        return "#";
    }

    // Boundary character mapping for Pinyin initials comparison using localeCompare
    const pinyinBoundaries = [
        { initial: "A", char: "啊" },
        { initial: "B", char: "芭" },
        { initial: "C", char: "擦" },
        { initial: "D", char: "搭" },
        { initial: "E", char: "蛾" },
        { initial: "F", char: "发" },
        { initial: "G", char: "噶" },
        { initial: "H", char: "哈" },
        { initial: "J", char: "击" },
        { initial: "K", char: "喀" },
        { initial: "L", char: "垃" },
        { initial: "M", char: "妈" },
        { initial: "N", char: "拿" },
        { initial: "O", char: "噢" },
        { initial: "P", char: "啪" },
        { initial: "Q", char: "期" },
        { initial: "R", char: "然" },
        { initial: "S", char: "撒" },
        { initial: "T", char: "塌" },
        { initial: "W", char: "挖" },
        { initial: "X", char: "昔" },
        { initial: "Y", char: "压" },
        { initial: "Z", char: "匝" },
    ];

    for (let i = pinyinBoundaries.length - 1; i >= 0; i--) {
        const boundary = pinyinBoundaries[i];
        if (boundary && firstChar.localeCompare(boundary.char, "zh") >= 0) {
            return boundary.initial;
        }
    }

    return "#";
};

// Computed grouped tags sorted alphabetically
const groupedTags = computed(() => {
    const groups: Record<string, typeof currentFilteredTags.value> = {};

    currentFilteredTags.value.forEach((tag) => {
        const initial = getInitialLetter(tag.name);
        if (!groups[initial]) {
            groups[initial] = [];
        }
        groups[initial].push(tag);
    });

    // Sort tag lists within each group alphabetically by name
    Object.keys(groups).forEach((key) => {
        const group = groups[key];
        if (group) {
            group.sort((a, b) => a.name.localeCompare(b.name, "zh"));
        }
    });

    // Sort group keys alphabetically, keeping '#' at the top
    const sortedKeys = Object.keys(groups).sort((a, b) => {
        if (a === "#") return -1;
        if (b === "#") return 1;
        return a.localeCompare(b);
    });

    return sortedKeys.map((key) => ({
        initial: key,
        tags: groups[key] || [],
    }));
});
</script>

<template>
    <div class="h-full flex flex-col bg-background overflow-hidden font-sans select-none">
        <!-- Top Navigation Header -->
        <PageHeader :title="pageTitle" :subtitle="subtitleText">
            <div class="relative min-w-24 flex-1 sm:max-w-64">
                <Search class="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                <Input
                    v-model="searchQuery"
                    type="text"
                    :aria-label="searchPlaceholder"
                    :placeholder="searchPlaceholder"
                    class="pl-8 pr-9 h-9 w-full bg-muted/50 hover:bg-accent/50 focus:bg-background text-base md:text-xs rounded-lg border focus:ring-1 focus:ring-ring transition-all duration-200 placeholder:text-muted-foreground text-foreground"
                />
                <Button
                    v-if="searchQuery"
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    class="absolute right-0.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                    :aria-label="$t('common.clear_search')"
                    @click="searchQuery = ''"
                >
                    <X class="size-3.5" />
                </Button>
            </div>

            <Button class="shrink-0" @click="isCreateOpen = true">
                <Plus />
                <span class="sr-only sm:not-sr-only">{{ createBtnText }}</span>
            </Button>
        </PageHeader>

        <!-- Main Workplace (Seamless split-panel layout) -->
        <div class="flex-1 flex min-h-0 bg-background relative overflow-hidden">
            <!-- Column 1: Main Tag Area -->
            <div class="flex-1 bg-background overflow-hidden flex flex-col min-w-0 min-h-0 relative">
                <!-- Unified Card Header (Tabs & Toolbar) -->
                <div
                    class="px-4 md:px-6 min-h-12 border-b bg-background flex flex-wrap items-center justify-between gap-x-4 shrink-0 select-none"
                >
                    <!-- Left: Underline Tab triggers using shadcn Tabs -->
                    <Tabs :model-value="activeTab" class="h-12 max-w-full min-w-0" @update:model-value="activeTab = $event as string">
                        <TabsList variant="line" class="w-full">
                            <TabsTrigger v-for="tab in ['active', 'candidate', 'ignored']" :key="tab" :value="tab">
                                <span>{{
                                    tab === "active" ? activeTabLabel : tab === "candidate" ? candidateTabLabel : ignoredTabLabel
                                }}</span>
                                <span
                                    class="rounded-full bg-muted px-1.5 py-0.5 text-xs font-semibold tabular-nums"
                                    :class="activeTab === tab ? 'text-foreground' : 'text-muted-foreground'"
                                >
                                    {{
                                        tab === "active"
                                            ? activeTags.length
                                            : tab === "candidate"
                                              ? candidateTags.length
                                              : ignoredTags.length
                                    }}
                                </span>
                            </TabsTrigger>
                        </TabsList>
                    </Tabs>

                    <!-- Right: Select All & Sort Selector -->
                    <div class="flex flex-wrap items-center gap-x-3 sm:gap-x-4 gap-y-2 py-1.5 text-xs font-semibold">
                        <!-- Select All Checkbox -->
                        <div class="flex items-center gap-2 select-none cursor-pointer group whitespace-nowrap" @click="toggleSelectAll">
                            <Checkbox
                                :model-value="isAllSelected ? true : isSomeSelected ? 'indeterminate' : false"
                                :aria-label="selectAllText"
                                class="w-4 h-4 text-foreground focus-visible:ring-ring pointer-events-none"
                            />
                            <span
                                class="text-xs sm:text-sm font-medium text-muted-foreground group-hover:text-foreground transition-colors whitespace-nowrap"
                                >{{ selectAllText }}</span
                            >
                        </div>

                        <div v-if="checkedTagIds.length > 0" class="h-3.5 w-px bg-border"></div>

                        <!-- Batch Action Button -->
                        <Button
                            v-if="checkedTagIds.length > 0"
                            @click="showSidebar = true"
                            variant="outline"
                            class="h-8 gap-1.5 px-2.5 border-border bg-muted/50 hover:bg-accent/50 text-foreground font-bold text-xs cursor-pointer shadow-sm rounded-lg animate-fade-in whitespace-nowrap"
                        >
                            <SlidersHorizontal class="w-3.5 h-3.5 text-muted-foreground" />
                            <span>{{ t("tags.batch_inspector_title") }} ({{ checkedTagIds.length }})</span>
                        </Button>

                        <div class="h-3.5 w-px bg-border"></div>

                        <!-- Sort By dropdown -->
                        <div class="flex items-center gap-2 whitespace-nowrap">
                            <span class="text-xs sm:text-sm font-medium text-muted-foreground whitespace-nowrap">{{
                                t("tags.sort_by")
                            }}</span>
                            <Select v-model="sortBy">
                                <SelectTrigger
                                    class="w-24 sm:w-32 bg-muted/50 border rounded-lg h-8 text-xs sm:text-sm text-foreground font-medium focus:ring-1 focus:ring-ring cursor-pointer hover:bg-accent/50 transition-colors"
                                >
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent class="rounded-lg shadow-xl">
                                    <SelectItem value="name" class="text-xs sm:text-sm cursor-pointer rounded">{{
                                        t("tags.sort_name")
                                    }}</SelectItem>
                                    <SelectItem value="post_count" class="text-xs sm:text-sm cursor-pointer rounded">{{
                                        t("tags.sort_post_count")
                                    }}</SelectItem>
                                    <SelectItem value="media_count" class="text-xs sm:text-sm cursor-pointer rounded">{{
                                        t("tags.sort_media_count")
                                    }}</SelectItem>
                                </SelectContent>
                            </Select>
                        </div>
                    </div>
                </div>

                <!-- Scrollable Grid Content -->
                <div
                    class="flex-1 overflow-y-auto min-h-0 p-4 md:p-6 relative animate-fade-in"
                    @click.self="
                        selectedTag = null;
                        checkedTagIds = [];
                        showSidebar = false;
                    "
                >
                    <div v-if="isLoading" class="h-48 flex flex-col items-center justify-center">
                        <Loader2 class="w-6 h-6 animate-spin text-muted-foreground" />
                        <span class="text-xs text-muted-foreground mt-2 font-medium">{{ t("tags.loading") }}</span>
                    </div>

                    <LoadError v-else-if="isLoadingError" :message="t('common.load_error.tags')" @retry="refetchTags()" />

                    <div
                        v-else-if="currentFilteredTags.length === 0"
                        class="h-48 flex flex-col items-center justify-center text-center text-muted-foreground"
                    >
                        <Info class="w-8 h-8 text-muted-foreground mb-2" />
                        <p class="text-xs">{{ noTagsText }}</p>
                    </div>

                    <!-- Sorted Grid Layout Rendering -->
                    <template v-else>
                        <!-- Grouped alphabetically by name initial -->
                        <div v-if="sortBy === 'name'" class="space-y-6">
                            <div v-for="group in groupedTags" :key="group.initial" class="space-y-2">
                                <h2
                                    class="text-xs font-bold text-muted-foreground uppercase select-none sticky top-0 bg-background py-1 z-10"
                                >
                                    {{ group.initial }}
                                </h2>
                                <div class="flex flex-wrap gap-2.5">
                                    <div
                                        v-for="tag in group.tags"
                                        :key="tag.id"
                                        class="inline-flex items-center rounded-full border transition-all duration-150 select-none group text-sm font-semibold"
                                        :style="tagBadgeStyle(tag.color, isChecked(tag.id))"
                                        :class="[
                                            activeInspectorTag?.id === tag.id
                                                ? 'ring-2 ring-primary ring-offset-1 ring-offset-background scale-[1.02] font-bold shadow-sm'
                                                : '',
                                        ]"
                                    >
                                        <div class="flex items-center pl-3 pr-1 py-1.5">
                                            <Checkbox
                                                :model-value="isChecked(tag.id)"
                                                @update:model-value="toggleCheck(tag.id)"
                                                :aria-label="$t('common.select_item', { name: tag.name })"
                                                class="w-3.5 h-3.5 border-input text-foreground focus-visible:ring-ring cursor-pointer"
                                            />
                                        </div>
                                        <button
                                            type="button"
                                            class="inline-flex items-center gap-2 pl-1 pr-3.5 py-1.5 rounded-r-full cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                                            :aria-pressed="activeInspectorTag?.id === tag.id && showSidebar"
                                            @click="openTagInspector(tag)"
                                        >
                                            <span aria-hidden="true" class="opacity-40 font-normal">#</span>
                                            <span>{{ tag.name }}</span>
                                            <span
                                                class="text-xs px-1.5 py-0.5 rounded-full font-mono font-bold tabular-nums"
                                                :class="[
                                                    activeInspectorTag?.id === tag.id
                                                        ? 'bg-primary text-primary-foreground'
                                                        : 'bg-muted text-muted-foreground',
                                                ]"
                                            >
                                                {{ tag.post_count + tag.media_count }}
                                            </span>
                                        </button>
                                    </div>
                                </div>
                            </div>
                        </div>

                        <!-- Flat list for Count-based Sorts -->
                        <div v-else class="flex flex-wrap gap-2.5">
                            <div
                                v-for="tag in sortedFlatTags"
                                :key="tag.id"
                                class="inline-flex items-center rounded-full border transition-all duration-150 select-none group text-sm font-semibold"
                                :style="tagBadgeStyle(tag.color, isChecked(tag.id))"
                                :class="[
                                    activeInspectorTag?.id === tag.id
                                        ? 'ring-2 ring-primary ring-offset-1 ring-offset-background scale-[1.02] font-bold shadow-sm'
                                        : '',
                                ]"
                            >
                                <div class="flex items-center pl-3 pr-1 py-1.5">
                                    <Checkbox
                                        :model-value="isChecked(tag.id)"
                                        @update:model-value="toggleCheck(tag.id)"
                                        :aria-label="$t('common.select_item', { name: tag.name })"
                                        class="w-3.5 h-3.5 border-input text-foreground focus-visible:ring-ring cursor-pointer"
                                    />
                                </div>
                                <button
                                    type="button"
                                    class="inline-flex items-center gap-2 pl-1 pr-3.5 py-1.5 rounded-r-full cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                                    :aria-pressed="activeInspectorTag?.id === tag.id && showSidebar"
                                    @click="openTagInspector(tag)"
                                >
                                    <span aria-hidden="true" class="opacity-40 font-normal">#</span>
                                    <span>{{ tag.name }}</span>
                                    <span
                                        class="text-xs px-1.5 py-0.5 rounded-full font-mono font-bold tabular-nums"
                                        :class="[
                                            activeInspectorTag?.id === tag.id
                                                ? 'bg-primary text-primary-foreground'
                                                : 'bg-muted text-muted-foreground',
                                        ]"
                                    >
                                        {{ sortBy === "post_count" ? tag.post_count : tag.media_count }}
                                    </span>
                                </button>
                            </div>
                        </div>
                    </template>
                </div>
            </div>

            <!-- Backdrop Overlay for Mobile / Narrow Workspaces -->
            <div
                v-if="showSidebar"
                class="fixed inset-0 bg-black/10 backdrop-blur-xs z-30 lg:hidden animate-fade-in"
                @click="
                    selectedTag = null;
                    checkedTagIds = [];
                    showSidebar = false;
                "
            ></div>

            <!-- Collapsible Sidebar Wrapper (Single or Batch Inspector) -->
            <transition name="side-panel">
                <div
                    v-if="showSidebar"
                    class="fixed inset-y-0 right-0 lg:relative z-45 w-full sm:w-96 bg-background border-l shadow-2xl lg:shadow-none flex flex-col select-none overflow-hidden shrink-0 h-full"
                >
                    <!-- BATCH INSPECTOR TEMPLATE -->
                    <template v-if="isBatchInspector">
                        <!-- Inspector Header -->
                        <div class="px-6 py-4 border-b bg-background flex items-center justify-between shrink-0 h-11">
                            <div class="flex items-center gap-2">
                                <span class="text-xs font-bold text-muted-foreground uppercase tracking-wider">{{
                                    t("tags.batch_inspector_title")
                                }}</span>
                                <span class="text-xs font-bold bg-muted text-foreground border rounded-md px-2 py-0.5 tabular-nums">
                                    {{ checkedTagIds.length }}
                                </span>
                            </div>
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                class="-mr-2 text-muted-foreground hover:text-foreground cursor-pointer"
                                :aria-label="$t('common.close')"
                                @click="
                                    checkedTagIds = [];
                                    showSidebar = false;
                                "
                            >
                                <X />
                            </Button>
                        </div>

                        <!-- Inspector Content -->
                        <div class="flex-1 overflow-y-auto p-6 space-y-6 bg-background">
                            <!-- List of selected tags -->
                            <div class="space-y-2">
                                <span class="text-xs text-muted-foreground font-bold block uppercase tracking-wider">{{
                                    t("tags.selected_count", { count: checkedTagIds.length })
                                }}</span>
                                <div class="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto p-2 bg-muted/25 border rounded-xl">
                                    <div
                                        v-for="id in checkedTagIds"
                                        :key="id"
                                        class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold border"
                                        :style="tagBadgeStyle(tags.find((tag) => tag.id === id)?.color || null)"
                                    >
                                        <span class="opacity-50">#</span>
                                        <span>{{ tags.find((tag) => tag.id === id)?.name }}</span>
                                    </div>
                                </div>
                            </div>

                            <!-- Accent color for batch -->
                            <div class="space-y-2.5 border-t pt-4">
                                <Label class="text-xs font-semibold text-foreground uppercase tracking-wider">{{
                                    t("tags.batch_edit_color")
                                }}</Label>
                                <div class="flex flex-wrap gap-2">
                                    <button
                                        v-for="preset in colorPresets"
                                        :key="preset.name"
                                        type="button"
                                        @click="
                                            batchColor = preset.value || undefined;
                                            hasBatchColorSelected = true;
                                        "
                                        class="w-8 h-8 rounded-full border flex items-center justify-center transition-all duration-200 hover:scale-110 cursor-pointer"
                                        :class="[
                                            hasBatchColorSelected && batchColor === (preset.value ?? undefined)
                                                ? 'ring-2 ring-offset-2 ring-offset-background ring-primary border-transparent'
                                                : 'border-border',
                                        ]"
                                        :style="{ backgroundColor: preset.value || '#f4f4f5' }"
                                        :title="preset.name"
                                    >
                                        <span v-if="preset.value === null" class="text-xs text-muted-foreground">∅</span>
                                        <Check
                                            v-else-if="hasBatchColorSelected && batchColor === (preset.value ?? undefined)"
                                            class="w-3.5 h-3.5 text-white"
                                        />
                                    </button>
                                </div>
                                <div class="flex gap-2 items-center mt-3">
                                    <div class="relative flex-1">
                                        <Input
                                            v-model="batchColor"
                                            type="text"
                                            :placeholder="t('tags.hex_placeholder')"
                                            class="h-9.5 pl-3 pr-2 text-base md:text-xs font-mono bg-muted/50 border-border rounded-lg placeholder:text-muted-foreground text-foreground"
                                            :disabled="isBatchLoading"
                                            @input="handleBatchColorInput"
                                        />
                                    </div>
                                    <div
                                        v-if="hasBatchColorSelected && batchColor"
                                        class="w-8 h-8 rounded-full border shadow-sm shrink-0"
                                        :style="{ backgroundColor: batchColor }"
                                    ></div>
                                </div>
                                <Button
                                    @click="handleBatchSaveColor"
                                    :disabled="!hasBatchColorSelected || isBatchLoading"
                                    class="w-full mt-2 h-9 rounded-lg font-bold text-xs cursor-pointer shadow-sm transition-colors duration-200"
                                >
                                    <Loader2 v-if="isBatchLoading" class="w-4 h-4 mr-1.5 animate-spin" />
                                    {{ t("tags.batch_apply_color_btn") }}
                                </Button>
                            </div>

                            <!-- Batch Actions -->
                            <div class="border-t pt-4 space-y-3">
                                <Label class="text-xs font-semibold text-foreground uppercase tracking-wider block">{{
                                    t("tags.batch_actions")
                                }}</Label>

                                <div class="flex flex-col gap-2">
                                    <template v-if="activeTab === 'active'">
                                        <Button
                                            @click="handleBatchIgnore"
                                            variant="outline"
                                            :disabled="isBatchLoading"
                                            class="w-full text-xs font-bold border-border hover:bg-accent text-foreground h-9 rounded-lg flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                                        >
                                            <Ban class="w-4 h-4 text-muted-foreground" />
                                            {{ t("tags.ignore_selected") }}
                                        </Button>
                                    </template>
                                    <template v-else-if="activeTab === 'candidate'">
                                        <Button
                                            @click="handleBatchPromote"
                                            :disabled="isBatchLoading"
                                            class="w-full text-xs font-bold bg-primary text-primary-foreground hover:bg-primary/90 h-9 rounded-lg flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                                        >
                                            <Check class="w-4 h-4" />
                                            {{ t("tags.approve_selected") }}
                                        </Button>
                                        <Button
                                            @click="handleBatchIgnore"
                                            variant="outline"
                                            :disabled="isBatchLoading"
                                            class="w-full text-xs font-bold border-border hover:bg-accent text-foreground h-9 rounded-lg flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                                        >
                                            <Ban class="w-4 h-4 text-muted-foreground" />
                                            {{ t("tags.ignore_selected") }}
                                        </Button>
                                    </template>
                                    <template v-else-if="activeTab === 'ignored'">
                                        <Button
                                            @click="handleBatchRestore"
                                            :disabled="isBatchLoading"
                                            class="w-full text-xs font-bold h-9 rounded-lg flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                                        >
                                            <RotateCcw class="w-4 h-4" />
                                            {{ t("tags.restore_selected") }}
                                        </Button>
                                    </template>

                                    <Button
                                        @click="handleBatchDelete"
                                        variant="outline"
                                        :disabled="isBatchLoading"
                                        class="w-full text-xs font-bold border-destructive/30 text-destructive hover:bg-destructive/5 hover:text-destructive h-9 rounded-lg flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                                    >
                                        <Trash2 class="w-4 h-4" />
                                        {{ t("tags.delete_selected") }}
                                    </Button>
                                </div>
                            </div>
                        </div>
                    </template>

                    <!-- SINGLE INSPECTOR TEMPLATE -->
                    <template v-else-if="activeInspectorTag">
                        <!-- Inspector Header -->
                        <div class="px-6 py-4 border-b bg-background flex items-center justify-between shrink-0 h-11">
                            <div class="flex items-center gap-2">
                                <span class="text-xs font-bold text-muted-foreground uppercase tracking-wider">{{
                                    t("tags.inspector_title")
                                }}</span>
                                <span
                                    class="text-xs font-bold bg-muted text-foreground border rounded-md px-2 py-0.5 tracking-wider uppercase tabular-nums"
                                >
                                    {{ activeInspectorTag.status }}
                                </span>
                            </div>
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                class="-mr-2 text-muted-foreground hover:text-foreground cursor-pointer"
                                :aria-label="$t('common.close')"
                                @click="
                                    selectedTag = null;
                                    checkedTagIds = [];
                                    showSidebar = false;
                                "
                            >
                                <X />
                            </Button>
                        </div>

                        <!-- Inspector Content -->
                        <div class="flex-1 overflow-y-auto p-6 space-y-6 bg-background">
                            <div class="bg-muted/15 border rounded-xl p-4.5 flex items-center gap-3 justify-center">
                                <div
                                    class="inline-flex items-center gap-1.5 px-4.5 py-1.5 rounded-full text-base font-bold border shadow-sm"
                                    :style="tagBadgeStyle(activeInspectorTag.color)"
                                >
                                    <span class="opacity-60 font-normal">#</span>
                                    <span>{{ activeInspectorTag.name }}</span>
                                </div>
                            </div>

                            <div class="grid grid-cols-2 gap-4">
                                <div class="border rounded-xl p-3 bg-muted/15">
                                    <span class="text-xs text-muted-foreground font-bold block uppercase tracking-wider">{{
                                        t("tags.post_links")
                                    }}</span>
                                    <div class="flex items-center gap-1.5 mt-1 font-mono font-bold text-foreground text-base">
                                        <FileText class="w-4 h-4 text-muted-foreground" />
                                        {{ activeInspectorTag.post_count }}
                                    </div>
                                </div>
                                <div class="border rounded-xl p-3 bg-muted/15">
                                    <span class="text-xs text-muted-foreground font-bold block uppercase tracking-wider">{{
                                        t("tags.media_links")
                                    }}</span>
                                    <div class="flex items-center gap-1.5 mt-1 font-mono font-bold text-foreground text-base">
                                        <Layers class="w-4 h-4 text-muted-foreground" />
                                        {{ activeInspectorTag.media_count }}
                                    </div>
                                </div>
                            </div>

                            <div class="space-y-2">
                                <Label for="inspector-rename" class="text-xs font-semibold text-foreground uppercase tracking-wider">{{
                                    t("tags.rename_label")
                                }}</Label>
                                <Input
                                    id="inspector-rename"
                                    v-model="editName"
                                    :placeholder="t('tags.rename_placeholder')"
                                    class="bg-muted/25 border-border h-9.5 text-base md:text-sm rounded-lg placeholder:text-muted-foreground focus:ring-1 focus:ring-ring transition-all duration-200 text-foreground"
                                    :disabled="isUpdating"
                                />
                            </div>

                            <div class="space-y-2.5">
                                <Label class="text-xs font-semibold text-foreground uppercase tracking-wider">{{
                                    t("tags.accent_color")
                                }}</Label>
                                <div class="flex flex-wrap gap-2">
                                    <button
                                        v-for="preset in colorPresets"
                                        :key="preset.name"
                                        type="button"
                                        @click="editColor = preset.value || undefined"
                                        class="w-8 h-8 rounded-full border flex items-center justify-center transition-all duration-200 hover:scale-110 cursor-pointer"
                                        :class="[
                                            editColor === (preset.value ?? undefined)
                                                ? 'ring-2 ring-offset-2 ring-offset-background ring-primary border-transparent'
                                                : 'border-border',
                                        ]"
                                        :style="{ backgroundColor: preset.value || '#f4f4f5' }"
                                        :title="preset.name"
                                    >
                                        <span v-if="preset.value === null" class="text-xs text-muted-foreground">∅</span>
                                        <Check v-else-if="editColor === (preset.value ?? undefined)" class="w-3.5 h-3.5 text-white" />
                                    </button>
                                </div>
                                <div class="flex gap-2 items-center mt-3">
                                    <div class="relative flex-1">
                                        <Input
                                            v-model="editColor"
                                            type="text"
                                            :placeholder="t('tags.hex_placeholder')"
                                            class="h-9.5 pl-3 pr-2 text-base md:text-xs font-mono bg-muted/50 border-border rounded-lg placeholder:text-muted-foreground text-foreground"
                                            :disabled="isUpdating"
                                            @input="handleColorInput"
                                        />
                                    </div>
                                    <div
                                        v-if="editColor"
                                        class="w-8 h-8 rounded-full border shadow-sm shrink-0"
                                        :style="{ backgroundColor: editColor }"
                                    ></div>
                                </div>
                            </div>

                            <!-- Action Sections: Separated Set as Alias and Merge Tags -->
                            <div v-if="activeInspectorTag.status === 'ACTIVE'" class="border-t pt-5 space-y-4">
                                <!-- Block 1: Set as Alias -->
                                <div class="p-4 bg-muted/50 rounded-2xl border flex items-start gap-3">
                                    <GitMerge class="w-4 h-4 text-muted-foreground shrink-0 mt-0.5" />
                                    <div class="flex-1 space-y-2.5">
                                        <div>
                                            <p class="text-xs font-bold text-foreground mb-0.5">{{ t("tags.alias_card_title") }}</p>
                                            <p class="text-xs text-muted-foreground leading-relaxed">
                                                {{ t("tags.alias_card_description", { name: activeInspectorTag.name }) }}
                                            </p>
                                        </div>

                                        <!-- Case 1: Tag has no child aliases, so it can be set as an alias -->
                                        <div
                                            v-if="!activeInspectorTag.aliases || activeInspectorTag.aliases.length === 0"
                                            class="space-y-2"
                                        >
                                            <Select v-model="aliasTargetId">
                                                <SelectTrigger
                                                    class="w-full bg-background border rounded-lg h-8 text-xs text-foreground font-medium cursor-pointer"
                                                >
                                                    <SelectValue :placeholder="t('tags.alias_card_placeholder')" />
                                                </SelectTrigger>
                                                <SelectContent class="max-h-48 rounded-lg shadow-xl">
                                                    <SelectItem
                                                        v-for="option in mergeOptions"
                                                        :key="option.id"
                                                        :value="option.id"
                                                        class="text-xs cursor-pointer rounded"
                                                    >
                                                        # {{ option.name }}
                                                    </SelectItem>
                                                </SelectContent>
                                            </Select>
                                            <Button
                                                @click="handleMergeTags(true)"
                                                :disabled="!aliasTargetId || isMerging"
                                                class="w-full text-xs font-bold bg-primary text-primary-foreground hover:bg-primary/90 rounded-lg h-8 transition-colors cursor-pointer"
                                            >
                                                <Loader2 v-if="isMerging" class="w-3.5 h-3.5 mr-1.5 animate-spin" />
                                                {{ t("tags.alias_card_btn") }}
                                            </Button>
                                        </div>

                                        <!-- Case 2: Tag has child aliases, disable alias function to maintain flatness -->
                                        <div v-else class="p-2.5 bg-muted/50 border rounded-lg flex items-start gap-2">
                                            <Info class="w-3.5 h-3.5 text-muted-foreground shrink-0 mt-0.5" />
                                            <p class="text-xs text-muted-foreground leading-normal font-medium">
                                                {{ t("tags.alias_card_disabled_tip") }}
                                            </p>
                                        </div>
                                    </div>
                                </div>

                                <!-- Block 2: Merge Tags -->
                                <div class="p-4 bg-destructive/1 rounded-2xl border border-destructive/12 flex items-start gap-3">
                                    <Trash2 class="w-4 h-4 text-destructive shrink-0 mt-0.5" />
                                    <div class="flex-1 space-y-2.5">
                                        <div>
                                            <p class="text-xs font-bold text-foreground mb-0.5">{{ t("tags.merge_card_title") }}</p>
                                            <p class="text-xs text-destructive leading-relaxed">
                                                {{ t("tags.merge_card_description", { name: activeInspectorTag.name }) }}
                                            </p>
                                        </div>

                                        <div class="space-y-2">
                                            <Select v-model="mergeTargetId">
                                                <SelectTrigger
                                                    class="w-full bg-background border rounded-lg h-8 text-xs text-foreground font-medium cursor-pointer"
                                                >
                                                    <SelectValue :placeholder="t('tags.merge_card_placeholder')" />
                                                </SelectTrigger>
                                                <SelectContent class="max-h-48 rounded-lg shadow-xl">
                                                    <SelectItem
                                                        v-for="option in mergeOptions"
                                                        :key="option.id"
                                                        :value="option.id"
                                                        class="text-xs cursor-pointer rounded"
                                                    >
                                                        # {{ option.name }}
                                                    </SelectItem>
                                                </SelectContent>
                                            </Select>
                                            <Button
                                                @click="handleMergeTags(false)"
                                                :disabled="!mergeTargetId || isMerging"
                                                variant="outline"
                                                class="w-full text-xs font-bold border-destructive/30 text-destructive hover:bg-destructive/10 hover:text-destructive rounded-lg h-8 transition-colors cursor-pointer"
                                            >
                                                <Loader2 v-if="isMerging" class="w-3.5 h-3.5 mr-1.5 animate-spin" />
                                                {{ t("tags.merge_card_btn") }}
                                            </Button>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </div>

                        <!-- Inspector Footer: Sticky actions footer -->
                        <div class="p-4 bg-muted/50 border-t flex gap-2 shrink-0">
                            <Button
                                @click="handleSaveInspectorChanges"
                                class="flex-1 h-9.5 rounded-lg font-bold text-xs cursor-pointer shadow-sm transition-colors duration-200"
                                :disabled="!editName.trim() || isUpdating"
                            >
                                <Loader2 v-if="isUpdating" class="w-4 h-4 mr-1.5 animate-spin" />
                                {{ t("tags.save_changes") }}
                            </Button>

                            <Button
                                v-slot:default
                                v-if="activeInspectorTag.status === 'ACTIVE' || activeInspectorTag.status === 'CANDIDATE'"
                                type="button"
                                variant="outline"
                                class="border-border hover:bg-accent cursor-pointer h-9.5 text-foreground font-semibold px-3 shrink-0"
                                @click="handleIgnoreTag(activeInspectorTag)"
                                :title="t('tags.ignore')"
                            >
                                <Ban class="w-4 h-4 text-muted-foreground" />
                            </Button>
                            <Button
                                v-slot:default
                                v-else-if="activeInspectorTag.status === 'IGNORED'"
                                type="button"
                                variant="outline"
                                class="border-border hover:bg-accent cursor-pointer h-9.5 text-foreground font-semibold px-3 shrink-0"
                                @click="handleRestoreTag(activeInspectorTag)"
                                :title="t('tags.restore')"
                            >
                                <RotateCcw class="w-4 h-4" />
                            </Button>

                            <Button
                                type="button"
                                variant="outline"
                                class="border-destructive/30 text-destructive hover:bg-destructive/10 hover:text-destructive cursor-pointer h-9.5 text-xs font-semibold px-3 shrink-0"
                                @click="handleDeleteTag(activeInspectorTag.id)"
                                :title="t('tags.delete')"
                            >
                                <Trash2 class="w-4 h-4" />
                            </Button>
                        </div>
                    </template>
                </div>
            </transition>
        </div>

        <!-- DIALOG: CREATE TAG -->
        <Dialog v-model:open="isCreateOpen">
            <DialogContent class="sm:max-w-md rounded-2xl shadow-xl select-none">
                <DialogHeader class="space-y-1">
                    <DialogTitle class="text-sm font-bold text-foreground">{{ t("tags.create_title") }}</DialogTitle>
                    <DialogDescription class="text-xs text-muted-foreground">{{ t("tags.create_description") }}</DialogDescription>
                </DialogHeader>

                <form @submit.prevent="handleCreateTag" class="space-y-5 py-2">
                    <div class="space-y-2">
                        <Label for="tag-name" class="text-xs font-bold text-foreground uppercase tracking-wider">{{
                            t("tags.name_label")
                        }}</Label>
                        <Input
                            id="tag-name"
                            v-model="newTagName"
                            :placeholder="t('tags.name_placeholder')"
                            :disabled="isCreating"
                            class="bg-muted/50 border-border rounded-lg focus:ring-1 focus:ring-ring w-full text-base md:text-sm h-9.5 placeholder:text-muted-foreground text-foreground"
                            autofocus
                        />
                    </div>

                    <!-- Accent Color Picker -->
                    <div class="space-y-3">
                        <Label class="text-xs font-bold text-foreground uppercase tracking-wider">{{ t("tags.color_label") }}</Label>
                        <div class="flex flex-wrap gap-2">
                            <button
                                v-for="preset in colorPresets"
                                :key="preset.name"
                                type="button"
                                @click="newTagColor = preset.value || undefined"
                                class="w-8 h-8 rounded-full border flex items-center justify-center transition-all duration-200 hover:scale-110 cursor-pointer"
                                :class="[
                                    newTagColor === (preset.value ?? undefined)
                                        ? 'ring-2 ring-offset-2 ring-offset-background ring-primary border-transparent'
                                        : 'border-border',
                                ]"
                                :style="{ backgroundColor: preset.value || '#f4f4f5' }"
                                :title="preset.name"
                            >
                                <span v-if="preset.value === null" class="text-xs text-muted-foreground">∅</span>
                                <Check v-else-if="newTagColor === (preset.value ?? undefined)" class="w-3.5 h-3.5 text-white" />
                            </button>
                        </div>
                        <div class="flex gap-2 items-center mt-2">
                            <div class="relative flex-1">
                                <Input
                                    v-model="newTagColor"
                                    type="text"
                                    :placeholder="t('tags.color_placeholder')"
                                    class="h-9.5 pl-3 pr-2 text-base md:text-xs font-mono bg-muted/50 border-border rounded-lg placeholder:text-muted-foreground text-foreground"
                                    :disabled="isCreating"
                                    @input="handleNewColorInput"
                                />
                            </div>
                            <div
                                v-if="newTagColor"
                                class="w-8 h-8 rounded-full border shadow-sm shrink-0"
                                :style="{ backgroundColor: newTagColor }"
                            ></div>
                        </div>
                    </div>

                    <DialogFooter class="pt-3 flex gap-2">
                        <Button
                            type="button"
                            variant="outline"
                            :disabled="isCreating"
                            @click="isCreateOpen = false"
                            class="rounded-lg cursor-pointer h-9.5 text-xs font-semibold"
                        >
                            {{ t("tags.cancel") }}
                        </Button>
                        <Button
                            type="submit"
                            class="rounded-lg cursor-pointer h-9.5 text-xs font-bold px-4 transition-colors"
                            :disabled="!newTagName.trim() || isCreating"
                        >
                            <Loader2 v-if="isCreating" class="animate-spin mr-1.5 w-3.5 h-3.5" />
                            {{ t("tags.create_btn") }}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>

        <!-- Reusable Confirmation Dialog replacing native confirm() -->
        <Dialog v-model:open="confirmModal.open">
            <DialogContent class="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{{ confirmModal.title }}</DialogTitle>
                    <DialogDescription class="pt-1.5 text-xs sm:text-sm text-muted-foreground">
                        {{ confirmModal.description }}
                    </DialogDescription>
                </DialogHeader>
                <DialogFooter class="flex sm:justify-end gap-2 pt-2">
                    <Button variant="outline" size="sm" @click="confirmModal.open = false">
                        {{ t("tags.cancel") }}
                    </Button>
                    <Button :variant="confirmModal.variant" size="sm" @click="handleExecuteConfirm">
                        {{ confirmModal.confirmText }}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    </div>
</template>

<style scoped>
.animate-fade-in {
    animation: fadeIn 0.15s ease-out forwards;
}

.animate-slide-up {
    animation: slideUp 0.25s cubic-bezier(0.16, 1, 0.3, 1) forwards;
}

@keyframes fadeIn {
    from {
        opacity: 0;
        transform: translateY(2px);
    }
    to {
        opacity: 1;
        transform: translateY(0);
    }
}

@keyframes slideUp {
    from {
        opacity: 0;
        transform: translate(-50%, 12px);
    }
    to {
        opacity: 1;
        transform: translate(-50%, 0);
    }
}

/* Side-panel transitions */
.side-panel-enter-active,
.side-panel-leave-active {
    transition:
        transform 0.25s cubic-bezier(0.16, 1, 0.3, 1),
        opacity 0.25s ease;
}
.side-panel-enter-from,
.side-panel-leave-to {
    transform: translateX(100%);
    opacity: 0;
}
.side-panel-enter-to,
.side-panel-leave-from {
    transform: translateX(0);
    opacity: 1;
}
</style>
