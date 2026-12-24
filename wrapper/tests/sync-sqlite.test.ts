import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it, onTestFinished } from "vitest";

import { seedWorkspace } from "../../testkit/index.mjs";
import { createSQLiteChangeStore } from "../changes.js";
import { validateSnapshot } from "../internal/sync-storage.js";
import { createSQLitePlanJournal } from "../plan.js";
import { createSQLiteAdapter } from "../sync-sqlite.js";
import type { SyncBatch, SyncKind } from "../sync.js";

function temporaryFile() {
    const directory = mkdtempSync(join(tmpdir(), "clockify-sync-"));
    onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
    return join(directory, "workspace.db");
}

function open(filename = ":memory:") {
    const db = new DatabaseSync(filename);
    onTestFinished(() => db.close());
    return db;
}

const tag = { kind: "tags", id: "abc" } as const;

function change(name: string) {
    return { upserts: [{ ...tag, data: { id: tag.id, name } }], removals: [] } satisfies SyncBatch;
}

describe("SQLite sync storage", () => {
    it("reads object records on an array-mode connection without changing its defaults", async () => {
        const db = new DatabaseSync(":memory:", { returnArrays: true, readBigInts: true });
        onTestFinished(() => db.close());
        const read = () => db.prepare("SELECT 3 AS n").get();
        const before = read();
        const storage = createSQLiteAdapter(db);
        expect(await storage.commit("ws", 0, change("First"))).toBe(true);
        expect(await storage.load("ws")).toEqual({ revision: 1, records: change("First").upserts });
        expect(read()).toEqual(before);
    });

    it.each([
        ["sync storage", async (db: DatabaseSync) => (await createSQLiteAdapter(db).load("ws")).revision, 0],
        ["plan journal", async (db: DatabaseSync) => createSQLitePlanJournal(db).read("key"), undefined],
        ["change store", async (db: DatabaseSync) => (await createSQLiteChangeStore(db, "owner").load("0".repeat(24))).cursor, null],
    ])("opens a new %s while another worker holds the file for a moment", async (_name, use, empty) => {
        const filename = temporaryFile();
        const other = open(filename);
        other.exec("BEGIN IMMEDIATE; CREATE TABLE theirs (n INTEGER)");
        const used = use(open(filename));
        setTimeout(() => other.exec("COMMIT"), 10);
        expect(await used).toEqual(empty);
    });

    it("round-trips all eight collections from a composed testkit workspace", async () => {
        const mock = seedWorkspace({ scenarios: ["dst", "required-custom-fields", "multiple-currencies", "archived", "locked", "approved"] });
        onTestFinished(() => mock.close());
        const { workspaceId, state } = mock;
        const tables: Record<SyncKind, Record<string, unknown>[]> = {
            workspace: [mock.workspace], users: state.users, clients: state.clients, projects: state.projects,
            tags: state.tags, tasks: mock.tasks, timeEntries: state.entries, customFields: state.customFields,
        };
        const upserts = Object.entries(tables).flatMap(([kind, rows]) =>
            rows.map((data) => ({ kind: kind as SyncKind, id: String(data.id), data })));
        const store = createSQLiteAdapter(open());
        expect(await store.commit(workspaceId, 0, { upserts, removals: [] })).toBe(true);
        const { records } = await store.load(workspaceId);
        expect(records).toHaveLength(upserts.length);
        expect(records).toEqual(expect.arrayContaining(upserts));
    });

    it("persists separate kinds, workspace IDs and nested JSON through a database reopen", async () => {
        const filename = temporaryFile();
        const db = new DatabaseSync(filename);
        const workspaceId = "O'Hara";
        const field = {
            kind: "customFields", id: tag.id,
            data: { id: tag.id, workspaceId, required: false, values: ["Čaj ☕", "a\0b", null, { amount: 5.25 }] },
        } as const;
        const { upserts } = change("First");
        try {
            const adapter = createSQLiteAdapter(db);
            expect(await adapter.load(workspaceId)).toEqual({ revision: 0, records: [] });
            expect(await adapter.commit(workspaceId, 0, { upserts: [field, ...upserts], removals: [] })).toBe(true);
            expect(await adapter.commit("second", 0, change("Second"))).toBe(true);
        } finally {
            db.close();
        }
        const reopened = createSQLiteAdapter(open(filename));
        expect(await reopened.load(workspaceId)).toEqual({ revision: 1, records: [field, ...upserts] });
        expect(await reopened.commit(workspaceId, 1, { removals: [tag], upserts: [] })).toBe(true);
        expect(await reopened.load(workspaceId)).toEqual({ revision: 2, records: [field] });
        expect(await reopened.load("second")).toEqual({ revision: 1, records: change("Second").upserts });
    });

    it("reads the revision alone, and gives a snapshot that createSync does not check again", async () => {
        const store = createSQLiteAdapter(open());
        expect(await store.revision!("ws")).toBe(0);
        await store.commit("ws", 0, change("First"));
        expect(await store.revision!("ws")).toBe(1);
        await expect(store.revision!(" ")).rejects.toThrow(/workspace/i);
        const snapshot = await store.load("ws");
        expect(validateSnapshot("ws", snapshot)).toBe(snapshot);
        expect(validateSnapshot("other", snapshot)).not.toBe(snapshot);
    });

    it("rejects stale initial and subsequent revisions across independent connections", async () => {
        const file = temporaryFile();
        const first = createSQLiteAdapter(open(file));
        const second = createSQLiteAdapter(open(file));
        expect(await second.commit("ws", 3, change("Missing"))).toBe(false);
        expect(await first.commit("ws", 0, change("First"))).toBe(true);
        expect(await second.commit("ws", 0, change("Stale"))).toBe(false);
        const { revision } = await first.load("ws");
        expect(await second.commit("ws", revision, change("New"))).toBe(true);
        expect(await first.commit("ws", revision, { removals: [tag], upserts: [] })).toBe(false);
        expect(await first.load("ws")).toEqual({ revision: 2, records: change("New").upserts });
    });

    it("rolls back a failed batch including its revision, deletions and earlier inserts", async () => {
        const db = open();
        const store = createSQLiteAdapter(db);
        await store.commit("ws", 0, change("Original"));
        db.exec(`CREATE TRIGGER fail_insert BEFORE INSERT ON clockify_sync_records
            WHEN NEW.id = 'broken' BEGIN SELECT RAISE(ABORT, 'Failed insertion'); END`);
        const next = {
            removals: [tag],
            upserts: ["added", "broken"].map((id) => ({ kind: "tasks" as const, id, data: { id } })),
        };
        await expect(store.commit("ws", 1, next)).rejects.toThrow("Failed insertion");
        expect(await store.load("ws")).toEqual({ revision: 1, records: change("Original").upserts });
        db.exec("DROP TRIGGER fail_insert");
        expect(await store.commit("ws", 1, next)).toBe(true);
        expect(await store.load("ws")).toEqual({ revision: 2, records: next.upserts });
    });

    it("takes a stable copy before yielding to a competing writer and checks the revision again", async () => {
        const file = temporaryFile();
        const other = open(file);
        const winner = createSQLiteAdapter(other);
        const store = createSQLiteAdapter(open(file));
        other.exec("BEGIN IMMEDIATE");
        const input = change("Initial");
        const pending = store.commit("ws", 0, input);
        input.upserts[0]!.data.name = "Late mutation";
        other.exec("ROLLBACK");
        expect(await pending).toBe(true);
        expect(await winner.load("ws")).toEqual({ revision: 1, records: change("Initial").upserts });
        other.exec("BEGIN IMMEDIATE");
        const stale = store.commit("ws", 1, change("Stale"));
        other.exec("ROLLBACK");
        expect(await winner.commit("ws", 1, change("Winner"))).toBe(true);
        expect(await stale).toBe(false);
        expect(await store.load("ws")).toEqual({ revision: 2, records: change("Winner").upserts });
    });

    it("never publishes a partial batch while a reader blocks COMMIT", async () => {
        const file = temporaryFile();
        const reader = open(file);
        const view = createSQLiteAdapter(reader);
        const writer = createSQLiteAdapter(open(file));
        await writer.commit("ws", 0, change("Old"));
        reader.exec("BEGIN");
        const read = reader.prepare("SELECT data FROM clockify_sync_records");
        const old = read.all();
        const pending = writer.commit("ws", 1, change("New"));
        expect(read.all()).toEqual(old);
        reader.exec("COMMIT");
        expect(await pending).toBe(true);
        expect(await view.load("ws")).toEqual({ revision: 2, records: change("New").upserts });
    });

    it("surfaces a persistent lock without publishing a revision", async () => {
        const file = temporaryFile();
        const lock = open(file);
        const store = createSQLiteAdapter(open(file));
        lock.exec("BEGIN IMMEDIATE");
        await expect(store.commit("ws", 0, change("Blocked"))).rejects.toMatchObject({ errcode: 5 });
        lock.exec("ROLLBACK");
        expect(await store.load("ws")).toEqual({ revision: 0, records: [] });
    });

    it("leaves the caller's transaction, connection settings and other tables untouched", async () => {
        const db = open();
        db.exec("CREATE TABLE notes (text TEXT); PRAGMA busy_timeout=13");
        const timeout = db.prepare("PRAGMA busy_timeout").get();
        const store = createSQLiteAdapter(db);
        db.exec("BEGIN; INSERT INTO notes VALUES ('Keep')");
        await expect(store.commit("ws", 0, change("Uncommitted"))).rejects.toThrow(/transaction/i);
        await expect(store.load("ws")).rejects.toThrow(/transaction/i);
        db.exec("COMMIT");
        expect(db.prepare("SELECT text FROM notes").get()).toEqual({ text: "Keep" });
        expect(db.prepare("PRAGMA busy_timeout").get()).toEqual(timeout);
        expect(await store.load("ws")).toEqual({ revision: 0, records: [] });
    });

    it("refuses lossy input and reports mismatched data already in storage", async () => {
        const db = open();
        const store = createSQLiteAdapter(db);
        await expect(store.load("")).rejects.toThrow(TypeError);
        const upserts = [{ ...tag, data: { id: tag.id, amount: Infinity } }];
        await expect(store.commit("ws", 0, { upserts, removals: [] })).rejects.toThrow(TypeError);
        expect(await store.commit("ws", 0, change("Valid"))).toBe(true);
        db.exec(`UPDATE clockify_sync_records SET data='{"id":"foreign"}'`);
        await expect(store.load("ws")).rejects.toThrow(TypeError);
    });
});
