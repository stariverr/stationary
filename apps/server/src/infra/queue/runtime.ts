import { startDailyCleanup, stopDailyCleanup } from "@/features/cleanup/daily-cleanup";
import { pipelineHandlers } from "@/infra/queue/handlers";
import { QueueWorker } from "@/infra/queue/worker";

export interface WorkerRuntime {
    stop: () => Promise<void>;
}

/**
 * Starts the background reconcile queue worker and the daily cleanup schedule.
 * Shared by the unified server (`SERVER_ROLE=all`) and the standalone worker entrypoint.
 */
export function startWorkerRuntime(onTooManyStuckRuns: () => void): WorkerRuntime {
    const queueWorker = new QueueWorker(pipelineHandlers, {
        onTooManyStuckRuns,
    });
    queueWorker.start();
    startDailyCleanup();

    return {
        stop: async () => {
            stopDailyCleanup();
            await queueWorker.drain();
        },
    };
}
