CREATE TABLE "rating" (
	"user_id" uuid,
	"target_type" "entity_type",
	"target_id" uuid,
	"value" smallint NOT NULL,
	"create_time" timestamptz DEFAULT now() NOT NULL,
	"update_time" timestamptz DEFAULT now() NOT NULL,
	CONSTRAINT "rating_pkey" PRIMARY KEY("user_id","target_type","target_id"),
	CONSTRAINT "rating_value_range" CHECK ("value" BETWEEN 1 AND 5)
);
--> statement-breakpoint
CREATE INDEX "rating_target_idx" ON "rating" ("target_type","target_id");