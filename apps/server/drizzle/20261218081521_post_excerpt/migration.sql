ALTER TABLE "post" ADD COLUMN "excerpt" text;--> statement-breakpoint
ALTER TABLE "post" ALTER COLUMN "description" SET DEFAULT '';--> statement-breakpoint
CREATE INDEX "post_excerpt_missing_idx" ON "post" ("id") WHERE "excerpt" IS NULL;