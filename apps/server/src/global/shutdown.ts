import type { Server } from "bun";
import { pool } from "@/global/db";
import { kv } from "@/global/kv";
import type { WorkerRuntime } from "@/infra/queue/runtime";

const parts: { label: string; server?: Server<undefined>; worker?: WorkerRuntime } = { label: "Process" };
let shuttingDown = false;

/**
 * Drains the process and exits: stops HTTP (in-flight requests finish), then the queue worker, then closes the
 * PostgreSQL pool and Redis. Later calls while it runs are ignored.
 */
export async function shutdown(reason: string, exitCode = 0): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[${parts.label}] Shutting down: ${reason}`);

    try {
        await parts.server?.stop();
        await parts.worker?.stop();
        await Promise.allSettled([pool.end(), kv.close()]);
        console.log(`[${parts.label}] Shutdown completed.`);
    } catch (err) {
        console.error(`[${parts.label}] Error during shutdown:`, err);
        exitCode ||= 1;
    } finally {
        process.exit(exitCode);
    }
}

/** Registers what `shutdown` drains and runs it on SIGTERM and SIGINT. */
export function shutdownOnSignals(label: string, drained: { server?: Server<undefined>; worker?: WorkerRuntime }): void {
    Object.assign(parts, { label }, drained);
    process.on("SIGTERM", () => void shutdown("SIGTERM"));
    process.on("SIGINT", () => void shutdown("SIGINT"));
}
