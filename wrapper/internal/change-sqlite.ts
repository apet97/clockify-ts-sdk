import type { DatabaseSync } from "node:sqlite";

import type { ChangeCursor, RecordChange, SQLiteChangeStore } from "../changes.js";
import type { SyncRecord } from "../sync.js";

import { ChangeCursorError, checkedCommit, checkedPage, checkedSnapshot, checkPosition, cursorOf, sameHead } from "./change-storage.js";
import { parseId } from "./domain-ids.js";
import { canonical } from "./plan-digest.js";
import { prepareRead, retryBusy, transaction } from "./sqlite-transaction.js";

const schema = `
    CREATE TABLE IF NOT EXISTS main.clockify_change_streams (
        workspace_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        stream TEXT NOT NULL UNIQUE,
        sequence INTEGER NOT NULL CHECK (sequence BETWEEN 1 AND 9007199254740991),
        revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND sequence),
        floor INTEGER NOT NULL DEFAULT 0 CHECK (floor BETWEEN 0 AND sequence),
        PRIMARY KEY (workspace_id, scope)
    ) STRICT, WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS main.clockify_change_records (
        stream TEXT NOT NULL REFERENCES clockify_change_streams(stream),
        kind TEXT NOT NULL,
        id TEXT NOT NULL,
        data TEXT NOT NULL CHECK (json_valid(data)),
        PRIMARY KEY (stream, kind, id)
    ) STRICT, WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS main.clockify_change_log (
        stream TEXT NOT NULL REFERENCES clockify_change_streams(stream),
        sequence INTEGER NOT NULL,
        event TEXT NOT NULL CHECK (json_valid(event)),
        PRIMARY KEY (stream, sequence)
    ) STRICT, WITHOUT ROWID;
`;

/**
 * Keep a current mirror and a replayable change log in the same SQLite transaction.
 * Give each credential/visibility boundary a distinct nonsecret scope. The caller owns the
 * connection, its durability settings and retention. Use outside caller-owned transactions.
 */
