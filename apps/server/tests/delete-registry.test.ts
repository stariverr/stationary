import { describe, expect, test } from "bun:test";
import { getTableColumns, getTableName } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import * as schema from "@/db/schema";
import { InlineImage, InlineImagePreview, Post, PostCover, PostCoverPreview } from "@/db/schema";
import { POST_IMAGES } from "@/features/post/post-images";
import { DELETE_REGISTRY, type Relation } from "@/infra/delete/registry";

// The anti-leak guard of docs/delete_engine.zh-Hans.md "2.3 防漏守卫（契约测试）".

const schemaTables: PgTable[] = Object.values(schema as Record<string, unknown>).filter(
    (value): value is PgTable => value instanceof PgTable,
);
const entryOf = (table: PgTable) => DELETE_REGISTRY.find((entry) => entry.table === table)!;
const parentsOf = (relation: Relation): readonly PgTable[] =>
    relation.kind === "cascade"
        ? relation.parents
        : relation.kind === "follows"
          ? [relation.owner]
          : relation.kind === "nullify"
            ? [relation.parent]
            : [];
const cascadesFrom = (relations: Readonly<Record<string, Relation>>, parent: PgTable) =>
    Object.values(relations).some((relation) => relation.kind === "cascade" && relation.parents.includes(parent));
const ownsFile = (relations: Readonly<Record<string, Relation>>) =>
    Object.values(relations).some((relation) => relation.kind === "owns_file");

describe("delete registry", () => {
    test("registers every table of the schema once", () => {
        const registered = DELETE_REGISTRY.map((entry) => getTableName(entry.table));
        expect(new Set(registered).size).toBe(registered.length);
        expect(registered.toSorted()).toEqual(schemaTables.map((table) => getTableName(table)).toSorted());
    });

    test("states a policy for every relation column of every table, and for nothing else", () => {
        for (const entry of DELETE_REGISTRY) {
            const relationColumns = Object.entries(getTableColumns(entry.table))
                .filter(([, column]) => column.name.endsWith("_id"))
                .map(([key]) => key);
            expect({ table: getTableName(entry.table), columns: Object.keys(entry.relations).toSorted() }).toEqual({
                table: getTableName(entry.table),
                columns: relationColumns.toSorted(),
            });
        }
    });

    test("names only registered tables as parents and owners", () => {
        const registered = new Set(DELETE_REGISTRY.map((entry) => entry.table));
        for (const entry of DELETE_REGISTRY) {
            for (const relation of Object.values(entry.relations)) {
                for (const parent of parentsOf(relation)) expect(registered.has(parent)).toBe(true);
            }
        }
    });

    test("every table of files a post owns is one of POST_IMAGES, which its lifecycles reach, with its previews", () => {
        const postImageTables = POST_IMAGES.map((images) => images.table);
        const ownedByPost = DELETE_REGISTRY.filter((entry) => cascadesFrom(entry.relations, Post) && ownsFile(entry.relations));
        expect(ownedByPost.map((entry) => entry.table).toSorted()).toEqual([...postImageTables].toSorted());

        for (const images of POST_IMAGES) {
            const ownedByImage = DELETE_REGISTRY.filter((entry) => cascadesFrom(entry.relations, images.table));
            expect(ownedByImage.map((entry) => entry.table)).toEqual([images.previewTable]);
        }
    });

    test("inline images, post covers and their previews follow their post", () => {
        for (const table of [InlineImage, PostCover]) {
            expect(entryOf(table).relations).toEqual({
                post_id: { kind: "cascade", parents: [Post] },
                library_id: { kind: "follows", owner: Post },
                file_id: { kind: "owns_file" },
                copy_file_id: { kind: "reads_file" },
            });
        }
        expect(entryOf(InlineImagePreview).relations).toEqual({
            inline_image_id: { kind: "cascade", parents: [InlineImage] },
            file_id: { kind: "owns_file" },
            source_file_id: { kind: "reads_file" },
        });
        expect(entryOf(PostCoverPreview).relations).toEqual({
            post_cover_id: { kind: "cascade", parents: [PostCover] },
            file_id: { kind: "owns_file" },
            source_file_id: { kind: "reads_file" },
        });
    });
});
