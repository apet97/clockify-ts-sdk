import type { DatabaseSync, StatementSync } from "node:sqlite";

import { isRecord } from "./is-record.js";

const SQLITE_BUSY = 5;
const PRIMARY_RESULT_CODE_MASK = 0xff;
const FIRST_BUSY_DELAY_MS = 5;
const LAST_BUSY_DELAY_MS = 40;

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

function isBusy(error: unknown): boolean {
    return isRecord(error) && typeof error.errcode === "number" && (error.errcode & PRIMARY_RESULT_CODE_MASK) === SQLITE_BUSY;
}

/**
 * Creates our tables and statements now. If another connection holds the file, the first use inside `retryBusy` does it, so two
 * workers can open a new file at the same time.
 */
export function prepareStore<T extends object>(setUp: () => T): () => T {
    let store: T | undefined;
    const prepared = () => store ??= setUp();
    try {
        prepared();
    } catch (error) {
        if (!isBusy(error)) throw error;
    }
    return prepared;
}

/** Retries `run` while the primary code of its extended SQLite result code is SQLITE_BUSY. */
export async function retryBusy<T>(run: () => T): Promise<T> {
    for (let delay = FIRST_BUSY_DELAY_MS; ; delay *= 2) {
        try {
            return run();
        } catch (error) {
            if (delay > LAST_BUSY_DELAY_MS || !isBusy(error)) throw error;
            await new Promise<void>((resolve) => setTimeout(resolve, delay));
        }
    }
}
