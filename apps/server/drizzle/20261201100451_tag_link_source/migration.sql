-- Existing links: a post's link is the scraper's when the post's last import listed the tag (post.tags, normalized like
-- normalizeTagName), otherwise the user's. Media keep no list of imported tags, so their links count as the scraper's.
ALTER TABLE "media_tag" ADD COLUMN "source" "tag_source" NOT NULL DEFAULT 'SCRAPER';--> statement-breakpoint
ALTER TABLE "media_tag" ALTER COLUMN "source" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "post_tag" ADD COLUMN "source" "tag_source" NOT NULL DEFAULT 'USER';--> statement-breakpoint
UPDATE "post_tag" SET "source" = 'SCRAPER'
FROM "post", "tag"
WHERE "post"."id" = "post_tag"."post_id" AND "tag"."id" = "post_tag"."tag_id" AND jsonb_typeof("post"."tags") = 'array'
    AND EXISTS (
        SELECT 1 FROM jsonb_array_elements_text("post"."tags") AS "raw"("name")
        WHERE lower(regexp_replace("raw"."name", '^[[:space:]#]+|[[:space:]]+$', '', 'g')) = "tag"."normalized_name"
    );--> statement-breakpoint
ALTER TABLE "post_tag" ALTER COLUMN "source" DROP DEFAULT;