export function createSQLiteChangeStore(db: DatabaseSync, scope: string): SQLiteChangeStore {
    if (typeof scope !== "string" || !scope.trim() || scope.includes("\0") || /[\uD800-\uDFFF]/u.test(scope)) {
        throw new TypeError("Specify a nonempty change storage scope.");
    }
    transaction(db, "BEGIN", () => { db.exec(schema); });
    const lookup = prepareRead(db, `SELECT stream, sequence, floor, revision FROM main.clockify_change_streams
        WHERE workspace_id = ? AND scope = ?`);
    const initialize = db.prepare(`INSERT INTO main.clockify_change_streams
        (workspace_id, scope, stream, sequence, revision) VALUES (?, ?, ?, ?, ?)`);
    const advance = db.prepare("UPDATE main.clockify_change_streams SET sequence = ?, revision = ? WHERE stream = ?");
    const records = prepareRead(db, "SELECT kind, id, data FROM main.clockify_change_records WHERE stream = ? ORDER BY kind, id");
    const current = prepareRead(db, "SELECT data FROM main.clockify_change_records WHERE stream = ? AND kind = ? AND id = ?");
    const remove = db.prepare("DELETE FROM main.clockify_change_records WHERE stream = ? AND kind = ? AND id = ?");
    const upsert = db.prepare(`INSERT INTO main.clockify_change_records (stream, kind, id, data) VALUES (?, ?, ?, ?)
        ON CONFLICT(stream, kind, id) DO UPDATE SET data = excluded.data`);
    const append = db.prepare("INSERT INTO main.clockify_change_log (stream, sequence, event) VALUES (?, ?, ?)");
    const page = prepareRead(db, `SELECT sequence, event FROM main.clockify_change_log
        WHERE stream = ? AND sequence > ? ORDER BY sequence LIMIT ?`);
    const discard = db.prepare("DELETE FROM main.clockify_change_log WHERE stream = ? AND sequence <= ?");
    const prune = db.prepare("UPDATE main.clockify_change_streams SET floor = ? WHERE stream = ?");

    function state(workspaceId: string) {
        const row = lookup.get(parseId("workspace", workspaceId), scope);
        return {
            cursor: row ? cursorOf(row) : null,
            revision: Number(row?.revision ?? 0),
            floor: Number(row?.floor ?? 0),
        };
    }

    const optionalCursor = (value: ChangeCursor | null) => value === null ? null : cursorOf(value);
    return {
        async load(workspaceId, after) {
            const start = after === undefined ? undefined : cursorOf(after);
            const { cursor, revision, rows } = await retryBusy(() => transaction(db, "BEGIN", () => {
                const { cursor, revision, floor } = state(workspaceId);
                if (start) checkPosition(start, cursor, floor);
                return { cursor, revision, rows: cursor ? records.all(cursor.stream) : [] };
            }));
            return checkedSnapshot(workspaceId, {
                cursor, revision, records: rows.map(({ kind, id, data }) =>
                    ({ kind, id, data: JSON.parse(String(data)) as unknown }) as SyncRecord),
            });
        },
        async read(workspaceId, after, limit) {
            if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError("Expected a positive change page size.");
            const start = optionalCursor(after);
            const { head, rows } = await retryBusy(() => transaction(db, "BEGIN", () => {
                const { cursor, floor } = state(workspaceId);
                checkPosition(start, cursor, floor);
                return { head: cursor, rows: cursor ? page.all(cursor.stream, start?.sequence ?? 0, limit) : [] };
            }));
            const changes = rows.map(({ sequence, event }) => {
                const change = JSON.parse(String(event)) as { cursor?: ChangeCursor } | null;
                if (change?.cursor?.sequence !== sequence) throw new ChangeCursorError("gap");
                return change as RecordChange;
            });
            return checkedPage(workspaceId, start, limit, { head, changes });
        },
        async commit(workspaceId, expected, batch) {
            const start = optionalCursor(expected);
            const changes = checkedCommit(workspaceId, start, batch);
            return retryBusy(() => transaction(db, "BEGIN IMMEDIATE", () => {
                // BEGIN IMMEDIATE holds the writer lock across the comparison and all writes.
                const { cursor, revision } = state(workspaceId);
                if (!sameHead(cursor, start)) return false;
                const last = changes.at(-1);
                if (!last) return true;
                if (last.revision !== revision + 1) throw new RangeError("Invalid change revision.");
                const { stream, sequence } = last.cursor;
                if (cursor) advance.run(sequence, last.revision, stream);
                else initialize.run(workspaceId, scope, stream, sequence, last.revision);
                for (const change of changes) {
                    const { kind, id, before, after } = change;
                    if (cursor) {
                        // A caller of the public storage interface can supply
                        // a well-formed batch that disagrees with the mirror.
                        const prior = current.get(stream, kind, id);
                        if (before === null ? prior !== undefined :
                            !prior || canonical(JSON.parse(String(prior.data))) !== canonical(before)) {
                            throw new TypeError("Change does not match the stored record.");
                        }
                        if (before !== null && after !== null && canonical(before) === canonical(after)) {
                            throw new TypeError("An unchanged record cannot advance the change log.");
                        }
                    }
                    if (after === null) remove.run(stream, kind, id);
                    else upsert.run(stream, kind, id, JSON.stringify(after));
                    append.run(stream, change.cursor.sequence, JSON.stringify(change));
                }
                return true;
            }));
        },
        async pruneThrough(workspaceId, through) {
            const end = cursorOf(through);
            await retryBusy(() => {
                transaction(db, "BEGIN IMMEDIATE", () => {
                    const { cursor, floor } = state(workspaceId);
                    checkPosition(end, cursor);
                    if (end.sequence <= floor) return;
                    discard.run(end.stream, end.sequence);
                    prune.run(end.sequence, end.stream);
                });
            });
        },
    };
}
