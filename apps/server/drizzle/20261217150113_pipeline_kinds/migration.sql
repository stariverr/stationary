DROP INDEX "media_library_failed_idx";--> statement-breakpoint
CREATE INDEX "media_caption_needs_download_idx" ON "media_caption" ("media_id") WHERE ("source_urls" IS NOT NULL OR "copy_file_id" IS NOT NULL) AND "status" IN ('PENDING', 'IN_PROGRESS');--> statement-breakpoint
CREATE INDEX "media_caption_failed_idx" ON "media_caption" ("media_id") WHERE ("source_urls" IS NOT NULL OR "copy_file_id" IS NOT NULL) AND "status" = 'FAILED';--> statement-breakpoint
CREATE INDEX "media_cover_needs_download_idx" ON "media_cover" ("media_id") WHERE ("source_urls" IS NOT NULL OR "copy_file_id" IS NOT NULL) AND "status" IN ('PENDING', 'IN_PROGRESS');--> statement-breakpoint
CREATE INDEX "media_cover_failed_idx" ON "media_cover" ("media_id") WHERE ("source_urls" IS NOT NULL OR "copy_file_id" IS NOT NULL) AND "status" = 'FAILED';--> statement-breakpoint
CREATE INDEX "media_original_needs_download_idx" ON "media_original" ("media_id") WHERE ("source_urls" IS NOT NULL OR "copy_file_id" IS NOT NULL) AND "status" IN ('PENDING', 'IN_PROGRESS');--> statement-breakpoint
CREATE INDEX "media_original_failed_idx" ON "media_original" ("media_id") WHERE ("source_urls" IS NOT NULL OR "copy_file_id" IS NOT NULL) AND "status" = 'FAILED';--> statement-breakpoint
-- Queue rows move to the per-kind queues (docs/job_queue.md "Subject kinds"). A download row named a media; it becomes
-- one row per source row of that media still waiting for a download, with the same priority, enqueue time and library.
-- A run that held an old row is gone with the old worker, so the new rows start unleased and available now.
INSERT INTO "job_queue" ("pipeline", "subject_id", "library_id", "priority", "enqueued_at", "available_at")
SELECT s."queue", s."id"::text, q."library_id", q."priority", q."enqueued_at",
    CASE WHEN q."lease_token" IS NULL THEN q."available_at" ELSE now() END
FROM "job_queue" q
JOIN (
    SELECT 'download:media_original' AS "queue", "id", "media_id" FROM "media_original"
    WHERE ("source_urls" IS NOT NULL OR "copy_file_id" IS NOT NULL) AND "status" IN ('PENDING', 'IN_PROGRESS')
    UNION ALL
    SELECT 'download:media_caption', "id", "media_id" FROM "media_caption"
    WHERE ("source_urls" IS NOT NULL OR "copy_file_id" IS NOT NULL) AND "status" IN ('PENDING', 'IN_PROGRESS')
    UNION ALL
    SELECT 'download:media_cover', "id", "media_id" FROM "media_cover"
    WHERE ("source_urls" IS NOT NULL OR "copy_file_id" IS NOT NULL) AND "status" IN ('PENDING', 'IN_PROGRESS')
) s ON s."media_id"::text = q."subject_id"
WHERE q."pipeline" = 'download'
ON CONFLICT ("pipeline", "subject_id") DO NOTHING;--> statement-breakpoint
-- A download scan paged through media ids; each kind's scan pages through its own rows, so it starts from the beginning.
INSERT INTO "job_queue" ("pipeline", "subject_id", "library_id", "priority", "enqueued_at", "available_at")
SELECT k."queue", q."subject_id", q."library_id", q."priority", q."enqueued_at",
    CASE WHEN q."lease_token" IS NULL THEN q."available_at" ELSE now() END
FROM "job_queue" q
CROSS JOIN (VALUES ('scan:download:media_original'), ('scan:download:media_caption'), ('scan:download:media_cover')) AS k("queue")
WHERE q."pipeline" = 'scan:download'
ON CONFLICT ("pipeline", "subject_id") DO NOTHING;--> statement-breakpoint
DELETE FROM "job_queue" WHERE "pipeline" IN ('download', 'scan:download');--> statement-breakpoint
-- Preview has one kind, media, so its rows and its scan keep their subjects and cursor under the new names.
UPDATE "job_queue"
SET "pipeline" = CASE "pipeline" WHEN 'preview' THEN 'preview:media' ELSE 'scan:preview:media' END,
    "lease_token" = NULL,
    "lease_expires_at" = NULL,
    "available_at" = CASE WHEN "lease_token" IS NULL THEN "available_at" ELSE now() END
WHERE "pipeline" IN ('preview', 'scan:preview');
