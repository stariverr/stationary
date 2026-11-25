import { kv } from "@/global/kv";
import { shutdown, shutdownOnSignals } from "@/global/shutdown";
import { startWorkerRuntime } from "@/infra/queue/runtime";

process.on("unhandledRejection", (reason) => {
    console.error("[Worker] Unhandled rejection:", reason);
});

console.log("[Worker] Starting standalone queue worker...");
await kv.connect();

const worker = startWorkerRuntime(() => void shutdown("too many stuck runs", 1));
shutdownOnSignals("Worker", { worker });
