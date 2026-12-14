import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import { ChangeCursorError, createSQLiteChangeStore, type ChangeStorage } from "../changes.js";

import { barrier, collect, setup } from "./changes-fixtures.js";

function database() {
    const directory = mkdtempSync(join(tmpdir(), "clockify-feed-"));
    const path = join(directory, "feed.sqlite");
    const connections = new Set<DatabaseSync>();
    onTestFinished(() => {
        for (const db of connections) db.close();
        rmSync(directory, { force: true, recursive: true });
    });
    return {
        open() {
            const db = new DatabaseSync(path);
            connections.add(db);
            return db;
        },
        close(db: DatabaseSync) {
            db.close();
            connections.delete(db);
        },
    };
}

describe("durable change history", () => {
    it.each([{ returnArrays: true }, { readBigInts: true }, { returnArrays: true, readBigInts: true }])(
        "replays changes without altering the connection's query format %j", async (options) => {
            const { ws } = await setup();
            const db = new DatabaseSync(":memory:", options);
            onTestFinished(() => db.close());
            const read = () => db.prepare("SELECT 3 AS n").get();
            const before = read();
            const storage = createSQLiteChangeStore(db, "arrays");
            const feed = ws.changes({ storage });
            const initial = await feed.reconcile();
            expect((await feed.snapshot()).cursor).toEqual(initial.cursor);
            const replay = await collect(ws.changes({ storage, mode: "replay" }));
            expect(replay).toHaveLength(initial.total);
            expect(replay.at(-1)?.cursor).toEqual(initial.cursor);
            expect(read()).toEqual(before);
            await feed.close();
        },
    );

    it("reopens after a partial revision and recovers a missed delete from the previous mirror", async () => {
        const { ws, mock } = await setup();
        const file = database();
        const first = file.open();
        const writer = ws.changes({ storage: createSQLiteChangeStore(first, "importer") });
        const initial = await writer.reconcile();
        const tag = mock.state.tags[0]!;
        tag.name = "Before restart";
        mock.state.clients[0]!.name = "Client renamed";
        const both = await writer.reconcile();
        expect(both.changes).toBe(2);
        const reader = ws.changes({ storage: createSQLiteChangeStore(first, "importer"), after: initial.cursor, mode: "replay" });
        const applied = (await reader.next()).value!;
        expect(applied.kind).toBe("clients");
        await reader.close();
        await writer.close();
        file.close(first);

        mock.state.tags.shift();
        const storage = createSQLiteChangeStore(file.open(), "importer");
        const resume = JSON.parse(JSON.stringify(applied.cursor)) as typeof applied.cursor;
        const changes = await collect(ws.changes({ storage, after: resume, mode: "once" }));
        expect(changes).toMatchObject([
            { cursor: both.cursor, revision: both.revision, kind: "tags", type: "updated", after: { name: "Before restart" } },
            { revision: both.revision + 1, kind: "tags", type: "removed", before: { name: "Before restart" }, after: null },
        ]);
        const before = mock.requests.length;
        const replay = ws.changes({ storage, after: resume, mode: "replay" });
        await expect(replay.reconcile()).rejects.toThrow(/replay/i);
        expect(() => replay.webhooks({ expectedToken: "demo" })).toThrow(/replay/i);
        expect(await collect(replay)).toEqual(changes);
        expect(mock.requests.length).toBe(before);
        const empty = await collect(ws.changes({ storage, after: changes[1]!.cursor, mode: "once" }));
        expect(empty).toEqual([]);
    });

    it("bounds a replay at its starting head even if another writer publishes more", async () => {
        const { ws, mock, storage } = await setup({ seed: { tags: Array.from({ length: 120 }, (_, i) => ({ name: `row${i}` })) } });
        const writer = ws.changes({ storage });
        const first = await writer.reconcile();
        const replay = ws.changes({ storage, mode: "replay" });
        await replay.next();
        mock.state.tags.pop();
        await writer.reconcile();
        const rest = await collect(replay);
        expect(rest.at(-1)!.cursor).toEqual(first.cursor);
        expect(rest.length).toBe(first.total - 1);
        await writer.close();
    });

    it("stops buffered replay without delivering a pending event after cancellation", async () => {
        const { ws, storage } = await setup();
        const writer = ws.changes({ storage });
        await writer.reconcile();
        await writer.close();
        const controller = new AbortController();
        const reason = new Error("cancel reader");
        const reader = ws.changes({ storage, mode: "replay", signal: controller.signal });
        expect((await reader.next()).done).toBe(false);
        const pending = reader.next();
        queueMicrotask(() => controller.abort(reason));
        await expect(pending).rejects.toBe(reason);

        const closing = ws.changes({ storage, mode: "replay" });
        expect((await closing.next()).done).toBe(false);
        const last = closing.next();
        queueMicrotask(() => { void closing.close(); });
        await expect(last).resolves.toMatchObject({ done: true });
        await closing.close();
    });

    it("keeps workspace, scope and cursor boundaries even after pruning the entire log", async () => {
        const { ws, db, storage, mock, client } = await setup();
        expect(() => createSQLiteChangeStore(db, " ")).toThrow(/scope/);
        const feed = ws.changes({ storage });
        const baseline = await feed.reconcile();
        const cursor = baseline.cursor;
        const original = await feed.snapshot();
        const other = createSQLiteChangeStore(db, "different");
        expect((await other.load(ws.workspaceId)).cursor).toBeNull();
        const another = client.workspace("999999999999999999999999");
        const offset = mock.requests.length;
        for (const invalid of [
            ws.changes({ storage: other, mode: "once", after: cursor }),
            another.changes({ storage, after: cursor, mode: "replay" }),
        ]) {
            await expect(invalid.next()).rejects.toMatchObject({ reason: "foreign" });
        }
        expect(mock.requests.length).toBe(offset);
        expect(() => ws.changes({ storage, after: { ...cursor, sequence: 0 } })).toThrow(ChangeCursorError);
        await expect(storage.pruneThrough(ws.workspaceId, { ...cursor, sequence: cursor.sequence + 1 }))
            .rejects.toMatchObject({ reason: "ahead" });
        await expect(other.pruneThrough(ws.workspaceId, cursor)).rejects.toMatchObject({ reason: "foreign" });
        await storage.pruneThrough(ws.workspaceId, cursor);
        await storage.pruneThrough(ws.workspaceId, cursor);
        expect(await storage.load(ws.workspaceId)).toEqual(original);
        await expect(ws.changes({ storage, mode: "replay" }).next()).rejects.toMatchObject({ reason: "expired" });
        await expect(ws.changes({ storage, mode: "once", after: { ...cursor, sequence: cursor.sequence - 1 } }).next())
            .rejects.toMatchObject({ reason: "expired" });
        const stale = ws.changes({ storage, after: { ...cursor, sequence: cursor.sequence - 1 } });
        await expect(stale.reconcile()).rejects.toMatchObject({ reason: "expired" });
        await stale.close();
        expect(mock.requests).toHaveLength(offset);
        await expect(storage.read(ws.workspaceId, { ...cursor, sequence: cursor.sequence - 1 }, 2))
            .rejects.toMatchObject({ reason: "expired" });
        mock.state.tags.pop();
        await feed.reconcile();
        const changes = await collect(ws.changes({ storage, after: cursor, mode: "replay" }));
        expect(changes).toMatchObject([{ type: "removed", cursor: { sequence: cursor.sequence + 1 } }]);
        await feed.close();
    });

    it("refuses a duplicate creation, an invented previous value or a no-op without advancing the head", async () => {
        const { ws, storage } = await setup();
        const feed = ws.changes({ storage });
        const { cursor, total } = await feed.reconcile();
        const page = await storage.read(ws.workspaceId, null, total);
        const tag = page.changes.find(e => e.kind === "tags" && e.type === "created")!;
        if (tag.kind !== "tags" || tag.type !== "created") throw new Error("Missing tag");
        const repeated = {
            ...tag, source: "reconcile" as const, revision: 2, cursor: { ...cursor, sequence: cursor.sequence + 1 },
        };
        await expect(storage.commit(ws.workspaceId, cursor, [repeated])).rejects.toThrow(/stored record/);
        await expect(storage.commit(ws.workspaceId, cursor, [{
            ...repeated, type: "updated", before: { ...tag.after, name: "Invented" },
        }])).rejects.toThrow(/stored record/);
        await expect(storage.commit(ws.workspaceId, cursor, [{
            ...repeated, type: "updated", before: tag.after,
        }])).rejects.toThrow(/unchanged/);
        expect(await storage.read(ws.workspaceId, null, total + 1)).toEqual(page);
        expect((await feed.snapshot()).cursor).toEqual(cursor);
        await feed.close();
    });

    it("rejects malformed custom storage pages and invalid publications before writing rows", async () => {
        const { ws, storage } = await setup();
        const feed = ws.changes({ storage });
        const initial = await feed.reconcile();
        const { changes } = await storage.read(ws.workspaceId, null, initial.total);
        const empty = await collect(ws.changes({ storage, after: initial.cursor, mode: "replay" }));
        expect(empty).toEqual([]);
        await expect(storage.read(ws.workspaceId, null, 0)).rejects.toThrow(RangeError);
        await expect(storage.commit(ws.workspaceId, null, changes.slice(0, 1))).rejects.toThrow(/workspace/);
        const other = "111111111111111111111111";
        await expect(storage.commit(other, null, changes)).rejects.toThrow(/workspace/);
        expect((await storage.load(other)).cursor).toBeNull();
        const broken = ws.changes({
            mode: "replay",
            storage: { ...storage, read: () => Promise.resolve({ head: initial.cursor, changes: changes.slice(1) }) },
        });
        await expect(broken.next()).rejects.toMatchObject({ reason: "gap" });
        await feed.close();
    });

    it("rolls the mirror, sequence and change log back together after a failed insert", async () => {
        const { db, ws, mock, storage } = await setup();
        const feed = ws.changes({ storage });
        const initial = await feed.reconcile();
        const before = await feed.snapshot();
        mock.state.clients[0]!.name = "Persist only with the removal";
        mock.state.tags.pop();
        db.exec(`CREATE TRIGGER reject_second BEFORE INSERT ON clockify_change_log
            WHEN NEW.sequence = ${initial.total + 2} BEGIN SELECT RAISE(ABORT, 'log full'); END;`);
        await expect(feed.reconcile()).rejects.toThrow(/log full/);
        expect(await feed.snapshot()).toEqual(before);
        expect((await storage.read(ws.workspaceId, initial.cursor, 2)).changes).toHaveLength(0);
        db.exec("DROP TRIGGER reject_second");
        const result = await feed.reconcile();
        expect(result.cursor.sequence).toBe(initial.total + 2);
        expect((await storage.read(ws.workspaceId, initial.cursor, 2)).changes).toMatchObject([
            { kind: "clients", type: "updated" }, { kind: "tags", type: "removed" },
        ]);
        await feed.close();
    });

    it("rescans after losing a race to another connection instead of publishing an old value", async () => {
        const { ws, mock } = await setup();
        const file = database();
        const first = createSQLiteChangeStore(file.open(), "shared");
        const second = createSQLiteChangeStore(file.open(), "shared");
        const writer = ws.changes({ storage: first });
        const { cursor } = await writer.reconcile();
        const started = barrier();
        const release = barrier();
        const slow = ws.changes({
            storage: {
                ...second,
                async commit(...args) {
                    started.release();
                    await release.open;
                    return second.commit(...args);
                },
            },
        });
        const tag = mock.state.tags[0]!;
        tag.name = "Stale";
        const pending = slow.reconcile();
        await started.open;
        tag.name = "Current";
        await writer.reconcile();
        release.release();
        expect((await pending).changes).toBe(0);
        const changes = await collect(ws.changes({ storage: second, after: cursor, mode: "replay" }));
        expect(changes).toMatchObject([{ kind: "tags", after: { name: "Current" } }]);
        await Promise.all([slow.close(), writer.close()]);
    });

    it("surfaces persistent conflicts and missing or damaged history without skipping ahead", async () => {
        const { db, ws, storage } = await setup();
        const feed = ws.changes({ storage });
        const initial = await feed.reconcile();
        const conflict = vi.fn<ChangeStorage["commit"]>().mockResolvedValue(false);
        const blocked = ws.changes({ storage: { ...storage, commit: conflict }, mode: "once", after: initial.cursor });
        await expect(blocked.next()).rejects.toThrow(/concurrent/i);
        expect(conflict).toHaveBeenCalledTimes(3);
        db.exec("DELETE FROM clockify_change_log WHERE sequence = 2");
        await expect(ws.changes({ storage, mode: "replay" }).next()).rejects.toMatchObject({ reason: "gap" });
        db.exec("UPDATE clockify_change_records SET id = 'corrupt' WHERE kind = 'tags'");
        await expect(feed.reconcile()).rejects.toThrow(/ID/);
        await feed.close();
    });
});
