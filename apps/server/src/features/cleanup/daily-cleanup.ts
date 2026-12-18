import { fillMissingExcerpts } from "@/features/post/post-body";
import { sweepOrphanPostImages } from "@/features/post/sweep-orphan-images";
import { sweepOrphanTags } from "@/features/tag/sweep-orphan-tags";
import { purgeExpiredFiles } from "@/features/trash/purge-expired-files";
import { getErrorMessage } from "@/lib/utils/error";

const CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000;

let cleanupInterval: ReturnType<typeof setInterval> | null = null;

// Logs a step's counts and its first failure; a step that throws does not stop the ones after it.
async function runStep(name: string, step: () => Promise<object>) {
    try {
        const result: { errors?: Array<{ error: string }> } = await step();
        const { errors = [], ...counts } = result;
        console.log(`[Cleanup] ${name}: ${JSON.stringify(counts)}`);
        if (errors.length > 0) {
            console.error(`[Cleanup] ${name} first failure: ${errors[0]!.error}`);
        }
    } catch (error) {
        console.error(`[Cleanup] ${name} failed: ${getErrorMessage(error)}`);
    }
}

/**
 * Every step is safe to run twice at once, so each replica runs the schedule without a lock:
 * a row another replica already deleted is simply not found again.
 */
async function runDailyCleanup(): Promise<void> {
    // Orphan rows go first: their files are soft deleted, for a later purge to remove.
    await runStep("Orphan post images", sweepOrphanPostImages);
    await runStep("Expired files", purgeExpiredFiles);
    await runStep("Orphan tags", sweepOrphanTags);
    // Posts written before `post.excerpt` existed; after the first run there are none, and the scan is an empty index.
    await runStep("Missing post excerpts", fillMissingExcerpts);
}

// Runs on start as well as daily: a restart resets the timer, so frequent deploys would otherwise starve the cleanup.
export function startDailyCleanup(): void {
    if (cleanupInterval) return;

    void runDailyCleanup();
    cleanupInterval = setInterval(() => void runDailyCleanup(), CLEANUP_INTERVAL_MS);
    cleanupInterval.unref?.();
}

export function stopDailyCleanup(): void {
    if (!cleanupInterval) return;
    clearInterval(cleanupInterval);
    cleanupInterval = null;
}
