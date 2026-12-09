import { and, eq, exists, gte, inArray, isNull, sql, type AnyColumn, type SQL } from "drizzle-orm";
import * as v from "valibot";
import { DeleteStatus, EntityType, Media, Post, Rating } from "@/db/schema";
import { db, type Transaction } from "@/global/db";

/** A rating is a whole number of stars, 1 to 5 (docs/content_model.zh-Hans.md "5.4 评分"). */
export const RatingValueSchema = v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(5));

/** `min_rating` of a list query: keeps only items the caller rated at least this many stars. */
export const MinRatingQuerySchema = v.optional(
    v.pipe(
        v.unknown(),
        v.transform((val) => (val === "" || val === undefined ? undefined : Number(val))),
        v.optional(RatingValueSchema),
    ),
);

export class RatingTargetNotFoundError extends Error {
    constructor() {
        super("Not found or is in recycle bin");
        this.name = "RatingTargetNotFoundError";
    }
}

const TARGET_TABLE = { [EntityType.POST]: Post, [EntityType.MEDIA]: Media } as const;

/**
 * Sets the user's rating of a post or media item. The caller has checked that the user can reach it. The item is locked
 * here so a rating cannot land on one that a concurrent transaction moves to the trash or deletes for good: deleting
 * clears the ratings it can see, and one written after it would be left behind.
 */
export async function setRating(userId: string, targetType: EntityType, targetId: string, value: number) {
    const table = TARGET_TABLE[targetType];
    return db.transaction(async (tx) => {
        const [target] = await tx
            .select({ id: table.id })
            .from(table)
            .where(and(eq(table.id, targetId), eq(table.delete_status, DeleteStatus.ACTIVE), isNull(table.recycle_time)))
            .for("share")
            .limit(1);
        if (!target) {
            throw new RatingTargetNotFoundError();
        }

        await tx
            .insert(Rating)
            .values({ user_id: userId, target_type: targetType, target_id: targetId, value })
            .onConflictDoUpdate({
                target: [Rating.user_id, Rating.target_type, Rating.target_id],
                set: { value, update_time: sql`now()` },
            });
        return value;
    });
}

export async function clearRating(userId: string, targetType: EntityType, targetId: string) {
    await db.delete(Rating).where(and(eq(Rating.user_id, userId), eq(Rating.target_type, targetType), eq(Rating.target_id, targetId)));
}

/** The user's ratings of the given items, by item id; unrated items are absent. */
export async function loadRatings(userId: string, targetType: EntityType, targetIds: readonly string[]) {
    const ratings = new Map<string, number>();
    if (targetIds.length === 0) return ratings;

    const rows = await db
        .select({ target_id: Rating.target_id, value: Rating.value })
        .from(Rating)
        .where(and(eq(Rating.user_id, userId), eq(Rating.target_type, targetType), inArray(Rating.target_id, [...new Set(targetIds)])));
    for (const row of rows) {
        ratings.set(row.target_id, row.value);
    }
    return ratings;
}

/** Join predicate matching the caller's rating row for one post or media item. */
export function ratingJoinCondition(userId: string, targetType: EntityType, targetId: AnyColumn): SQL {
    return and(eq(Rating.user_id, userId), eq(Rating.target_type, targetType), eq(Rating.target_id, targetId))!;
}

/** Orders by the caller's rating, always placing unrated items after rated ones. */
export function ratingOrderBy(order: "asc" | "desc"): SQL {
    return order === "asc" ? sql`${Rating.value} ASC NULLS LAST` : sql`${Rating.value} DESC NULLS LAST`;
}

/** List filter: the item behind `targetId` carries a rating of at least `min` stars from the user. */
export function minRatingFilter(userId: string, targetType: EntityType, targetId: AnyColumn, min: number): SQL {
    return exists(
        db
            .select({ one: sql`1` })
            .from(Rating)
            .where(and(ratingJoinCondition(userId, targetType, targetId), gte(Rating.value, min))),
    );
}

/** Clears every user's ratings of items deleted for good, inside the transaction that deletes them. */
export async function deleteRatings(tx: Transaction, targetType: EntityType, targetIds: readonly string[]) {
    if (targetIds.length === 0) return;
    await tx.delete(Rating).where(and(eq(Rating.target_type, targetType), inArray(Rating.target_id, [...targetIds])));
}
