import type { DatabaseSync, StatementSync } from "node:sqlite";

import { prepareRead, prepareStore, retryBusy, transaction } from "./internal/sqlite-transaction.js";
import { scope, validateBatch, validateSnapshot } from "./internal/sync-storage.js";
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

const revisionOf = (read: StatementSync, workspaceId: string) => Number(read.get(workspaceId)?.revision ?? 0);

/**
 * Store workspace snapshots in the supplied node:sqlite connection. The caller opens and closes
 * the database and controls its pragmas. Use this adapter outside any caller-owned transaction.
 */
export function createSQLiteAdapter(database: DatabaseSync): SyncStorage {
    const store = prepareStore(() => {
        transaction(database, "BEGIN", () => { database.exec(schema); });
        return {
            read: prepareRead(database, "SELECT revision FROM main.clockify_sync_revisions WHERE workspace_id = ?"),
            list: prepareRead(database, "SELECT kind, id, data FROM main.clockify_sync_records WHERE workspace_id = ? ORDER BY kind, id"),
            initialize: database.prepare(`
                INSERT INTO main.clockify_sync_revisions (workspace_id, revision) VALUES (?, 1)
                ON CONFLICT (workspace_id) DO NOTHING`),
            advance: database.prepare(`
                UPDATE main.clockify_sync_revisions SET revision = revision + 1 WHERE workspace_id = ? AND revision = ?`),
            remove: database.prepare("DELETE FROM main.clockify_sync_records WHERE workspace_id = ? AND kind = ? AND id = ?"),
            upsert: database.prepare(`
                INSERT INTO main.clockify_sync_records (workspace_id, kind, id, data) VALUES (?, ?, ?, ?)
                ON CONFLICT (workspace_id, kind, id) DO UPDATE SET data = excluded.data`),
        };
    });

    return {
        async revision(workspaceId) {
            scope(workspaceId, 0);
            return retryBusy(() => {
                const { read } = store();
                return transaction(database, "BEGIN", () => revisionOf(read, workspaceId));
            });
        },
        async load(workspaceId) {
            scope(workspaceId, 0);
            const { revision, rows } = await retryBusy(() => {
                const { read, list } = store();
                return transaction(database, "BEGIN", () => ({
                    revision: revisionOf(read, workspaceId),
                    rows: list.all(workspaceId),
                }));
            });
            const records = rows.map((row): SyncRecord => {
                if (typeof row.id !== "string" || typeof row.data !== "string") throw new TypeError("Invalid SQLite sync record.");
                return { kind: row.kind as SyncRecord["kind"], id: row.id, data: JSON.parse(row.data) as SyncRecord["data"] };
            });
            return validateSnapshot(workspaceId, { revision, records });
        },
        async commit(workspaceId, expectedRevision, batch) {
            const { removals, upserts } = validateBatch(workspaceId, expectedRevision, batch);
            return retryBusy(() => {
                const { initialize, advance, remove, upsert } = store();
                return transaction(database, "BEGIN IMMEDIATE", () => {
                    const claim = expectedRevision === 0 ? initialize.run(workspaceId) : advance.run(workspaceId, expectedRevision);
                    if (Number(claim.changes) === 0) return false;
                    for (const { kind, id } of removals) remove.run(workspaceId, kind, id);
                    for (const { kind, id, data } of upserts) upsert.run(workspaceId, kind, id, JSON.stringify(data));
                    return true;
                });
            });
        },
    };
}
