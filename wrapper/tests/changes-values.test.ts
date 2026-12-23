import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it, onTestFinished } from "vitest";

import { createSQLiteChangeStore } from "../changes.js";
import { createClockifyClient } from "../create-client.js";
import { validateChangeData } from "../internal/change-value.js";
import { createSQLiteAdapter } from "../sync-sqlite.js";
import { createSync, type SyncKind } from "../sync.js";

import { collect, message, token } from "./changes-fixtures.js";

const workspaceId = "a".repeat(24);
const other = "e".repeat(24);
const tag = { id: "b".repeat(24), workspaceId, name: "Original", archived: false };
const entry = {
    id: "2".repeat(24), workspaceId, userId: "c".repeat(24), description: "", billable: false,
    isLocked: false, type: "REGULAR", timeInterval: { start: "2026-12-10T11:00:00Z", duration: null, end: null },
    projectId: null, taskId: null, tagIds: null, costRate: null, hourlyRate: null,
};

function retained(name: string, index: number) {
    const file = new URL("../../spec/evidence/cassettes/elevation/" + name + ".json", import.meta.url);
    const capture = JSON.parse(readFileSync(file, "utf8")) as { rows: { response: Record<string, unknown> }[] };
    return capture.rows[index]!.response;
}

function fixture(workspace: Record<string, unknown> = {}, tasksInBothLists = false) {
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
            const excluded = url.searchParams.get("archived") === "true" || (url.searchParams.get("is-active") === "false" && !tasksInBothLists);
            const data = collection === workspaceId ? { ...workspace, id: workspaceId } : excluded ? [] : rows[collection] ?? [];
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

it("rejects a task status that is no text and malformed entry intervals before initializing a mirror", async () => {
    const { ws, rows } = fixture();
    const feed = ws.changes();
    const tasks = rows.tasks!;
    rows.tasks = [{ ...tasks[0] as object, status: 1 }];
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

it("reads an entry of each documented type into the change feed", async () => {
    const { ws, rows } = fixture();
    const feed = ws.changes();
    rows["time-entries"] = ["REGULAR", "BREAK", "HOLIDAY", "TIME_OFF"].map((type, index) => ({ ...entry, id: String(index).repeat(24), type }));
    await feed.reconcile();
    const { records } = await feed.snapshot();
    expect(records.flatMap(({ kind, data }) => (kind === "timeEntries" ? [data.type] : [])).sort())
        .toEqual(["BREAK", "HOLIDAY", "REGULAR", "TIME_OFF"]);
    rows["time-entries"] = [{ ...entry, type: 1 }];
    await expect(feed.reconcile()).rejects.toThrow(/timeEntries/);
    await feed.close();
});

it("keeps an omitted description distinct from an explicit null or empty string through replay", async () => {
    const { ws, rows } = fixture();
    const storage = store();
    const feed = ws.changes({ storage });
    const first = await feed.reconcile();
    const created = retained("capabilities-fields-baseline-20261213060435134", 7);
    expect(created.description).toBeNull();
    const entry = { ...created, workspaceId, userId: "c".repeat(24) };
    rows["time-entries"] = [entry];
    const second = await feed.reconcile();
    expect(second.changes).toBe(1);
    const missing: Record<string, unknown> = { ...entry };
    delete missing.description;
    for (const invalid of [missing, { ...entry, description: false }]) {
        rows["time-entries"] = [invalid];
        await expect(feed.reconcile()).rejects.toThrow(/timeEntries/);
        expect((await feed.snapshot()).cursor).toEqual(second.cursor);
    }
    rows["time-entries"] = [{ ...entry, description: "" }];
    expect((await feed.reconcile()).changes).toBe(1);
    expect((await feed.reconcile()).changes).toBe(0);
    await feed.close();
    expect(await collect(ws.changes({ storage, mode: "replay", after: first.cursor }))).toMatchObject([
        { kind: "timeEntries", type: "created", after: { description: null } },
        { kind: "timeEntries", type: "updated", before: { description: null }, after: { description: "" } },
    ]);
});

it("withholds malformed relationship updates and publishes the repaired links together", async () => {
    const { ws, rows } = fixture();
    rows["time-entries"] = [entry];
    const storage = store();
    const feed = ws.changes({ storage });
    const { cursor } = await feed.reconcile();
    const original = await feed.snapshot();
    const current = original.records.find(row => row.kind === "tasks")!;
    const task = { ...current.data, assigneeIds: [entry.userId], userGroupIds: [] };
    const linked = {
        ...entry, tagIds: [tag.id], projectId: current.data.projectId, taskId: current.id,
        hourlyRate: { amount: 12500, currency: "USD" }, customFieldValues: [{ value: ["a", "b"] }],
    };
    rows.tasks = [task];
    for (const patch of [
        { tagIds: tag.id }, { tagIds: [null] }, { projectId: { id: linked.projectId } },
        { taskId: 99 }, { hourlyRate: 12500 }, { costRate: { amount: "9" } },
        { customFieldValues: [false] }, { timeInterval: { ...entry.timeInterval, offStart: "0" } },
    ]) {
        rows["time-entries"] = [{ ...linked, ...patch }];
        await expect(feed.reconcile()).rejects.toThrow(/timeEntries/);
        expect(await feed.snapshot()).toEqual(original);
    }
    rows["time-entries"] = [linked];
    for (const patch of [{ assigneeIds: 23 }, { userGroupIds: [{ id: other }] }]) {
        rows.tasks = [{ ...task, ...patch }];
        await expect(feed.reconcile()).rejects.toThrow(/tasks/);
    }
    expect((await storage.read(workspaceId, cursor, 10)).changes).toEqual([]);
    rows.tasks = [task];
    expect(await feed.reconcile()).toMatchObject({ changes: 2, revision: 2 });
    await feed.close();
    const changes = await collect(ws.changes({ storage, mode: "replay", after: cursor }));
    const [assignment, link] = changes;
    if (assignment?.kind !== "tasks" || link?.kind !== "timeEntries" || link.type !== "updated") {
        throw new Error("Missing assignment or entry change.");
    }
    expect(assignment.after?.assigneeIds?.filter(Boolean)).toEqual([entry.userId]);
    expect(link.before.tagIds).toBeNull();
    expect(link.after.tagIds?.map(id => id.toUpperCase())).toEqual([tag.id.toUpperCase()]);
    expect(link.after.hourlyRate?.amount).toBe(12500);
});

it("checks the previous value on replay even if the current links are valid", async () => {
    const { ws, rows } = fixture();
    const storage = store();
    rows["time-entries"] = [entry];
    const writer = ws.changes({ storage });
    const { cursor } = await writer.reconcile();
    rows["time-entries"] = [{ ...entry, tagIds: [tag.id] }];
    await writer.reconcile();
    await writer.close();
    const damaged = structuredClone(await storage.read(workspaceId, cursor, 1));
    const change = damaged.changes[0];
    if (change?.type !== "updated") throw new Error("Missing update.");
    Object.assign(change.before, { tagIds: tag.id });
    const replay = ws.changes({
        storage: { ...storage, read: () => Promise.resolve(damaged) }, mode: "replay", after: cursor,
    });
    await expect(replay.next()).rejects.toThrow(/timeEntries/);
    expect(await collect(ws.changes({ storage, mode: "replay", after: cursor }))).toMatchObject([
        { type: "updated", before: { tagIds: null }, after: { tagIds: [tag.id] } },
    ]);
});

it("retains nullable workspace locks and membership rates from workspace reads", async () => {
    const { workspaceSettings } = retained("capabilities-assignments-20261213022022951", 0);
    const { memberships } = retained("capabilities-access-20261213065314687", 0);
    const { ws } = fixture({ workspaceSettings, memberships });
    const changes = await collect(ws.changes({ mode: "once" }));
    const workspace = changes.find(change => change.kind === "workspace");
    expect(workspace?.after?.workspaceSettings).toMatchObject({
        lockTimeEntries: null, lockTimeZone: null, automaticLock: null,
    });
    expect(typeof workspace?.after?.workspaceSettings?.entityCreationPermissions?.whoCanCreateTasks).toBe("string");
    expect(workspace?.after?.memberships).toContainEqual(expect.objectContaining({ costRate: null, hourlyRate: null }));
});

it("preserves nested creation rules and extensions, refusing partial settings changes on malformed data", async () => {
    const policy = { value: "ADMINS", creators: [other] };
    const workspace = {
        features: ["CUSTOM_FIELDS"],
        workspaceSettings: {
            entityCreationPermissions: { whoCanCreateTasks: policy, whoCanCreateTags: "EVERYONE" },
            forceDescription: false, workingDays: ["MONDAY"], futureSetting: { enabled: true },
        },
        hourlyRate: { amount: 8000, currency: "USD" },
    };
    const { ws } = fixture(workspace);
    const feed = ws.changes({ intervalMs: false });
    const first = await feed.reconcile();
    const original = await feed.snapshot();
    expect(original.records.find(row => row.kind === "workspace")?.data).toMatchObject(workspace);
    const settings = workspace.workspaceSettings;
    for (const patch of [
        { forceDescription: "false" }, { workingDays: [1] },
        { entityCreationPermissions: { whoCanCreateTasks: { ...policy, creators: [false] } } },
    ]) {
        Object.assign(workspace, { workspaceSettings: { ...settings, ...patch } });
        await expect(feed.reconcile()).rejects.toThrow(/workspace/);
    }
    workspace.workspaceSettings = settings;
    Object.assign(workspace, { features: [1] });
    await expect(feed.reconcile()).rejects.toThrow(/workspace/);
    workspace.features = ["CUSTOM_FIELDS"];
    Object.assign(workspace.hourlyRate, { currency: 123 });
    await expect(feed.reconcile()).rejects.toThrow(/workspace/);
    expect(await feed.snapshot()).toEqual(original);
    workspace.hourlyRate.currency = "USD";
    expect(await feed.reconcile()).toMatchObject({ changes: 0, cursor: first.cursor });
    await feed.close();
});

describe.each([["one list", false], ["both lists", true]])("a state that Clockify added after this SDK, with the task in %s", (_, both) => {
    function later() {
        const world = fixture({}, both), user = world.rows.users![0] as object, task = world.rows.tasks![0] as object;
        world.rows.users = [{ ...user, status: "A_LATER_STATUS" }];
        world.rows.tasks = [{ ...task, status: "A_LATER_STATUS" }];
        world.rows["time-entries"] = [{ ...entry, type: "A_LATER_TYPE" }];
        return world;
    }
    const states = (records: readonly { kind: string; data: object }[]) =>
        Object.fromEntries(records.map(({ kind, data }) => [kind, (data as { status?: unknown }).status ?? (data as { type?: unknown }).type]));
    const expected = { users: "A_LATER_STATUS", tasks: "A_LATER_STATUS", timeEntries: "A_LATER_TYPE" };

    it("passes through the feed and its storage", async () => {
        const { ws } = later();
        const feed = ws.changes({ storage: store() });
        const { total } = await feed.reconcile();
        const { records } = await feed.snapshot();
        expect(states(records)).toMatchObject(expected);
        for (let i = 0; i < total; i++) expect((await feed.next()).value).toMatchObject({ type: "created" });
        expect((await feed.reconcile()).changes).toBe(0);
        await feed.close();
    });

    it("passes through sync, also when a delivery refreshes only the tasks", async () => {
        const { ws } = later();
        const db = new DatabaseSync(":memory:");
        onTestFinished(() => db.close());
        const sync = createSync(ws, createSQLiteAdapter(db));
        await sync.full();
        expect(states((await sync.snapshot()).records)).toMatchObject(expected);
        const receiver = sync.webhooks({ expectedToken: token });
        const task = { id: "f".repeat(24), projectId: "d".repeat(24) };
        expect(await receiver.receive(message("TASK_UPDATED", task))).toMatchObject({ status: 200 });
        expect(await sync.reconcile()).toMatchObject({ created: [], updated: [], removed: [] });
    });
});

it("still refuses a task list that ignores the filter for a status that the SDK knows", async () => {
    const { ws } = fixture({}, true);
    const feed = ws.changes();
    await expect(feed.reconcile()).rejects.toThrow(/Inconsistent tasks/);
    await feed.close();
});

it("follows a workspace that gets names which Clockify added after this SDK", async () => {
    const { ws, rows } = fixture({ features: ["CUSTOM_FIELDS", "A_LATER_FEATURE"], workspaceSettings: { durationFormat: "A_LATER_FORMAT" } });
    rows.users = [{ ...rows.users![0] as object, settings: { dateFormat: "MM/DD/YYYY", timeFormat: "HOUR24", timeZone: "UTC", theme: "A_LATER_THEME" } }];
    const feed = ws.changes({ intervalMs: false });
    await feed.reconcile();
    const { records } = await feed.snapshot();
    expect(records.find((row) => row.kind === "workspace")?.data).toMatchObject({
        features: ["A_LATER_FEATURE", "CUSTOM_FIELDS"], workspaceSettings: { durationFormat: "A_LATER_FORMAT" },
    });
    expect(records.find((row) => row.kind === "users")?.data).toMatchObject({ settings: { theme: "A_LATER_THEME" } });
    await feed.close();
});

it.each([
    ["users", { roles: ["manager"] }],
    ["users", { customFields: [null] }],
    ["projects", { timeEstimate: { active: "yes", resetOption: null } }],
    ["projects", { memberships: [{ userId: { id: other } }] }],
    ["clients", { ccEmails: "one address" }],
    ["custom-fields", { projectDefaultValues: [{ value: [1] }] }],
    ["custom-fields", { allowedValues: [{ name: "value" }] }],
] as const)("refuses malformed nested %s values before publishing a new mirror", async (collection, patch) => {
    const { ws, rows } = fixture();
    rows.clients = [{ ...tag, email: null, ccEmails: null }];
    rows[collection] = [Object.assign({}, rows[collection]![0], patch)];
    const feed = ws.changes();
    await expect(feed.reconcile()).rejects.toThrow(/change data/);
    expect(await feed.snapshot()).toEqual({ revision: 0, records: [], cursor: null });
    await feed.close();
});

it("accepts every whole record of the recorded lists", () => {
    const folder = new URL("../../spec/evidence/recordings/", import.meta.url), workspace = "/workspaces/{workspaceId}";
    // These files hold no list of clients or tags.
    const kinds: Record<string, SyncKind> = {
        [workspace + "/custom-fields"]: "customFields", [workspace + "/projects"]: "projects",
        [workspace + "/projects/{projectId}/tasks"]: "tasks", [workspace + "/users"]: "users",
        [workspace + "/user/{userId}/time-entries"]: "timeEntries",
    };
    const checked = new Map<SyncKind, number>(), refused: string[] = [];
    // Only these files keep replies whole. A few of their lists show some fields only, and those records have no name or no interval.
    for (const file of readdirSync(folder).filter((name) => /^live-(?!.*validation).*\.json$/.test(name))) {
        const { rows } = JSON.parse(readFileSync(new URL(file, folder), "utf8")) as { rows: {
            method: string; path: string; status: number; request?: { query?: Record<string, string> }; response: Record<string, unknown>[];
        }[] };
        for (const [index, { method, path, status, request, response }] of rows.entries()) {
            const kind = method === "GET" && status === 200 ? kinds[path] : undefined;
            if (!kind || !Array.isArray(response) || request?.query?.hydrated === "true") continue;
            for (const record of response.filter((item) => (kind === "timeEntries" ? item.timeInterval : item.name) !== undefined)) {
                const { activeWorkspace: _active, defaultWorkspace: _default, ...data } = record;
                checked.set(kind, (checked.get(kind) ?? 0) + 1);
                try {
                    validateChangeData(kind, data);
                } catch {
                    refused.push(`${file} row ${index}: ${JSON.stringify(data)}`);
                }
            }
        }
    }
    expect(refused).toEqual([]);
    for (const kind of Object.values(kinds)) expect(checked.get(kind), kind).toBeGreaterThan(20);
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
