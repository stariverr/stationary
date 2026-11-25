import { app } from "@/app";
import { env } from "@/global/env";
import { kv } from "@/global/kv";
import { shutdown, shutdownOnSignals } from "@/global/shutdown";
import { startWorkerRuntime } from "@/infra/queue/runtime";

process.on("unhandledRejection", (reason) => {
    console.error("[Server] Unhandled rejection:", reason);
});

await kv.connect();

// The queue worker runs in this process unless it is HTTP-only (`SERVER_ROLE=api`).
const worker = env.SERVER_ROLE === "all" ? startWorkerRuntime(() => void shutdown("too many stuck runs", 1)) : undefined;
if (!worker) console.log("[Server] Running in API-only mode (SERVER_ROLE=api); background worker disabled.");

const server = Bun.serve({ port: env.PORT, hostname: "0.0.0.0", idleTimeout: 60, fetch: app.fetch });
console.log(`[Server] Listening on port ${server.port}`);

shutdownOnSignals("Server", { server, worker });
