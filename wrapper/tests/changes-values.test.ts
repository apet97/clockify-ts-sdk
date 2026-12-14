import { DatabaseSync } from "node:sqlite";

import { expect, it, onTestFinished } from "vitest";

import { createSQLiteChangeStore } from "../changes.js";
import { createClockifyClient } from "../create-client.js";

import { collect, message, token } from "./changes-fixtures.js";

const workspaceId = "a".repeat(24);
const other = "e".repeat(24);
const tag = { id: "b".repeat(24), workspaceId, name: "Original", archived: false };

function fixture() {
    const rows: Record<string, unknown[]> = {
        tags: [tag],
        users: [{
            id: "c".repeat(24), name: "Worker", status: "ACTIVE", activeWorkspace: other, defaultWorkspace: other,
        }],
        projects: [{
            id: "d".repeat(24), workspaceId, name: "Project", archived: false, billable: false, public: true,
            duration: null, costRate: null, hourlyRate: null,
            memberships: [{ userId: "c".repeat(24), costRate: null, hourlyRate: null }],
        }],
        tasks: [{
            id: "f".repeat(24), projectId: "d".repeat(24), name: "Task", billable: false, status: "ACTIVE",
            duration: null, costRate: null, hourlyRate: null,
        }],
        "custom-fields": [{ id: "1".repeat(24), workspaceId, name: "Field", description: null }],
    };
    const client = createClockifyClient({
        apiKey: "offline", maxRetries: 0, retryPolicy: false,
        fetch: (input, init) => {
            const url = new URL(new Request(input, init).url);
            const collection = url.pathname.split("/").at(-1)!;
            const excluded = url.searchParams.get("archived") === "true" || url.searchParams.get("is-active") === "false";
            const data = collection === workspaceId ? { id: workspaceId } : excluded ? [] : rows[collection] ?? [];
            return Promise.resolve(Response.json(data, { headers: { "Last-Page": "true" } }));
        },
    });
    return { rows, ws: client.workspace(workspaceId) };
}

function store() {
    const db = new DatabaseSync(":memory:");
    onTestFinished(() => db.close());
    return createSQLiteChangeStore(db, "fixture");
}

it.each(["memory", "sqlite"])("keeps the %s stream intact after a malformed successful response", async backend => {
    const { ws, rows } = fixture();
    const feed = ws.changes(backend === "sqlite" ? { storage: store() } : {});
    const first = await feed.reconcile();
    const original = await feed.snapshot();
    const receiver = feed.webhooks({ expectedToken: token });
    rows.tags = [{ id: tag.id }];
    expect(await receiver.receive(message("TAG_UPDATED", tag))).toMatchObject({ status: 500 });
    rows.tags = [{ ...tag, archived: "false" }];
    await expect(feed.reconcile()).rejects.toThrow(/tags/);
    expect(await feed.snapshot()).toEqual(original);

    rows.tags = [{ ...tag, name: "Corrected" }];
    expect(await feed.reconcile()).toMatchObject({ changes: 1, revision: 2 });
    for (let i = 0; i < first.total; i++) await feed.next();
    expect((await feed.next()).value).toMatchObject({
        type: "updated", before: tag, after: { name: "Corrected" }, cursor: { sequence: first.cursor.sequence + 1 },
    });
    await feed.close();
});

it("rejects unknown task status and malformed entry intervals before initializing a mirror", async () => {
    const { ws, rows } = fixture();
    const feed = ws.changes();
    const tasks = rows.tasks!;
    rows.tasks = [{ id: "f".repeat(24), projectId: "d".repeat(24), name: "Task", billable: false, status: "UNRECOGNIZED" }];
    await expect(feed.reconcile()).rejects.toThrow(/tasks/);
    rows.tasks = tasks;
    rows["time-entries"] = [{
        id: "2".repeat(24), workspaceId, userId: "c".repeat(24), description: "", billable: false,
        isLocked: false, type: "REGULAR", timeInterval: { start: false },
    }];
    await expect(feed.reconcile()).rejects.toThrow(/timeEntries/);
    expect(await feed.snapshot()).toEqual({ cursor: null, revision: 0, records: [] });
    await feed.close();
});

