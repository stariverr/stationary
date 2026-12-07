<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from "vue";
import { Edit3, Loader2, NotebookPen, Trash2 } from "@lucide/vue";
import { toast } from "vue-sonner";
import { apiErrorMessage } from "@/composables/useApi";
import { useServerPrefetch } from "@/composables/useServerPrefetch";
import { useNoteMutations, useNotesQuery, type Note, type NoteTarget } from "@/queries/notes";
import LocalTime from "@/components/LocalTime.vue";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";

/**
 * The notes of one post or media item, oldest first, with their writer and time, and a box to add one
 * (docs/content_model.zh-Hans.md, 5.5; DESIGN.md, Interactions). Anyone who can edit the item edits or deletes any note.
 */
const props = defineProps<{ target: NoteTarget }>();
const headingId = useId();
const editFieldId = useId();
const editCountId = useId();
const draftCountId = useId();

/** The server's limit too (`NOTE_MAX_LENGTH`, docs/content_model.zh-Hans.md, 5.5). */
const MAX_LENGTH = 2_000;

const { t, n } = useI18n();
const notesQuery = useNotesQuery(() => props.target);
useServerPrefetch(notesQuery);
const notes = computed(() => notesQuery.data.value ?? []);
const { create, update, remove } = useNoteMutations(() => props.target);

const draft = ref("");
const editingId = ref<string | null>(null);
const editBody = ref("");
const pendingDelete = ref<Note | null>(null);

watch(
    () => `${props.target.type}:${props.target.id}`,
    () => {
        draft.value = "";
        editingId.value = null;
        pendingDelete.value = null;
    },
);

const failed = (key: string, error: unknown) =>
    toast.error(t(key), { description: apiErrorMessage(error, t("common.load_error.hint")) });

const add = async () => {
    const body = draft.value.trim();
    if (!body || create.isPending.value) return;
    try {
        await create.mutateAsync(body);
        draft.value = "";
    } catch (error) {
        failed("note.save_failed", error);
    }
};

const startEditing = async (note: Note) => {
    editingId.value = note.id;
    editBody.value = note.body;
    await nextTick();
    document.getElementById(editFieldId)?.focus();
};

const saveEdit = async () => {
    const id = editingId.value;
    const body = editBody.value.trim();
    if (!id || !body || update.isPending.value) return;
    // Saving the same text would only mark the note edited.
    if (body === notes.value.find((note) => note.id === id)?.body) {
        editingId.value = null;
        return;
    }
    try {
        await update.mutateAsync({ id, body });
        editingId.value = null;
    } catch (error) {
        failed("note.save_failed", error);
    }
};

const confirmDelete = async () => {
    const note = pendingDelete.value;
    if (!note) return;
    try {
        await remove.mutateAsync(note.id);
        pendingDelete.value = null;
    } catch (error) {
        failed("note.delete_failed", error);
    }
};

/** ⌘/Ctrl+Enter submits the box it is typed in. */
const onSubmitKey = (event: KeyboardEvent, submit: () => void) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        submit();
    }
};

/** "12 / 2,000", turning to the warning color close to the limit. */
const charCount = (text: string) => t("note.char_count", { count: n(text.length), max: n(MAX_LENGTH) });
const nearLimit = (text: string) => text.length >= MAX_LENGTH * 0.9;

const authorName = (author: Note["created_by"]) => author?.name ?? t("note.deleted_user");
const wasEdited = (note: Note) => note.update_time !== note.create_time;
</script>

