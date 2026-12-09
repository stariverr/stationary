import { and, asc, eq, exists, ilike, inArray, isNull, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import * as v from "valibot";
import { DeleteStatus, EntityType, Media, Note, Post, User } from "@/db/schema";
import { markMediaMetaChanged, markPostMetaChanged } from "@/features/media/meta-changes";
import { db, type DbClient, type Transaction } from "@/global/db";
import { containsPattern } from "@/lib/utils/like";
import { toIsoTimestamp } from "@/lib/utils/time";

/** The most characters (UTF-16 code units, as the browser's `maxlength` counts) a note holds, surrounding whitespace aside. */
export const NOTE_MAX_LENGTH = 2_000;

/** A note is plain text; line breaks are kept, surrounding whitespace is not (docs/content_model.zh-Hans.md "5.5 备注"). */
export const NoteBodySchema = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(NOTE_MAX_LENGTH));

export class NoteTargetNotFoundError extends Error {
    constructor() {
        super("Not found or is in recycle bin");
        this.name = "NoteTargetNotFoundError";
    }
}

export class NoteNotFoundError extends Error {
    constructor() {
        super("Note not found");
        this.name = "NoteNotFoundError";
    }
}

const TARGET_TABLE = { [EntityType.POST]: Post, [EntityType.MEDIA]: Media } as const;

const ofTarget = (targetType: EntityType, targetId: string) => and(eq(Note.target_type, targetType), eq(Note.target_id, targetId));

/**
 * Locks the post or media item a note is written on, so the note cannot land on one that a concurrent transaction moves
 * to the trash or deletes for good: deleting clears the notes it can see, and one written after it would be left behind.
 */
async function lockTarget(tx: Transaction, targetType: EntityType, targetId: string) {
    const table = TARGET_TABLE[targetType];
    const [target] = await tx
        .select({ id: table.id })
        .from(table)
        .where(and(eq(table.id, targetId), eq(table.delete_status, DeleteStatus.ACTIVE), isNull(table.recycle_time)))
        .for("share")
        .limit(1);
    if (!target) throw new NoteTargetNotFoundError();
}

/** Notes are searched as the text of their item, so a change rebuilds the search documents that hold it. */
async function markSearchTextChanged(client: DbClient, targetType: EntityType, targetId: string) {
    if (targetType === EntityType.POST) await markPostMetaChanged(client, [targetId]);
    else await markMediaMetaChanged(client, [targetId]);
}

const creator = alias(User, "note_creator");
const updater = alias(User, "note_updater");

async function selectNotes(client: DbClient, where: SQL | undefined) {
    const rows = await client
        .select({
            id: Note.id,
            body: Note.body,
            created_by: Note.created_by,
            created_by_name: creator.name,
            updated_by: Note.updated_by,
            updated_by_name: updater.name,
            create_time: Note.create_time,
            update_time: Note.update_time,
        })
        .from(Note)
        .leftJoin(creator, eq(creator.id, Note.created_by))
        .leftJoin(updater, eq(updater.id, Note.updated_by))
        .where(where)
        .orderBy(asc(Note.create_time), asc(Note.id));
    return rows.map((row) => ({
        id: row.id,
        body: row.body,
        created_by: row.created_by && row.created_by_name !== null ? { id: row.created_by, name: row.created_by_name } : null,
        updated_by: row.updated_by && row.updated_by_name !== null ? { id: row.updated_by, name: row.updated_by_name } : null,
        create_time: toIsoTimestamp(row.create_time)!,
        update_time: toIsoTimestamp(row.update_time)!,
    }));
}

export type NoteView = Awaited<ReturnType<typeof selectNotes>>[number];

/** The item's notes, oldest first. The caller has checked that the user can see the item. */
export async function listNotes(targetType: EntityType, targetId: string): Promise<NoteView[]> {
    return selectNotes(db, ofTarget(targetType, targetId));
}

/** Adds a note to an item. The caller has checked that the user can edit the item, as for its description or tags. */
export async function createNote(userId: string, targetType: EntityType, targetId: string, body: string): Promise<NoteView> {
    return db.transaction(async (tx) => {
        await lockTarget(tx, targetType, targetId);
        const [note] = await tx
            .insert(Note)
            .values({ target_type: targetType, target_id: targetId, body, created_by: userId, updated_by: userId })
            .returning({ id: Note.id });
        await markSearchTextChanged(tx, targetType, targetId);
        const [view] = await selectNotes(tx, eq(Note.id, note!.id));
        return view!;
    });
}

/** Rewrites any note of the item, not only the caller's own (5.5). */
export async function updateNote(
    userId: string,
    targetType: EntityType,
    targetId: string,
    noteId: string,
    body: string,
): Promise<NoteView> {
    return db.transaction(async (tx) => {
        await lockTarget(tx, targetType, targetId);
        const [note] = await tx
            .update(Note)
            .set({ body, updated_by: userId, update_time: sql`now()` })
            .where(and(eq(Note.id, noteId), ofTarget(targetType, targetId)))
            .returning({ id: Note.id });
        if (!note) throw new NoteNotFoundError();
        await markSearchTextChanged(tx, targetType, targetId);
        const [view] = await selectNotes(tx, eq(Note.id, note.id));
        return view!;
    });
}

export async function deleteNote(targetType: EntityType, targetId: string, noteId: string): Promise<void> {
    await db.transaction(async (tx) => {
        await lockTarget(tx, targetType, targetId);
        const [note] = await tx
            .delete(Note)
            .where(and(eq(Note.id, noteId), ofTarget(targetType, targetId)))
            .returning({ id: Note.id });
        if (!note) throw new NoteNotFoundError();
        await markSearchTextChanged(tx, targetType, targetId);
    });
}

/** Deletes the notes of items deleted for good, inside the transaction that deletes them. */
export async function deleteNotes(tx: Transaction, targetType: EntityType, targetIds: readonly string[]) {
    if (targetIds.length === 0) return;
    await tx.delete(Note).where(and(eq(Note.target_type, targetType), inArray(Note.target_id, [...targetIds])));
}

/** Note bodies of the given items, by item id, oldest first. */
export async function loadNoteBodies(targetType: EntityType, targetIds: readonly string[]): Promise<Map<string, string[]>> {
    const bodies = new Map<string, string[]>();
    if (targetIds.length === 0) return bodies;
    const rows = await db
        .select({ target_id: Note.target_id, body: Note.body })
        .from(Note)
        .where(and(eq(Note.target_type, targetType), inArray(Note.target_id, [...new Set(targetIds)])))
        .orderBy(asc(Note.create_time), asc(Note.id));
    for (const row of rows) {
        const list = bodies.get(row.target_id);
        if (list) list.push(row.body);
        else bodies.set(row.target_id, [row.body]);
    }
    return bodies;
}

/** List filter: the item behind `targetId` has a note containing `keyword`. */
export function noteKeywordFilter(targetType: EntityType, targetId: AnyColumn, keyword: string): SQL {
    return exists(
        db
            .select({ one: sql`1` })
            .from(Note)
            .where(and(eq(Note.target_type, targetType), eq(Note.target_id, targetId), ilike(Note.body, containsPattern(keyword)))),
    );
}