it("retains sparse list observations and rejects account preferences returned by storage", async () => {
    const { ws } = fixture();
    const storage = store();
    const feed = ws.changes({ storage });
    const first = await feed.reconcile();
    const snapshot = await feed.snapshot();
    const page = await storage.read(workspaceId, null, first.total);
    const user = page.changes.find(change => change.kind === "users");
    expect(user?.after).toEqual({ id: "c".repeat(24), name: "Worker", status: "ACTIVE" });
    const project = page.changes.find(change => change.kind === "projects");
    expect(project?.after).toMatchObject({
        name: "Project", duration: null, costRate: null, hourlyRate: null, memberships: [{ costRate: null, hourlyRate: null }],
    });
    expect(project?.after).not.toHaveProperty("color");
    expect(project?.after).not.toHaveProperty("template");
    expect(page.changes.find(change => change.kind === "tasks")?.after).toMatchObject({
        duration: null, costRate: null, hourlyRate: null,
    });
    expect(page.changes.find(change => change.kind === "customFields")?.after).toMatchObject({ description: null });
    await feed.close();

    const changes = page.changes.map(row => row.kind === "users" && row.type === "created"
        ? { ...row, after: { ...row.after, defaultWorkspace: other } } : row);
    const alternate = store();
    await expect(alternate.commit(workspaceId, null, changes)).rejects.toThrow(/users/);
    expect((await alternate.load(workspaceId)).cursor).toBeNull();
    const records = snapshot.records.map(row => row.kind === "users"
        ? { ...row, data: { ...row.data, activeWorkspace: other } } : row);
    const adapter = {
        ...storage,
        load: () => Promise.resolve({ ...snapshot, records }),
        read: () => Promise.resolve({ ...page, changes }),
    };
    const replay = ws.changes({ storage: adapter, mode: "replay" });
    await expect(replay.snapshot()).rejects.toThrow(/users/);
    await expect(replay.next()).rejects.toThrow(/users/);
});

it("observes a newly visible project membership rate and keeps the previous null", async () => {
    const { ws, rows } = fixture();
    const storage = store();
    const writer = ws.changes({ storage });
    const { cursor } = await writer.reconcile();
    const project = (await writer.snapshot()).records.find(row => row.kind === "projects")!;
    const setRate = (amount: unknown) => {
        rows.projects = [{
            ...project.data, memberships: [{ userId: "c".repeat(24), costRate: null, hourlyRate: { amount, currency: "USD" } }],
        }];
    };
    setRate("invalid");
    await expect(writer.reconcile()).rejects.toThrow(/projects/);
    expect((await writer.snapshot()).cursor).toEqual(cursor);
    setRate(1000);
    await writer.reconcile();
    await writer.close();
    expect(await collect(ws.changes({ storage, mode: "replay", after: cursor }))).toMatchObject([{
        kind: "projects", type: "updated",
        before: { memberships: [{ hourlyRate: null }] },
        after: { memberships: [{ hourlyRate: { amount: 1000, currency: "USD" } }] },
    }]);
});

it("rejects key-order-only updates on replay and resumes at the same cursor after repair", async () => {
    const { ws } = fixture();
    const storage = store();
    const writer = ws.changes({ storage });
    const { cursor, total } = await writer.reconcile();
    await writer.close();
    const initial = (await storage.read(workspaceId, null, total)).changes.find(row => row.kind === "tags");
    if (initial?.type !== "created") throw new Error("Missing initial tag.");
    const head = { ...cursor, sequence: cursor.sequence + 1 };
    const reordered = {
        ...initial, cursor: head, source: "reconcile" as const, revision: 2, type: "updated" as const,
        before: initial.after, after: { archived: false, name: tag.name, workspaceId, id: tag.id },
    };
    const adapter = { ...storage, read: () => Promise.resolve({ head, changes: [reordered] }) };
    await expect(ws.changes({ storage: adapter, after: cursor, mode: "replay" }).next()).rejects.toThrow(/unchanged/);
    await expect(storage.commit(workspaceId, cursor, [reordered])).rejects.toThrow(/unchanged/);
    expect((await storage.load(workspaceId)).cursor).toEqual(cursor);

    const renamed = { ...reordered, after: { ...reordered.after, name: "Renamed" } };
    expect(await storage.commit(workspaceId, cursor, [renamed])).toBe(true);
    expect(await storage.commit(workspaceId, cursor, [renamed])).toBe(false);
    const replay = ws.changes({ storage, after: cursor, mode: "replay" });
    expect(await collect(replay)).toEqual([renamed]);
});
