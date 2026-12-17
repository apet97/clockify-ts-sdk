import type { DatabaseSync, StatementSync } from "node:sqlite";

import { isRecord } from "./is-record.js";

/**
 * Prepares one of our own reads to return safe integers as numbers and rows as objects, because each adapter stores
 * safe integer positions and reads columns by name. The connection's defaults stay unchanged. Older Node 22 releases
 * always return objects.
 */
export function prepareRead(db: DatabaseSync, sql: string): StatementSync {
    const statement = db.prepare(sql);
    statement.setReadBigInts(false);
    if (typeof statement.setReturnArrays === "function") statement.setReturnArrays(false);
    return statement;
}

/**
 * Runs `run` synchronously in one transaction, so no transaction crosses an await. A failed BEGIN (including a
 * transaction owned by the caller) never triggers our ROLLBACK. A failed rollback throws an AggregateError: the
 * outcome is uncertain, so do not retry it.
 */
export function transaction<T>(db: DatabaseSync, begin: "BEGIN" | "BEGIN IMMEDIATE", run: () => T): T {
    db.exec(begin);
    try {
        const result = run();
        db.exec("COMMIT");
        return result;
    } catch (error) {
        try {
            db.exec("ROLLBACK");
        } catch (rollback) {
            throw new AggregateError([error, rollback], "Failed to roll back SQLite sync transaction.", { cause: error });
        }
        throw error;
    }
}

/**
 * Retries `run` while it fails with SQLITE_BUSY. The low byte of an extended SQLite result code identifies its
 * primary code (5 is SQLITE_BUSY).
 */
export async function retryBusy<T>(run: () => T): Promise<T> {
    for (let delay = 5; ; delay *= 2) {
        try {
            return run();
        } catch (error) {
            if (delay > 40 || !isRecord(error) || typeof error.errcode !== "number" || (error.errcode & 255) !== 5) throw error;
            await new Promise<void>((resolve) => setTimeout(resolve, delay));
        }
    }
}
