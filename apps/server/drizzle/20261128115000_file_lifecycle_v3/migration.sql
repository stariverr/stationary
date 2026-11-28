CREATE TYPE "file_status" AS ENUM('PENDING', 'UPLOADED', 'ACTIVE', 'DELETED', 'PURGING');--> statement-breakpoint
ALTER TABLE "file" RENAME COLUMN "delete_status" TO "status";--> statement-breakpoint
ALTER TABLE "file" ALTER COLUMN "status" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "file" ALTER COLUMN "status" SET DATA TYPE "file_status" USING "status"::text::"file_status";--> statement-breakpoint
ALTER TABLE "file" ALTER COLUMN "status" SET DEFAULT 'PENDING'::"file_status";--> statement-breakpoint
CREATE INDEX "file_status_idx" ON "file" ("status");--> statement-breakpoint
DROP INDEX "post_library_source_eid_active_unique";--> statement-breakpoint
DROP INDEX "media_post_source_eid_active_unique";--> statement-breakpoint
DROP INDEX "media_library_source_eid_independent_active_unique";--> statement-breakpoint
DROP INDEX "media_post_sort_unique";--> statement-breakpoint
ALTER TYPE "delete_status" RENAME TO "delete_status_old";--> statement-breakpoint
CREATE TYPE "delete_status" AS ENUM('ACTIVE', 'DELETED');--> statement-breakpoint
ALTER TABLE "author" ALTER COLUMN "delete_status" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "author" ALTER COLUMN "delete_status" SET DATA TYPE "delete_status" USING "delete_status"::text::"delete_status";--> statement-breakpoint
ALTER TABLE "author" ALTER COLUMN "delete_status" SET DEFAULT 'ACTIVE'::"delete_status";--> statement-breakpoint
ALTER TABLE "library" ALTER COLUMN "delete_status" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "library" ALTER COLUMN "delete_status" SET DATA TYPE "delete_status" USING "delete_status"::text::"delete_status";--> statement-breakpoint
ALTER TABLE "library" ALTER COLUMN "delete_status" SET DEFAULT 'ACTIVE'::"delete_status";--> statement-breakpoint
ALTER TABLE "post" ALTER COLUMN "delete_status" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "post" ALTER COLUMN "delete_status" SET DATA TYPE "delete_status" USING "delete_status"::text::"delete_status";--> statement-breakpoint
ALTER TABLE "post" ALTER COLUMN "delete_status" SET DEFAULT 'ACTIVE'::"delete_status";--> statement-breakpoint
ALTER TABLE "media" ALTER COLUMN "delete_status" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "media" ALTER COLUMN "delete_status" SET DATA TYPE "delete_status" USING "delete_status"::text::"delete_status";--> statement-breakpoint
ALTER TABLE "media" ALTER COLUMN "delete_status" SET DEFAULT 'ACTIVE'::"delete_status";--> statement-breakpoint
DROP TYPE "delete_status_old";--> statement-breakpoint
CREATE UNIQUE INDEX "post_library_source_eid_active_unique" ON "post" ("library_id","source","eid") WHERE "delete_status" = 'ACTIVE';--> statement-breakpoint
CREATE UNIQUE INDEX "media_post_source_eid_active_unique" ON "media" ("post_id","source","eid") WHERE "post_id" IS NOT NULL AND "delete_status" = 'ACTIVE';--> statement-breakpoint
CREATE UNIQUE INDEX "media_library_source_eid_independent_active_unique" ON "media" ("library_id","source","eid") WHERE "post_id" IS NULL AND "delete_status" = 'ACTIVE';--> statement-breakpoint
CREATE UNIQUE INDEX "media_post_sort_unique" ON "media" ("post_id","sort_order") WHERE delete_status = 'ACTIVE';--> statement-breakpoint
DELETE FROM "draft_file" WHERE "status" = 'PENDING';--> statement-breakpoint
ALTER TABLE "draft_file" ALTER COLUMN "status" DROP DEFAULT;--> statement-breakpoint
ALTER TYPE "draft_file_status" RENAME TO "draft_file_status_old";--> statement-breakpoint
CREATE TYPE "draft_file_status" AS ENUM('DRAFT', 'CONSUMED', 'DELETED');--> statement-breakpoint
ALTER TABLE "draft_file" ALTER COLUMN "status" SET DATA TYPE "draft_file_status" USING "status"::text::"draft_file_status";--> statement-breakpoint
ALTER TABLE "draft_file" ALTER COLUMN "status" SET DEFAULT 'DRAFT'::"draft_file_status";--> statement-breakpoint
DROP TYPE "draft_file_status_old";--> statement-breakpoint
ALTER TABLE "draft_file" DROP COLUMN "expire_time";--> statement-breakpoint
ALTER TABLE "draft_file" DROP COLUMN "consume_time";
