CREATE TABLE "post_cover" (
	"id" uuid PRIMARY KEY,
	"library_id" uuid NOT NULL,
	"post_id" uuid NOT NULL,
	"eid" text NOT NULL,
	"source_urls" text[] NOT NULL,
	"copy_file_id" uuid,
	"file_id" uuid,
	"width" integer,
	"height" integer,
	"status" "sync_status" NOT NULL,
	"last_error" text,
	"error_kind" "source_error_kind",
	"error_source_urls" text[],
	"create_time" timestamptz DEFAULT now() NOT NULL,
	"update_time" timestamptz DEFAULT now() NOT NULL,
	CONSTRAINT "post_cover_eid_valid" CHECK ("eid" ~ '^[A-Za-z0-9._~-]+$'),
	CONSTRAINT "post_cover_file_when_completed" CHECK (("status" = 'COMPLETED') = ("file_id" IS NOT NULL)),
	CONSTRAINT "post_cover_no_copy_when_completed" CHECK ("status" <> 'COMPLETED' OR "copy_file_id" IS NULL),
	CONSTRAINT "post_cover_size_pair" CHECK (("width" IS NULL) = ("height" IS NULL)),
	CONSTRAINT "post_cover_source_urls_not_empty" CHECK (cardinality("source_urls") > 0),
	CONSTRAINT "post_cover_error_kind_pair" CHECK (("last_error" IS NULL) = ("error_kind" IS NULL)),
	CONSTRAINT "post_cover_error_on_current_source" CHECK ("error_source_urls" IS NOT DISTINCT FROM (CASE WHEN "last_error" IS NULL THEN NULL ELSE "source_urls" END)),
	CONSTRAINT "post_cover_error_when_failed" CHECK ("status" <> 'FAILED' OR "last_error" IS NOT NULL),
	CONSTRAINT "post_cover_no_error_when_completed" CHECK ("status" <> 'COMPLETED' OR "last_error" IS NULL)
);
--> statement-breakpoint
CREATE TABLE "post_cover_preview" (
	"id" uuid PRIMARY KEY,
	"post_cover_id" uuid NOT NULL,
	"size" "preview_size" NOT NULL,
	"source_file_id" uuid NOT NULL,
	"recipe_version" integer NOT NULL,
	"file_id" uuid,
	"width" integer,
	"height" integer,
	"last_error" text,
	"create_time" timestamptz DEFAULT now() NOT NULL,
	"update_time" timestamptz DEFAULT now() NOT NULL,
	CONSTRAINT "post_cover_preview_result_or_failure" CHECK (("file_id" IS NOT NULL) <> ("last_error" IS NOT NULL)),
	CONSTRAINT "post_cover_preview_size_with_file" CHECK (("file_id" IS NULL) = ("width" IS NULL) AND ("file_id" IS NULL) = ("height" IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "post_cover_post_unique" ON "post_cover" ("post_id");--> statement-breakpoint
CREATE INDEX "post_cover_needs_download_idx" ON "post_cover" ("post_id") WHERE ("source_urls" IS NOT NULL OR "copy_file_id" IS NOT NULL) AND "status" IN ('PENDING', 'IN_PROGRESS');--> statement-breakpoint
CREATE INDEX "post_cover_failed_idx" ON "post_cover" ("post_id") WHERE ("source_urls" IS NOT NULL OR "copy_file_id" IS NOT NULL) AND "status" = 'FAILED';--> statement-breakpoint
CREATE UNIQUE INDEX "post_cover_preview_cover_size_unique" ON "post_cover_preview" ("post_cover_id","size");--> statement-breakpoint
CREATE INDEX "post_cover_preview_failed_idx" ON "post_cover_preview" ("post_cover_id") WHERE "last_error" IS NOT NULL;