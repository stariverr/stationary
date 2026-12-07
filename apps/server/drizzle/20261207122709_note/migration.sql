CREATE TABLE "note" (
	"id" uuid PRIMARY KEY,
	"target_type" "entity_type" NOT NULL,
	"target_id" uuid NOT NULL,
	"body" text NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"create_time" timestamptz DEFAULT now() NOT NULL,
	"update_time" timestamptz DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "note_target_idx" ON "note" ("target_type","target_id","create_time");