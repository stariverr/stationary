import { reportSources } from "@/features/ingest/download-kinds";
import type { DbClient } from "@/global/db";
import { requeue } from "@/infra/queue/changes";
import { Priority } from "@/infra/queue/policy";
import type { Owners } from "./composition";
import { reportPreviews } from "./preview-kinds";

/**
 * Owners restored from the recycle bin re-enter the pipelines, which skip what is in the trash: the rows of every kind
 * they own reach the pipelines through subjectsOf. Source rows still waiting for a download are reported again,
 * previews are reconciled against their current source, and AI results are checked against the media's current data.
 * Restoring is a user action, so all of it goes at `Priority.CHANGE`.
 */
export async function markRestored(client: DbClient, owners: Owners): Promise<void> {
    await reportSources(client, owners, Priority.CHANGE);
    await reportPreviews(client, owners, Priority.CHANGE);
    await requeue(client, ["ai.index", "ai.text"], "media", owners.mediaIds ?? []);
}