<template>
    <section class="space-y-3" :aria-labelledby="headingId">
        <h3 :id="headingId" class="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <NotebookPen class="size-3.5" aria-hidden="true" />
            {{ t("note.label") }}
            <span
                v-if="notes.length"
                class="rounded-full bg-muted px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-foreground/80"
            >
                {{ notes.length }}
            </span>
        </h3>
        <div v-if="notesQuery.isLoading.value" role="status" :aria-label="t('common.loading')" class="space-y-3">
            <div v-for="row in 2" :key="row" class="space-y-2 animate-pulse motion-reduce:animate-none">
                <div class="h-3 w-32 rounded bg-muted" />
                <div class="h-3.5 w-full rounded bg-muted" />
            </div>
        </div>
        <LoadError v-else-if="notesQuery.isError.value" :message="t('common.load_error.hint')" @retry="notesQuery.refetch()" />
        <p v-else-if="notes.length === 0" class="text-xs text-muted-foreground">{{ t("note.empty") }}</p>

        <ol v-else class="divide-y divide-border border-y border-border">
            <li v-for="note in notes" :key="note.id" class="group/note space-y-1.5 py-3">
                <div class="flex items-center justify-between gap-2">
                    <p class="min-w-0 truncate text-xs text-muted-foreground">
                        <span class="font-medium text-foreground">{{ authorName(note.created_by) }}</span>
                        <span aria-hidden="true"> · </span>
                        <LocalTime :value="note.create_time" />
                        <template v-if="wasEdited(note)">
                            <span aria-hidden="true"> · </span>
                            <span :title="t('note.edited_by', { name: authorName(note.updated_by) })">{{ t("note.edited") }}</span>
                        </template>
                    </p>
                    <div
                        v-if="editingId !== note.id"
                        class="flex shrink-0 items-center opacity-100 transition-opacity md:opacity-0 md:group-hover/note:opacity-100 md:group-focus-within/note:opacity-100"
                    >
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            class="text-muted-foreground hover:text-foreground"
                            :title="t('note.edit')"
                            :aria-label="t('note.edit')"
                            @click="startEditing(note)"
                        >
                            <Edit3 class="size-4" />
                        </Button>
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            class="text-muted-foreground hover:text-destructive"
                            :title="t('note.delete')"
                            :aria-label="t('note.delete')"
                            @click="pendingDelete = note"
                        >
                            <Trash2 class="size-4" />
                        </Button>
                    </div>
                </div>

                <form v-if="editingId === note.id" class="space-y-2" @submit.prevent="saveEdit">
                    <Textarea
                        :id="editFieldId"
                        v-model="editBody"
                        :maxlength="MAX_LENGTH"
                        :aria-label="t('note.edit')"
                        :aria-describedby="editCountId"
                        class="max-h-80 text-sm"
                        @keydown="onSubmitKey($event, saveEdit)"
                        @keydown.esc.stop.prevent="editingId = null"
                    />
                    <div class="flex items-center justify-end gap-2">
                        <span
                            :id="editCountId"
                            class="mr-auto text-xs tabular-nums"
                            :class="nearLimit(editBody) ? 'text-warning' : 'text-muted-foreground'"
                        >
                            {{ charCount(editBody) }}
                        </span>
                        <Button type="button" variant="outline" size="sm" :disabled="update.isPending.value" @click="editingId = null">
                            {{ t("common.cancel") }}
                        </Button>
                        <Button type="submit" size="sm" :disabled="update.isPending.value || !editBody.trim()">
                            <Loader2 v-if="update.isPending.value" class="size-3.5 animate-spin" />
                            {{ t("common.save") }}
                        </Button>
                    </div>
                </form>
                <p v-else class="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">{{ note.body }}</p>
            </li>
        </ol>

        <form class="space-y-2" @submit.prevent="add">
            <Textarea
                v-model="draft"
                :maxlength="MAX_LENGTH"
                :placeholder="t('note.placeholder')"
                :aria-label="t('note.add')"
                :aria-describedby="draftCountId"
                class="max-h-80 text-sm"
                @keydown="onSubmitKey($event, add)"
            />
            <div class="flex items-center justify-between gap-2">
                <span
                    :id="draftCountId"
                    class="text-xs tabular-nums"
                    :class="nearLimit(draft) ? 'text-warning' : 'text-muted-foreground'"
                >
                    {{ charCount(draft) }}
                </span>
                <Button type="submit" size="sm" :disabled="create.isPending.value || !draft.trim()">
                    <Loader2 v-if="create.isPending.value" class="size-3.5 animate-spin" />
                    {{ t("note.add") }}
                </Button>
            </div>
        </form>

        <Dialog
            :open="!!pendingDelete"
            @update:open="
                (open) => {
                    if (!open) pendingDelete = null;
                }
            "
        >
            <DialogContent class="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{{ t("note.delete_confirm_title") }}</DialogTitle>
                    <DialogDescription>{{ t("note.delete_confirm_desc") }}</DialogDescription>
                </DialogHeader>
                <div class="flex items-center justify-end gap-2">
                    <Button variant="outline" size="sm" :disabled="remove.isPending.value" @click="pendingDelete = null">
                        {{ t("common.cancel") }}
                    </Button>
                    <Button variant="destructive" size="sm" :disabled="remove.isPending.value" @click="confirmDelete">
                        {{ t("note.delete") }}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    </section>
</template>
