import { computed, toValue, type MaybeRefOrGetter } from "vue";
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import * as v from "valibot";
import { apiResponseSchema, ensureData, ensureSuccess, useApiClient } from "@/composables/useApi";
import { noteKeys } from "./keys";

/** Where a note hangs: a post or a media item, media outside a post included. */
export type NoteTarget = { type: "post" | "media"; id: string };

const NoteAuthorSchema = v.nullable(v.object({ id: v.string(), name: v.string() }));

export const NoteSchema = v.object({
    id: v.string(),
    body: v.string(),
    /** Null once the writer's account is deleted; the note stays. */
    created_by: NoteAuthorSchema,
    updated_by: NoteAuthorSchema,
    create_time: v.string(),
    update_time: v.string(),
});
export type Note = v.InferOutput<typeof NoteSchema>;

const NoteListResponseSchema = apiResponseSchema(v.object({ list: v.array(NoteSchema) }));
const NoteResponseSchema = apiResponseSchema(NoteSchema);
const EmptyResponseSchema = apiResponseSchema(v.null());

const NOTES_STALE_TIME = 60 * 1000;

const notesPath = ({ type, id }: NoteTarget) => `/${type}/${id}/notes`;

/** The item's notes, oldest first. */
export function useNotesQuery(target: MaybeRefOrGetter<NoteTarget | null>) {
    const api = useApiClient();
    return useQuery({
        queryKey: computed(() => {
            const value = toValue(target);
            return noteKeys.list(value?.type ?? "post", value?.id ?? null);
        }),
        enabled: computed(() => !!toValue(target)),
        staleTime: NOTES_STALE_TIME,
        queryFn: async () => {
            const value = toValue(target);
            if (!value) throw new Error("A note target is required");
            const res = await api(notesPath(value), { schema: NoteListResponseSchema });
            return ensureData(res, "Failed to load the notes").list;
        },
    });
}

/** Adds, edits and deletes the item's notes, keeping its cached list in step with the server's answer. */
export function useNoteMutations(target: MaybeRefOrGetter<NoteTarget | null>) {
    const api = useApiClient();
    const queryClient = useQueryClient();

    const current = () => {
        const value = toValue(target);
        if (!value) throw new Error("A note target is required");
        return value;
    };
    const setList = (value: NoteTarget, update: (list: Note[]) => Note[]) =>
        queryClient.setQueryData<Note[]>(noteKeys.list(value.type, value.id), (old) => update(old ?? []));
    // A failure may mean the list changed elsewhere; the server's copy wins.
    const refetch = () => {
        const value = toValue(target);
        if (value) void queryClient.invalidateQueries({ queryKey: noteKeys.list(value.type, value.id) });
    };

    const create = useMutation({
        mutationFn: async (body: string) => {
            const value = current();
            const res = await api(notesPath(value), { method: "POST", body: { body }, schema: NoteResponseSchema });
            return { value, note: ensureData(res, "Failed to save the note") };
        },
        onSuccess: ({ value, note }) => setList(value, (list) => [...list, note]),
        onError: refetch,
    });

    const update = useMutation({
        mutationFn: async ({ id, body }: { id: string; body: string }) => {
            const value = current();
            const res = await api(`${notesPath(value)}/${id}`, { method: "POST", body: { body }, schema: NoteResponseSchema });
            return { value, note: ensureData(res, "Failed to save the note") };
        },
        onSuccess: ({ value, note }) => setList(value, (list) => list.map((item) => (item.id === note.id ? note : item))),
        onError: refetch,
    });

    const remove = useMutation({
        mutationFn: async (id: string) => {
            const value = current();
            const res = await api(`${notesPath(value)}/${id}/delete`, { method: "POST", schema: EmptyResponseSchema });
            ensureSuccess(res, "Failed to delete the note");
            return { value, id };
        },
        onSuccess: ({ value, id }) => setList(value, (list) => list.filter((item) => item.id !== id)),
        onError: refetch,
    });

    return { create, update, remove };
}
