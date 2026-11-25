DROP INDEX "post_source_eid_unique";--> statement-breakpoint
CREATE UNIQUE INDEX "post_library_source_eid_active_unique" ON "post" ("library_id","source","eid") WHERE "delete_status" = 'ACTIVE';