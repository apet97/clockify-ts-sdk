import { closeSync, lstatSync, openSync } from "node:fs";
import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import type { JournalRecord, PlanJournal } from "@apet97/clockify115-sdk/plan";

const TABLE = "journal (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, record TEXT NOT NULL)";

export class JournalFileError extends Error {}

function privateFile(path: string): boolean {
    try {
        closeSync(openSync(path, "wx", 0o600));
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
            throw new JournalFileError("Cannot create the journal. Choose a file in a writable private directory.");
        }
    }
    const file = lstatSync(path);
    if (!file.isFile() || file.nlink !== 1 ||
        (process.platform !== "win32" && ((file.mode & 0o077) !== 0 || file.uid !== process.getuid?.()))) {
        throw new JournalFileError("The journal must be a private regular file owned by you, without links or group or public access.");
    }
    return file.size === 0;
}

/** Node 22 prints a warning about its own SQLite module when it loads. It would stand before the JSON error on stderr. */
function sqlite() {
    const emitWarning = process.emitWarning.bind(process);
    process.emitWarning = () => undefined;
    try {
        return process.getBuiltinModule("node:sqlite");
    } finally {
        process.emitWarning = emitWarning;
    }
}

async function openJournal(path: string) {
    const { DatabaseSync } = sqlite();
    const empty = privateFile(path);
    const db = new DatabaseSync(path);
    try {
        db.exec("PRAGMA busy_timeout = 5000; PRAGMA trusted_schema = OFF; PRAGMA synchronous = FULL");
        db.exec("BEGIN IMMEDIATE");
        const schema = db.prepare("SELECT sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'").all();
        if (schema.length === 0 && empty) db.exec("CREATE TABLE " + TABLE);
        else if (schema.length !== 1 || schema[0]?.sql !== "CREATE TABLE " + TABLE) {
            throw new JournalFileError("This database is not a Clockify plan journal.");
        }
        db.exec("COMMIT");
        return statements(db);
    } catch (error) {
        db.close();
        throw error;
    }
}

function statements(db: DatabaseSync) {
    const read = db.prepare("SELECT revision, record FROM journal WHERE id = ?");
    const insert = db.prepare("INSERT INTO journal VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING");
    const update = db.prepare("UPDATE journal SET revision = ?, record = ? WHERE id = ? AND revision = ?");
    return {
        read(key: string): JournalRecord | undefined {
            const row = read.get(key);
            if (!row) return undefined;
            if (typeof row.record !== "string") throw new JournalFileError("The journal record cannot be read.");
            const record: JournalRecord = JSON.parse(row.record);
            if (record.revision !== row.revision) throw new JournalFileError("The journal revision is inconsistent.");
            return record;
        },
        compareAndSet(key: string, revision: number | undefined, next: JournalRecord): boolean {
            const record = JSON.stringify(next);
            const result = revision === undefined
                ? insert.run(key, next.revision, record)
                : update.run(next.revision, record, key, revision);
            return result.changes === 1;
        },
        close() { db.close(); },
    };
}

/** The SDK checks the plan, budget and actor before the first read opens the journal. */
export function planJournal(filename: string): PlanJournal & { hasPending(): boolean; close(): void } {
    const path = resolve(filename);
    const pending = new Set<string>();
    let opened: ReturnType<typeof openJournal> | "closed" | undefined;
    async function ready() {
        if (opened === "closed") throw new JournalFileError("The journal is closed.");
        opened ??= openJournal(path);
        return await opened;
    }
    return {
        async read(key) { return (await ready()).read(key); },
        async compareAndSet(key, revision, next) {
            const saved = (await ready()).compareAndSet(key, revision, next);
            if (saved && next.state === "pending") pending.add(key);
            else if (saved) pending.delete(key);
            return saved;
        },
        hasPending() { return pending.size > 0; },
        close() {
            if (opened instanceof Promise) void opened.then((db) => { db.close(); }, () => undefined);
            opened = "closed";
        },
    };
}
