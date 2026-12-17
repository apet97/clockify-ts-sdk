import { DatabaseSync } from "node:sqlite";

/**
 * One writer can claim each revision. The database contains fingerprints and IDs only.
 * Put the plan itself in private storage because it contains the original business records.
 */
export function openJournal(filename) {
    const db = new DatabaseSync(filename);
    db.exec("PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL");
    db.exec("CREATE TABLE IF NOT EXISTS journal (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, record TEXT NOT NULL)");
    const read = db.prepare("SELECT record FROM journal WHERE id = ?");
    const insert = db.prepare("INSERT INTO journal VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING");
    const update = db.prepare("UPDATE journal SET revision = ?, record = ? WHERE id = ? AND revision = ?");
    return {
        async read(key) {
            const row = read.get(key);
            return row && JSON.parse(row.record);
        },
        async compareAndSet(key, revision, next) {
            const record = JSON.stringify(next);
            const result = revision === undefined
                ? insert.run(key, next.revision, record)
                : update.run(next.revision, record, key, revision);
            return result.changes === 1;
        },
        close() { db.close(); },
    };
}
