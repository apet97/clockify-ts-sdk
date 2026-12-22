import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import { ChangeCursorError, createSQLiteChangeStore, type ChangeStorage, type RecordChange } from "../changes.js";

import { barrier, collect, message, setup, token } from "./changes-fixtures.js";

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
    it("returns the same ordered mirror from memory and SQLite after later creations and removals", async () => {
        const { ws, mock, storage } = await setup();
        const memory = ws.changes();
        const durable = ws.changes({ storage });
        const compare = async () => {
            await memory.reconcile();
            await durable.reconcile();
            const a = await memory.snapshot();
            const b = await durable.snapshot();
            expect(a.records).toEqual(b.records);
            expect(a.cursor?.sequence).toBe(b.cursor?.sequence);
            expect(a.revision).toBe(b.revision);
        };
        await compare();
        const added = await ws.tags.create({ name: "Later tag" });
        await compare();
        await ws.tags.delete({ tagId: added.id });
        mock.state.tags.reverse();
        await compare();
        await memory.close();
        await durable.close();
    });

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

    it("preserves a moved entry as one update across a late old-user hint and a restart", async () => {
        let deniedUser: string | undefined;
        const { ws, mock } = await setup({}, async (input, init) => {
            if (deniedUser && new Request(input, init).url.includes("/user/" + deniedUser + "/time-entries")) {
                return Response.json({}, { status: 403 });
            }
            return fetch(input, init);
        });
        const file = database();
        const first = file.open();
        const writer = ws.changes({ storage: createSQLiteChangeStore(first, "moves") });
        const initial = await writer.reconcile();
        const entry = mock.state.entries.find((row) => row.id === mock.fixtures.entries.own.id)!;
        const stale = message("TIME_ENTRY_DELETED", entry);
        const receiver = writer.webhooks({ expectedToken: token });
        const original = await writer.snapshot();
        entry.userId = mock.fixtures.otherUserId;
        deniedUser = mock.fixtures.otherUserId;
        expect(await receiver.receive(stale)).toMatchObject({ status: 500 });
        expect(await writer.snapshot()).toEqual(original);
        deniedUser = undefined;
        expect(await receiver.receive(stale)).toMatchObject({ status: 200 });
        expect(await receiver.receive(stale)).toMatchObject({ status: 200 });
        await writer.close();
        file.close(first);

        const storage = createSQLiteChangeStore(file.open(), "moves");
        const resumed = await collect(ws.changes({ storage, after: initial.cursor, mode: "once" }));
        expect(resumed).toMatchObject([{
            source: "webhook", type: "updated", kind: "timeEntries", id: entry.id,
            before: { userId: mock.userId }, after: { userId: mock.fixtures.otherUserId },
            cursor: { sequence: initial.cursor.sequence + 1 },
        }]);
        expect(await collect(ws.changes({ storage, after: resumed[0]!.cursor, mode: "once" }))).toEqual([]);
    });

    it("rejects overlapping copies, then follows a task to another project even without a hint ID", async () => {
        const { ws, mock, storage } = await setup();
        const writer = ws.changes({ storage });
        const initial = await writer.reconcile();
        const original = await writer.snapshot();
        const previous = mock.tasks[0]!;
        const projectId = mock.tasks[1]!.projectId;
        const hint = message("TASK_UPDATED", { projectId });
        const receiver = writer.webhooks({ expectedToken: token });
        mock.tasks.push({ ...previous, projectId });
        expect(await receiver.receive(hint)).toMatchObject({ status: 500 });
        expect(await writer.snapshot()).toEqual(original);

        mock.tasks.shift();
        expect(await receiver.receive(hint)).toMatchObject({ status: 200 });
        await writer.close();
        expect(await collect(ws.changes({ storage, after: initial.cursor, mode: "once" }))).toMatchObject([{
            source: "webhook", type: "updated", kind: "tasks", id: previous.id,
            before: { projectId: previous.projectId }, after: { projectId },
        }]);
    });

    it.each(["partial-list", "short-nonfinal", "range-only", "partial-workspace", "nonfinal-workspace", "oversized-final"] as const)(
        "leaves the log unchanged after an incomplete response (%s)", async fault => {
            let incomplete = false;
            const { ws, mock, storage } = await setup({ seed: { tags: [{ name: "Blue" }, { name: "Green" }] } },
                async (input, init) => {
                    const url = new URL(new Request(input, init).url);
                    if (incomplete && fault.endsWith("-workspace") && url.pathname.endsWith("/" + mock.workspaceId)) {
                        const problem = fault === "partial-workspace" ? { status: 206 } : { headers: { "Last-Page": "false" } };
                        return Response.json({ ...mock.workspace, name: "Truncated" }, problem);
                    }
                    if (incomplete && !fault.endsWith("-workspace") && url.pathname.endsWith("/tags") &&
                        url.searchParams.get("archived") === "false") {
                        if (fault === "oversized-final") {
                            return Response.json(mock.state.tags.slice(0, 2), { headers: { "Last-Page": "true" } });
                        }
                        if (fault === "short-nonfinal") {
                            const last = url.searchParams.get("page") !== "1";
                            return Response.json(last ? mock.state.tags.slice(2) : mock.state.tags.slice(0, 1),
                                { headers: { "Last-Page": String(last) } });
                        }
                        return Response.json(mock.state.tags.slice(0, 1), {
                            status: fault === "range-only" ? 200 : 206, headers: { "Content-Range": "items 0-0/3" },
                        });
                    }
                    return fetch(input, init);
                });
            const feed = ws.changes({ storage, pageSize: fault === "oversized-final" ? 1 : 200 });
            const baseline = await feed.reconcile();
            const before = await feed.snapshot();
            expect(before.records.filter(row => row.kind === "tags")).toHaveLength(3);
            incomplete = true;
            await expect(feed.reconcile()).rejects.toThrow(/incomplete/i);
            expect(await feed.snapshot()).toEqual(before);
            await feed.close();
            incomplete = false;
            expect(await collect(ws.changes({ storage, after: baseline.cursor, mode: "once" }))).toEqual([]);
        },
    );

    it.each(["tags", "clients", "projects", "tasks"] as const)(
        "does not remove records when the %s endpoint repeats a different filter's page", async kind => {
            let repeat = false;
            const { ws, storage } = await setup({ scenarios: ["archived"] }, async (input, init) => {
                const req = new Request(input, init);
                const url = new URL(req.url);
                if (repeat && url.pathname.endsWith("/" + kind)) {
                    if (kind === "tasks") url.searchParams.set("is-active", "true");
                    else url.searchParams.set("archived", "false");
                    return fetch(url, { headers: req.headers });
                }
                return fetch(req);
            });
            const feed = ws.changes({ storage });
            const initial = await feed.reconcile();
            const before = await feed.snapshot();
            repeat = true;
            await expect(feed.reconcile()).rejects.toThrow(/inconsistent|filter/i);
            expect(await feed.snapshot()).toEqual(before);
            await feed.close();
            repeat = false;
            expect(await collect(ws.changes({ storage, after: initial.cursor, mode: "once" }))).toEqual([]);
        },
    );

    it("stops following a shrinking log before requesting the same missing page again", async () => {
        const seed = { tags: Array.from({ length: 150 }, (_, i) => ({ name: `tag ${i}` })) };
        const { ws, storage } = await setup({ seed });
        const writer = ws.changes({ storage });
        await writer.reconcile();
        await writer.close();
        let reads = 0;
        const reader = ws.changes({
            mode: "follow", intervalMs: false,
            storage: {
                ...storage,
                async read(workspaceId, after, limit) {
                    if (++reads === 1) return storage.read(workspaceId, after, limit);
                    if (reads > 2) throw new Error("Repeated a read after losing history");
                    return { head: after, changes: [] };
                },
            },
        });
        await expect(collect(reader)).rejects.toMatchObject({ reason: "ahead" });
        expect(reads).toBe(2);
    });

    it("retains the previous head on an incomplete page until a successful scan after restart", async () => {
        let fault: "false" | "invalid" | "oversized" | undefined;
        const { ws, mock } = await setup({ seed: { tags: [{ name: "two" }, { name: "three" }] } }, async (input, init) => {
            const url = new URL(new Request(input, init).url);
            if (fault === "oversized" && url.pathname.endsWith("/tags")) {
                return Response.json([{ id: "1".repeat(24) }, { id: "2".repeat(24) }]);
            }
            if (fault && url.pathname.endsWith("/tags") && url.searchParams.get("page") === "2") {
                return Response.json([], { headers: { "Last-Page": fault } });
            }
            return fetch(input, init);
        });
        const file = database();
        const first = file.open();
        const writer = ws.changes({ storage: createSQLiteChangeStore(first, "pages"), pageSize: 1 });
        const initial = await writer.reconcile();
        const original = await writer.snapshot();
        const removed = mock.state.tags.pop()!;
        const receiver = writer.webhooks({ expectedToken: token });
        fault = "false";
        expect(await receiver.receive(message("TAG_DELETED", removed))).toMatchObject({ status: 500 });
        expect(await writer.snapshot()).toEqual(original);
        fault = "invalid";
        await expect(writer.reconcile()).rejects.toThrow(/incomplete/i);
        expect(await writer.snapshot()).toEqual(original);
        fault = "oversized";
        await expect(writer.reconcile()).rejects.toThrow(/incomplete/i);
        expect(await writer.snapshot()).toEqual(original);
        await writer.close();
        file.close(first);

        fault = undefined;
        const storage = createSQLiteChangeStore(file.open(), "pages");
        const changes = await collect(ws.changes({ storage, after: initial.cursor, mode: "once", pageSize: 1 }));
        expect(changes).toMatchObject([{ source: "reconcile", type: "removed", kind: "tags", id: removed.id }]);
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

    it.each(["replay", "once"] as const)("keeps damage beyond a %s reader's fixed head out of the last page", async (mode) => {
        const { ws, mock, storage, db } = await setup({ seed: {
            tags: Array.from({ length: 120 }, (_, i) => ({ name: `tag${i}` })),
        } });
        const writer = ws.changes({ storage });
        const first = await writer.reconcile();
        const reader = ws.changes({ storage, mode });
        expect((await reader.next()).done).toBe(false);
        mock.state.tags.pop();
        const later = await writer.reconcile();
        expect(later.cursor.sequence).toBe(first.cursor.sequence + 1);
        db.prepare("UPDATE clockify_change_log SET event = '{}' WHERE stream = ? AND sequence = ?")
            .run(later.cursor.stream, later.cursor.sequence);
        const rest = await collect(reader);
        expect(rest.at(-1)?.cursor).toEqual(first.cursor);
        expect(rest).toHaveLength(first.total - 1);
        const next = ws.changes({ storage, after: first.cursor, mode: "replay" });
        await expect(next.next()).rejects.toMatchObject({ name: "ChangeCursorError", reason: "gap" });
        await writer.close();
    });

    it("cancels a consumer blocked on storage while close still drains that read", async () => {
        const { ws, storage } = await setup();
        const started = barrier();
        const release = barrier();
        const controller = new AbortController();
        const reader = ws.changes({
            mode: "replay", signal: controller.signal,
            storage: {
                ...storage,
                async read(...args) {
                    started.release();
                    await release.open;
                    return storage.read(...args);
                },
            },
        });
        const pending = reader.next();
        await started.open;
        const reason = new Error("cancel stalled read");
        controller.abort(reason);
        const closed = vi.fn();
        const draining = reader.close().then(closed);
        try {
            await expect(pending).rejects.toBe(reason);
            expect(closed).not.toHaveBeenCalled();
        } finally {
            release.release();
            await draining;
        }
        expect(closed).toHaveBeenCalledOnce();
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

    it("rejects a reordered publication even with contiguous sequence numbers", async () => {
        const { ws, storage, db } = await setup();
        const writer = ws.changes({ storage });
        const initial = await writer.reconcile();
        const { changes } = await storage.read(ws.workspaceId, null, initial.total);
        const alternate = createSQLiteChangeStore(db, "other-producer");
        const reversed = [...changes].reverse().map((change, index) => ({
            ...change, cursor: { stream: "reordered", sequence: index + 1 },
        }));
        await expect(alternate.commit(ws.workspaceId, null, reversed)).rejects.toMatchObject({ reason: "gap" });
        expect((await alternate.load(ws.workspaceId)).cursor).toBeNull();
        await writer.close();
    });

    it("rejects a duplicate key at a custom page boundary before exposing the duplicate", async () => {
        const seed = { tags: Array.from({ length: 150 }, (_, i) => ({ name: `tag ${i}` })) };
        const { ws, storage } = await setup({ seed });
        const writer = ws.changes({ storage });
        await writer.reconcile();
        await writer.close();
        let prior: RecordChange | undefined;
        const replay = ws.changes({
            mode: "replay",
            storage: {
                ...storage,
                async read(...args) {
                    const page = await storage.read(...args);
                    const first = page.changes[0];
                    if (prior && first) {
                        return { ...page, changes: [{ ...prior, cursor: first.cursor }, ...page.changes.slice(1)] };
                    }
                    prior = page.changes.at(-1);
                    return page;
                },
            },
        });
        const received = new Set<string>();
        async function consume() {
            for await (const row of replay) {
                const key = row.kind + "/" + row.id;
                expect(received.has(key)).toBe(false);
                received.add(key);
            }
        }
        await expect(consume()).rejects.toMatchObject({ reason: "gap" });
        expect(received.size).toBeGreaterThan(0);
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
