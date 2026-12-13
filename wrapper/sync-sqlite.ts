import type { DatabaseSync } from "node:sqlite";

import { isRecord } from "./internal/is-record.js";
import { validateBatch, validateSnapshot } from "./internal/sync-storage.js";
import type { SyncRecord, SyncStorage } from "./sync.js";

const schema = `
    CREATE TABLE IF NOT EXISTS main.clockify_sync_revisions (
        workspace_id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991)
    ) STRICT, WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS main.clockify_sync_records (
        workspace_id TEXT NOT NULL REFERENCES clockify_sync_revisions(workspace_id),
        kind TEXT NOT NULL,
        id TEXT NOT NULL,
        data TEXT NOT NULL CHECK (json_valid(data) AND json_type(data) = 'object'),
        PRIMARY KEY (workspace_id, kind, id)
    ) STRICT, WITHOUT ROWID;
`;

// A failed BEGIN (including a transaction owned by the caller) must never trigger our ROLLBACK.
// No transaction crosses an await. On a failed rollback the outcome is uncertain, so do not retry.
function transaction<T>(db: DatabaseSync, begin: "BEGIN" | "BEGIN IMMEDIATE", run: () => T): T {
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

// The low byte of an extended SQLite result code identifies its primary code (5 is SQLITE_BUSY).
async function retryBusy<T>(run: () => T): Promise<T> {
    for (let delay = 5; ; delay *= 2) {
        try {
            return run();
        } catch (error) {
            if (delay > 40 || !isRecord(error) || typeof error.errcode !== "number" || (error.errcode & 255) !== 5) throw error;
            await new Promise<void>((resolve) => setTimeout(resolve, delay));
        }
    }
}

/**
 * Store workspace snapshots in the supplied node:sqlite connection. The caller opens and closes
 * the database and controls its pragmas. Use this adapter outside any caller-owned transaction.
 */
export function createSQLiteAdapter(database: DatabaseSync): SyncStorage {
    transaction(database, "BEGIN", () => { database.exec(schema); });
    const read = database.prepare("SELECT revision FROM main.clockify_sync_revisions WHERE workspace_id = ?");
    const list = database.prepare("SELECT kind, id, data FROM main.clockify_sync_records WHERE workspace_id = ? ORDER BY kind, id");
    const initialize = database.prepare(`
        INSERT INTO main.clockify_sync_revisions (workspace_id, revision) VALUES (?, 1)
        ON CONFLICT (workspace_id) DO NOTHING`);
    const advance = database.prepare(`
        UPDATE main.clockify_sync_revisions SET revision = revision + 1 WHERE workspace_id = ? AND revision = ?`);
    const remove = database.prepare("DELETE FROM main.clockify_sync_records WHERE workspace_id = ? AND kind = ? AND id = ?");
    const upsert = database.prepare(`
        INSERT INTO main.clockify_sync_records (workspace_id, kind, id, data) VALUES (?, ?, ?, ?)
        ON CONFLICT (workspace_id, kind, id) DO UPDATE SET data = excluded.data`);

    return {
        async load(workspaceId) {
            validateSnapshot(workspaceId, { revision: 0, records: [] });
            // Copy the two result sets under one read transaction, then release the lock before parsing.
            const { revision, rows } = await retryBusy(() => transaction(database, "BEGIN", () => ({
                revision: Number(read.get(workspaceId)?.revision ?? 0),
                rows: list.all(workspaceId),
            })));
            const records = rows.map((row): SyncRecord => {
                if (typeof row.id !== "string" || typeof row.data !== "string") throw new TypeError("Invalid SQLite sync record.");
                return { kind: row.kind as SyncRecord["kind"], id: row.id, data: JSON.parse(row.data) as SyncRecord["data"] };
            });
            return validateSnapshot(workspaceId, { revision, records });
        },
        async commit(workspaceId, expectedRevision, batch) {
            const { removals, upserts } = validateBatch(workspaceId, expectedRevision, batch);
            return retryBusy(() => transaction(database, "BEGIN IMMEDIATE", () => {
                const claim = expectedRevision === 0 ? initialize.run(workspaceId) : advance.run(workspaceId, expectedRevision);
                if (Number(claim.changes) === 0) return false;
                for (const { kind, id } of removals) remove.run(workspaceId, kind, id);
                for (const { kind, id, data } of upserts) upsert.run(workspaceId, kind, id, JSON.stringify(data));
                return true;
            }));
        },
    };
}
