import { sql, type SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { PgColumn } from "drizzle-orm/pg-core";
import { env } from "@/global/env";
import { relations } from "@/db/schema/relations";
import { Pool } from "pg";

if (!env.DB_URL) {
    throw new Error("DB_URL is not set");
}

export const pool = new Pool({
    connectionString: env.DB_URL,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    max: env.DB_POOL_MAX,
    idleTimeoutMillis: env.DB_IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: 10_000,
    // Whatever hangs in the database would otherwise hold its connection, its locks and its caller forever.
    statement_timeout: env.DB_STATEMENT_TIMEOUT_MS,
    lock_timeout: 30_000,
    idle_in_transaction_session_timeout: 60_000,
    // Those need a server that answers; this one holds when it or the network does not.
    query_timeout: env.DB_STATEMENT_TIMEOUT_MS && env.DB_STATEMENT_TIMEOUT_MS + 10_000,
});

// 1. Prevent idle client disconnect errors from crashing the Bun process
pool.on("error", (err) => {
    console.warn(`[DB Pool] Idle client disconnected/error: ${err.message}`);
});

// 2. Prevent active/acquired client disconnect errors from crashing the Bun process
pool.on("connect", (client) => {
    client.on("error", (err) => {
        console.warn(`[DB Client] Connection error: ${err.message}`);
    });
});

export const db = drizzle({
    client: pool,
    relations,
});

export type DB = typeof db;
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type Transaction = Tx;
export type DbClient = DB | Tx;

/** `column = ANY(ids)` with the ids bound as one array, so a request is not limited to 65,535 bind parameters. */
export function isAnyOf(column: PgColumn, ids: readonly string[]): SQL {
    return sql`${column} = ANY(${sql.param([...ids])}::${sql.raw(column.getSQLType())}[])`;
}

/**
 * Thrown inside a transaction that cannot go on with the locks it holds, such as a writer that finds a row it locked
 * belongs to an owner it should have locked first (docs/job_queue.md "Owners and sync status"). The transaction rolls
 * back, and restartableTransaction runs it again from the start.
 */
export class RestartTransaction extends Error {}

/** How many times a transaction starts over before its RestartTransaction is let through. */
const TRANSACTION_ATTEMPTS = 3;

/**
 * Runs `write` in a transaction, starting over when it throws RestartTransaction. Every transaction whose writes may
 * throw it runs through here, so `write` must be safe to run again: it rolls back each time.
 */
export async function restartableTransaction<T>(write: (tx: Transaction) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
        try {
            return await db.transaction(write);
        } catch (error) {
            if (!(error instanceof RestartTransaction) || attempt >= TRANSACTION_ATTEMPTS) throw error;
        }
    }
}
