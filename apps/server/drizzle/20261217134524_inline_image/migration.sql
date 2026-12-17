CREATE TYPE "inline_image_preview_size" AS ENUM('READING');--> statement-breakpoint
CREATE TYPE "post_format" AS ENUM('TEXT', 'MARKDOWN');--> statement-breakpoint
CREATE TYPE "post_kind" AS ENUM('POST', 'QUESTION', 'ANSWER', 'ARTICLE');--> statement-breakpoint
ALTER TYPE "post_source" ADD VALUE 'ZHIHU';--> statement-breakpoint
CREATE TABLE "inline_image" (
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
	CONSTRAINT "inline_image_eid_valid" CHECK ("eid" ~ '^[A-Za-z0-9._~-]+$'),
	CONSTRAINT "inline_image_file_when_completed" CHECK (("status" = 'COMPLETED') = ("file_id" IS NOT NULL)),
	CONSTRAINT "inline_image_no_copy_when_completed" CHECK ("status" <> 'COMPLETED' OR "copy_file_id" IS NULL),
	CONSTRAINT "inline_image_size_pair" CHECK (("width" IS NULL) = ("height" IS NULL)),
	CONSTRAINT "inline_image_source_urls_not_empty" CHECK (cardinality("source_urls") > 0),
	CONSTRAINT "inline_image_error_kind_pair" CHECK (("last_error" IS NULL) = ("error_kind" IS NULL)),
	CONSTRAINT "inline_image_error_on_current_source" CHECK ("error_source_urls" IS NOT DISTINCT FROM (CASE WHEN "last_error" IS NULL THEN NULL ELSE "source_urls" END)),
	CONSTRAINT "inline_image_error_when_failed" CHECK ("status" <> 'FAILED' OR "last_error" IS NOT NULL),
	CONSTRAINT "inline_image_no_error_when_completed" CHECK ("status" <> 'COMPLETED' OR "last_error" IS NULL)
);
--> statement-breakpoint
CREATE TABLE "inline_image_preview" (
	"id" uuid PRIMARY KEY,
	"inline_image_id" uuid NOT NULL,
	"size" "inline_image_preview_size" NOT NULL,
	"source_file_id" uuid NOT NULL,
	"recipe_version" integer NOT NULL,
	"file_id" uuid,
	"width" integer,
	"height" integer,
	"last_error" text,
	"create_time" timestamptz DEFAULT now() NOT NULL,
	"update_time" timestamptz DEFAULT now() NOT NULL,
	CONSTRAINT "inline_image_preview_result_or_failure" CHECK (("file_id" IS NOT NULL) <> ("last_error" IS NOT NULL)),
	CONSTRAINT "inline_image_preview_size_with_file" CHECK (("file_id" IS NULL) = ("width" IS NULL) AND ("file_id" IS NULL) = ("height" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "post" ADD COLUMN "kind" "post_kind" DEFAULT 'POST'::"post_kind" NOT NULL;--> statement-breakpoint
ALTER TABLE "post" ADD COLUMN "format" "post_format" DEFAULT 'TEXT'::"post_format" NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "inline_image_post_eid_unique" ON "inline_image" ("post_id","eid");--> statement-breakpoint
CREATE UNIQUE INDEX "inline_image_preview_image_size_unique" ON "inline_image_preview" ("inline_image_id","size");