ALTER TABLE "media_cover" DROP CONSTRAINT "media_cover_source_or_file";--> statement-breakpoint
ALTER TABLE "media_original" DROP CONSTRAINT "media_original_source_or_file";--> statement-breakpoint
ALTER TABLE "media_caption" ADD COLUMN "copy_file_id" uuid;--> statement-breakpoint
ALTER TABLE "media_cover" ADD COLUMN "copy_file_id" uuid;--> statement-breakpoint
ALTER TABLE "media_original" ADD COLUMN "copy_file_id" uuid;--> statement-breakpoint
ALTER TABLE "media_caption" ADD CONSTRAINT "media_caption_copy_file_only" CHECK ("origin" = 'FILE' OR "copy_file_id" IS NULL);--> statement-breakpoint
ALTER TABLE "media_caption" ADD CONSTRAINT "media_caption_no_copy_when_completed" CHECK ("status" <> 'COMPLETED' OR "copy_file_id" IS NULL);--> statement-breakpoint
ALTER TABLE "media_cover" ADD CONSTRAINT "media_cover_has_source" CHECK ("source_urls" IS NOT NULL OR "file_id" IS NOT NULL OR "copy_file_id" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "media_cover" ADD CONSTRAINT "media_cover_no_copy_when_completed" CHECK ("status" <> 'COMPLETED' OR "copy_file_id" IS NULL);--> statement-breakpoint
ALTER TABLE "media_original" ADD CONSTRAINT "media_original_has_source" CHECK ("source_urls" IS NOT NULL OR "file_id" IS NOT NULL OR "copy_file_id" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "media_original" ADD CONSTRAINT "media_original_no_copy_when_completed" CHECK ("status" <> 'COMPLETED' OR "copy_file_id" IS NULL);