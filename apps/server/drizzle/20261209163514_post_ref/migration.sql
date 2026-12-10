CREATE TYPE "post_ref_kind" AS ENUM('QUOTE', 'REPLY', 'REPLY_ROOT', 'ANSWER_OF');--> statement-breakpoint
CREATE TABLE "post_ref" (
	"id" uuid PRIMARY KEY,
	"library_id" uuid NOT NULL,
	"post_id" uuid NOT NULL,
	"kind" "post_ref_kind" NOT NULL,
	"target_source" "post_source" NOT NULL,
	"target_eid" text NOT NULL,
	"target_url" text,
	"create_time" timestamptz DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "post" ADD COLUMN "is_context" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "post_ref_post_kind_target_unique" ON "post_ref" ("post_id","kind","target_source","target_eid");--> statement-breakpoint
CREATE INDEX "post_ref_library_target_kind_idx" ON "post_ref" ("library_id","target_source","target_eid","kind");