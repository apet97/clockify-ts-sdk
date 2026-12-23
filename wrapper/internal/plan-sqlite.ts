import type { DatabaseSync } from "node:sqlite";

import type { JournalRecord, PlanJournal } from "./plan-journal.js";
import { prepareRead, prepareStore, retryBusy, transaction } from "./sqlite-transaction.js";

const schema = `
    CREATE TABLE IF NOT EXISTS main.clockify_plan_journal (
        key TEXT PRIMARY KEY,
        revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
        record TEXT NOT NULL CHECK (json_valid(record))
    ) STRICT, WITHOUT ROWID;
`;

/**
 * A plan journal in a caller-owned SQLite database, shared by every worker and process that opens the
 * same file. Each compare-and-set is one statement, so it is atomic and durable once it returns under
 * the connection's synchronous setting. Records hold keys, fingerprints and IDs only, never payloads.
 */
export function createSQLitePlanJournal(db: DatabaseSync): PlanJournal {
    const store = prepareStore(() => {
        transaction(db, "BEGIN", () => { db.exec(schema); });
        return {
            read: prepareRead(db, "SELECT revision, record FROM main.clockify_plan_journal WHERE key = ?"),
            insert: db.prepare("INSERT INTO main.clockify_plan_journal VALUES (?, ?, ?) ON CONFLICT(key) DO NOTHING"),
            update: db.prepare("UPDATE main.clockify_plan_journal SET revision = ?, record = ? WHERE key = ? AND revision = ?"),
        };
    });
    return {
        read: (key) => retryBusy(() => {
            const row = store().read.get(key);
            if (!row) return undefined;
            const record = JSON.parse(String(row.record)) as JournalRecord;
            if (record.revision !== row.revision) throw new Error("The plan journal revision is inconsistent.");
            return record;
        }),
        compareAndSet: (key, revision, next) => retryBusy(() => {
            const { insert, update } = store();
            const record = JSON.stringify(next);
            const result = revision === undefined ? insert.run(key, next.revision, record) : update.run(next.revision, record, key, revision);
            return Number(result.changes) === 1;
        }),
    };
}
