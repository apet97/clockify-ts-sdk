import { DatabaseSync } from "node:sqlite";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import { seedWorkspace, type SeedWorkspaceOptions } from "../../testkit/index.mjs";
import { createClockifyClient } from "../create-client.js";
import { createSQLiteAdapter } from "../sync-sqlite.js";
import { createSync, type SyncOptions, type SyncRecord, type SyncResult, type SyncStorage } from "../sync.js";
import { CLOCKIFY_SIGNATURE_HEADER, CLOCKIFY_WEBHOOK_EVENT_HEADER } from "../webhooks.js";

const expectedToken = "demo-delivery";
const delivery = (event: string, data: unknown, token = expectedToken) => ({
    headers: { [CLOCKIFY_WEBHOOK_EVENT_HEADER]: event, [CLOCKIFY_SIGNATURE_HEADER]: token },
    payload: JSON.stringify(data),
});

async function setup(options: SeedWorkspaceOptions = {}, config: SyncOptions = {}, transport?: typeof fetch) {
    const mock = seedWorkspace(options);
    const db = new DatabaseSync(":memory:");
    onTestFinished(async () => {
        db.close();
        await mock.close();
    });
    const client = createClockifyClient({
        apiKey: "mock", baseUrl: await mock.listen(), retryPolicy: false, ...(transport && { fetch: transport }),
    });
    const ws = client.workspace(mock.workspaceId);
    const storage = createSQLiteAdapter(db);
    const sync = createSync(ws, storage, config);
    const results: SyncResult[] = [];
    const receiver = sync.webhooks({ expectedToken, onResult(result) { results.push(result); } });
    return { db, mock, ws, storage, sync, results, receiver };
}

describe("workspace sync", () => {
    it("scans all eight collections in small pages without dropping inactive or archived fixtures", async () => {
        const { sync, mock } = await setup({
            scenarios: ["archived", "locked", "multiple-currencies", "required-custom-fields", "dst"],
            seed: {
                entries: [{ timeInterval: { start: "2026-01-10T10:00:00Z", end: null } }],
                tasks: [{ projectId: "000000000000000000000a04", name: "Closed", status: "DONE" }],
            },
        }, { pageSize: 1 });
        const initial = await sync.full();
        const { records } = await sync.snapshot();
        const tables = {
            workspace: [mock.workspace], users: mock.state.users, projects: mock.state.projects, tasks: mock.tasks,
            tags: mock.state.tags, clients: mock.state.clients, timeEntries: mock.state.entries, customFields: mock.state.customFields,
        };
        expect(initial.created).toHaveLength(records.length);
        for (const [kind, data] of Object.entries(tables)) {
            const actual = records.filter((row) => row.kind === kind);
            expect(actual.map((row) => row.id).sort()).toEqual(data.map((item) => item.id).sort());
        }
        expect(mock.requests.some((row) => /page=2\b/.test(row.path))).toBe(true);
        expect(mock.requests.every((row) => row.method === "GET" && row.path.startsWith("/workspaces/" + mock.workspaceId))).toBe(true);
        expect(await sync.full()).toMatchObject({ revision: 1, created: [], updated: [], removed: [] });
    });

    // directory-custom-fields.json rows 43 to 47: Clockify gives the whole list for each page and page size.
    it.each([1, 2, 3, 4])("reads all three custom fields with a page size of %i, in sync and in the change feed", async (pageSize) => {
        const local = createClockifyEmulator({ rateLimit: false });
        const ws = createClockifyClient({ apiKey: "offline", fetch: local.fetch, retryPolicy: false }).workspace(local.workspaceId);
        for (const name of ["Site", "Shift", "Van"]) await ws.customFields.createForWorkspace({ name, type: "TXT", entityType: "TIMEENTRY", status: "VISIBLE" });
        const db = new DatabaseSync(":memory:");
        onTestFinished(() => db.close());
        const sync = createSync(ws, createSQLiteAdapter(db), { pageSize });
        await sync.full();
        const names = (rows: readonly SyncRecord[]) => rows.filter(({ kind }) => kind === "customFields").map(({ data }) => data.name).sort();
        expect(names((await sync.snapshot()).records)).toEqual(["Shift", "Site", "Van"]);
        const seen: unknown[] = [];
        for await (const { kind, after } of ws.changes({ mode: "once", pageSize })) if (kind === "customFields") seen.push(after?.name);
        expect(seen.sort()).toEqual(["Shift", "Site", "Van"]);
    });

    it("repairs local edits and omitted remote changes in one consistent revision", async () => {
        const { ws, sync, storage, mock } = await setup();
        await sync.full();
        const original = (await sync.snapshot()).records.find((row) => row.kind === "clients")!;
        await storage.commit(mock.workspaceId, 1, {
            upserts: [{ ...original, data: { ...original.data, name: "drift" } }], removals: [],
        });
        const tag = await ws.tags.create({ name: "Not delivered" });
        const vanished = mock.fixtures.entries.own.id;
        await ws.timeEntries.delete({ timeEntryId: vanished });
        const result = await sync.reconcile();
        expect(result).toMatchObject({
            source: "reconcile", revision: 3, created: [{ kind: "tags", id: tag.id }],
            updated: [{ kind: "clients", id: original.id }], removed: [{ kind: "timeEntries", id: vanished }],
        });
        expect((await sync.snapshot()).records).toContainEqual(original);
        expect((await sync.reconcile()).revision).toBe(result.revision);
    });

    it("keeps the last good revision on a denial, mixed workspace, malformed row, truncated scan or repeated page", async () => {
        let failed = false;
        const { sync, mock, storage, ws } = await setup({}, {}, async (input, init) => {
            if (failed && new URL(new Request(input, init).url).pathname.endsWith("/time-entries")) {
                return Response.json({ code: 501 }, { status: 403 });
            }
            return fetch(input, init);
        });
        await sync.full();
        const before = await sync.snapshot();
        mock.state.tags.length = 0;
        failed = true;
        await expect(sync.reconcile()).rejects.toMatchObject({ statusCode: 403 });
        failed = false;
        const project = mock.state.projects[0]!;
        project.workspaceId = "000000000000000000000012";
        await expect(sync.reconcile()).rejects.toThrow(/scope/);
        project.workspaceId = mock.workspaceId;
        const limited = createSync(ws, storage, { pageSize: 1, maxPages: 1 });
        await expect(limited.reconcile()).rejects.toThrow(/maxPages/);
        const first = mock.state.clients[0]!;
        mock.state.clients.push({ ...first });
        await expect(sync.reconcile()).rejects.toThrow(/Inconsistent clients/);
        mock.state.clients.pop();
        const task = mock.tasks[0]!;
        const old = task.id;
        task.id = "";
        await expect(sync.reconcile()).rejects.toThrow(/tasks/);
        task.id = old;
        expect(await sync.snapshot()).toEqual(before);
        expect((await sync.reconcile()).removed).toHaveLength(1);
    });

    describe("a list that changes between two pages", () => {
        type Entries = Awaited<ReturnType<typeof setup>>["mock"]["state"]["entries"];
        const newest = (entries: Entries) =>
            entries.find((entry) => (entry.timeInterval as { start: string }).start.startsWith("2026-03-05"))!;

        /** Five entries on three pages. `change` runs once, after the next answer for page 1. */
        async function changing(change: (entries: Entries) => void) {
            let armed = false;
            const world = await setup({
                seed: {
                    entries: Array.from({ length: 5 }, (_, index) => ({
                        timeInterval: { start: `2026-03-0${index + 1}T10:00:00Z`, end: `2026-03-0${index + 1}T11:00:00Z` },
                    })),
                },
            }, { pageSize: 2 }, async (input, init) => {
                const response = await fetch(input, init);
                const url = new URL(new Request(input, init).url);
                if (armed && url.pathname.includes(world.mock.userId + "/time-entries") && url.searchParams.get("page") === "1") {
                    armed = false;
                    change(world.mock.state.entries);
                }
                return response;
            });
            await world.sync.full();
            const stored = async () => (await world.sync.snapshot()).records.filter((row) => row.kind === "timeEntries").map((row) => row.id).sort();
            const live = () => world.mock.state.entries.map((entry) => entry.id).sort();
            return { ...world, stored, live, arm: () => { armed = true; } };
        }

        it("does not report a record as removed that a deletion moved to a page that was read already", async () => {
            const { sync, stored, live, arm } = await changing((entries) => {
                entries.splice(entries.indexOf(newest(entries)), 1);
            });
            const before = await stored();
            arm();
            const result = await sync.reconcile();
            expect(result.removed.filter(({ id }) => live().includes(id))).toEqual([]);
            // The deleted entry leaves the mirror with the next scan at the latest.
            await sync.reconcile();
            expect(await stored()).toEqual(live());
            expect(live()).toHaveLength(before.length - 1);
        });

        it("reads the list again when a new record moved one that was read already to the next page", async () => {
            const { sync, stored, live, arm } = await changing((entries) => {
                entries.push({ ...newest(entries), id: "e40000000000000000000001",
                    timeInterval: { start: "2026-03-06T10:00:00Z", end: "2026-03-06T11:00:00Z", duration: "PT1H" } });
            });
            arm();
            expect((await sync.reconcile()).created).toEqual([{ kind: "timeEntries", id: "e40000000000000000000001" }]);
            expect(await stored()).toEqual(live());
        });
    });

    it.each([
        ["clients", "active"], ["clients", "archived"], ["tags", "active"], ["tags", "archived"],
        ["projects", "active"], ["projects", "archived"], ["tasks", "active"], ["tasks", "archived"],
    ] as const)("keeps a record of %s that becomes %s while the scan reads", async (kind, to) => {
        let armed = false;
        const { sync, mock } = await setup({}, {}, async (input, init) => {
            const response = await fetch(input, init);
            if (armed && new URL(new Request(input, init).url).pathname.endsWith("/" + kind)) {
                armed = false;
                flip(to);
            }
            return response;
        });
        const record = kind === "tasks" ? mock.tasks[0]! : mock.state[kind][0]!;
        const flip = (state: "active" | "archived") => {
            Object.assign(record, kind === "tasks" ? { status: state === "active" ? "ACTIVE" : "DONE" } : { archived: state === "archived" });
        };
        flip(to === "active" ? "archived" : "active");
        await sync.full();
        armed = true;
        expect((await sync.reconcile()).removed).toEqual([]);
        expect(armed).toBe(false);
        expect((await sync.reconcile()).removed).toEqual([]);
        expect((await sync.snapshot()).records.find(({ id }) => id === record.id)?.data)
            .toMatchObject(kind === "tasks" ? { status: record.status } : { archived: record.archived });
    });

    it("rechecks concurrent versions and bounds retries when no writer wins", async () => {
        const { ws, mock, storage } = await setup();
        const commit = vi.fn<SyncStorage["commit"]>();
        const sync = createSync(ws, { ...storage, commit });
        commit.mockImplementationOnce(async (workspaceId, revision, batch) => {
            await storage.commit(workspaceId, revision, batch);
            await ws.tags.create({ name: "after contention" });
            return false;
        }).mockImplementation(storage.commit.bind(storage));
        expect(await sync.full()).toMatchObject({ created: [{ kind: "tags" }], revision: 2 });
        expect(commit).toHaveBeenCalledTimes(2);
        mock.state.tags.length = 0;
        commit.mockResolvedValue(false);
        await expect(sync.reconcile()).rejects.toThrow(/Concurrent/);
        expect((await sync.snapshot()).revision).toBe(2);
    });

    it("reads only the revision at the end of a scan without a change, and scans again when it moved", async () => {
        const { ws, storage } = await setup();
        const load = vi.fn(storage.load.bind(storage));
        const revision = vi.fn(storage.revision!.bind(storage));
        const sync = createSync(ws, { load, revision, commit: storage.commit.bind(storage) });
        await sync.full();
        load.mockClear();
        expect(await sync.reconcile()).toMatchObject({ revision: 1, created: [], updated: [], removed: [] });
        expect([load.mock.calls.length, revision.mock.calls.length]).toEqual([1, 1]);
        revision.mockResolvedValueOnce(2);
        await sync.reconcile();
        expect([load.mock.calls.length, revision.mock.calls.length]).toEqual([3, 3]);
    });

    it("resists an untrusted first event, then initializes from Clockify on a verified delivery", async () => {
        const { mock, receiver, results, sync } = await setup();
        const event = delivery("NEW_TAG", { id: mock.fixtures.tag.id, name: "incorrect" });
        expect(await receiver.receive(delivery("NEW_TAG", {}, "wrong"))).toMatchObject({ status: 401 });
        expect(await receiver.receive(delivery("NEW_TAG", { workspaceId: "different" }))).toMatchObject({ status: 500 });
        expect(await receiver.receive(delivery("NEW_TAG", null))).toMatchObject({ status: 500 });
        expect(await receiver.receive(delivery("UNKNOWN", {}))).toMatchObject({ status: 200 });
        expect(mock.requests).toHaveLength(0);
        expect(receiver).not.toHaveProperty("dispatch");
        expect(await receiver.receive(event)).toMatchObject({ status: 200 });
        expect(results[0]).toMatchObject({ source: "webhook", revision: 1 });
        expect((await sync.snapshot()).records.find((row) => row.id === mock.fixtures.tag.id)?.data.name).toBe(mock.fixtures.tag.name);
    });

    it("serializes concurrent stale and duplicate invalidations and only refreshes the relevant collection", async () => {
        const { mock, receiver, ws, sync, results } = await setup();
        await sync.full();
        const tag = await ws.tags.create({ name: "original" });
        await ws.tags.update({ tagId: tag.id, name: "current" });
        const start = mock.requests.length;
        const replies = await Promise.all(["TAG_DELETED", "NEW_TAG", "NEW_TAG"].map((event) => receiver.receive(delivery(event, tag))));
        expect(replies.map((r) => r.status)).toEqual([200, 200, 200]);
        expect(results.map((result) => result.revision)).toEqual([2]);
        expect(mock.requests.slice(start).every((request) => request.path.includes("/tags?"))).toBe(true);
        expect((await sync.snapshot()).records.find((row) => row.id === tag.id)?.data.name).toBe("current");
        await ws.tags.delete({ tagId: tag.id });
        await receiver.receive(delivery("TAG_UPDATED", tag));
        expect(results.at(-1)?.removed).toEqual([{ kind: "tags", id: tag.id }]);
    });

    it("reads one time for all the deliveries that wait for the same list", async () => {
        const { mock, receiver, sync, results } = await setup({
            seed: { entries: [{ timeInterval: { start: "2026-03-01T10:00:00Z", end: "2026-03-01T11:00:00Z" } }] },
        });
        await sync.full();
        const start = mock.requests.length;
        const own = mock.state.entries.find((entry) => entry.id === mock.fixtures.entries.own.id)!;
        const other = mock.state.entries.find((entry) => entry.userId !== mock.userId)!;
        const known = mock.state.entries.filter((entry) => entry.userId === mock.userId);
        expect(known.length).toBeGreaterThan(1);
        own.description = "retitled";
        const replies = await Promise.all(Array.from({ length: 60 }, (_, index) =>
            receiver.receive(delivery("TIME_ENTRY_UPDATED", index % 3 === 0 ? other : known[index % known.length]))));
        expect(new Set(replies.map((reply) => reply.status))).toEqual(new Set([200]));
        const paths = mock.requests.slice(start).map((request) => request.path.replace(/\?.*/, ""));
        // One read of each of the two users, and no read of the whole roster.
        expect(paths.sort()).toEqual([mock.userId, other.userId].map((id) => `/workspaces/${mock.workspaceId}/user/${id}/time-entries`).sort());
        expect(results.flatMap((result) => result.updated)).toEqual([{ kind: "timeEntries", id: own.id }]);
    });

    it("reads the workspace one time for the deletions of several projects and people that wait", async () => {
        const { mock, ws, storage } = await setup();
        const requestsFor = async (parents: number) => {
            const tasks: Awaited<ReturnType<typeof ws.tasks.create>>[] = [];
            for (let index = 0; index < parents; index++) {
                const project = await ws.projects.create({ name: `P${parents}-${index}` });
                tasks.push(await ws.tasks.create({ projectId: project.id!, name: "T" }));
            }
            const sync = createSync(ws, storage), onResult = vi.fn<(result: SyncResult) => void>();
            await sync.reconcile();
            const receiver = sync.webhooks({ expectedToken, onResult });
            for (const task of tasks) mock.tasks.splice(mock.tasks.findIndex(({ id }) => id === task.id), 1);
            const deleted = mock.state.projects.splice(mock.state.projects.findIndex(({ id }) => id === tasks[0]!.projectId), 1)[0]!;
            const start = mock.requests.length;
            const replies = await Promise.all([
                ...tasks.map((task) => receiver.receive(delivery("TASK_DELETED", task))), receiver.receive(delivery("PROJECT_DELETED", deleted)),
            ]);
            expect(new Set(replies.map(({ status }) => status))).toEqual(new Set([200]));
            expect(onResult).toHaveBeenCalledTimes(1);
            expect(onResult.mock.calls[0]![0].removed).toHaveLength(parents + 1);
            // The tasks of the first parent, the projects, and the tasks of each project that is left.
            const paths = mock.requests.slice(start).map(({ path }) => path.replace(/\?.*/, ""));
            expect(paths).toHaveLength(2 + mock.state.projects.length);
        };
        await requestsFor(2);
        await requestsFor(6);
    });

    it("reads for every delivery that shares a broad read again when another process commits first", async () => {
        const { ws, storage } = await setup();
        const known = await ws.projects.create({ name: "Known" });
        await createSync(ws, storage).full();
        const added = await ws.projects.create({ name: "Added" });
        const tasks = [await ws.tasks.create({ projectId: added.id!, name: "A" }), await ws.tasks.create({ projectId: known.id!, name: "B" })];
        // The other process read the new project before the tasks were made. With it, the first delivery needs only one list.
        const commit = vi.fn<SyncStorage["commit"]>(storage.commit.bind(storage)).mockImplementationOnce(async (workspaceId, revision, { upserts }) => {
            await storage.commit(workspaceId, revision, { upserts: upserts.filter(({ id }) => id === added.id), removals: [] });
            return false;
        });
        const sync = createSync(ws, { ...storage, commit }), receiver = sync.webhooks({ expectedToken });
        const replies = await Promise.all(tasks.map((task) => receiver.receive(delivery("NEW_TASK", task))));
        expect(replies.map(({ status }) => status)).toEqual([200, 200]);
        expect(commit).toHaveBeenCalledTimes(2);
        const ids = (await sync.snapshot()).records.map(({ id }) => id);
        expect(tasks.filter(({ id }) => !ids.includes(id!))).toEqual([]);
    });

    it("answers each waiting delivery with the failure of the read or of onResult that it shares", async () => {
        const { ws, storage, mock } = await setup();
        const sync = createSync(ws, storage);
        await sync.full();
        const onResult = vi.fn().mockRejectedValueOnce(new Error("store is down"));
        const receiver = sync.webhooks({ expectedToken, onResult, onError() { /* reported by the status */ } });
        const event = delivery("NEW_TAG", { id: mock.fixtures.tag.id });
        const failed = await Promise.all([receiver.receive(event), receiver.receive(event)]);
        expect(failed.map((reply) => reply.status)).toEqual([500, 500]);
        expect((await receiver.receive(event)).status).toBe(200);
        expect(onResult).toHaveBeenCalledTimes(2);
    });

    it("re-reads only the known parent and discovers new parents through the workspace", async () => {
        const { mock, sync, receiver, results } = await setup();
        await sync.full();
        const start = mock.requests.length;
        const entry = mock.state.entries.find((item) => item.id === mock.fixtures.entries.own.id)!;
        entry.description = "retitled";
        await receiver.receive(delivery("TIME_ENTRY_UPDATED", entry));
        expect(mock.requests.slice(start)).toHaveLength(1);
        expect(mock.requests.at(-1)?.path).toContain("/user/" + mock.userId + "/time-entries");
        expect(results[0]?.updated).toEqual([{ kind: "timeEntries", id: entry.id }]);
        const task = mock.tasks[0]!;
        task.name = "edited";
        await receiver.receive(delivery("TASK_UPDATED", task));
        expect(results.at(-1)?.updated).toEqual([{ kind: "tasks", id: task.id }]);
        const newUser = { ...mock.state.users[0], id: "000000000000000000009011" };
        mock.state.users.push(newUser);
        const moved = { ...entry, userId: newUser.id };
        Object.assign(entry, moved);
        await receiver.receive(delivery("TIME_ENTRY_SPLIT", moved));
        expect(results.at(-1)?.created).toContainEqual({ kind: "users", id: newUser.id });
        const before = mock.requests.length;
        await receiver.receive(delivery("TASK_DELETED", {}));
        expect(mock.requests.slice(before).some(({ path }) => path.includes("/projects?"))).toBe(true);
        expect((await sync.snapshot()).records.find((row) => row.id === entry.id)?.data.userId).toBe(newUser.id);
    });
});

describe("reconciliation boundaries", () => {
    it("treats list order as incidental only for known collection-valued fields", async () => {
        const { mock, sync } = await setup();
        const user = mock.state.users[0]!;
        user.roles = [{ role: "X", assignments: ["a", "b"] }, { role: "Y" }];
        mock.workspace.features = ["A", "B"];
        const settings = mock.workspace.workspaceSettings;
        settings.workingDays = ["WEDNESDAY", "MONDAY"];
        settings.approvalSettings = { approvalRoles: ["TEAM_MANAGER", "ADMIN"] };
        await sync.full();
        user.roles = [{ role: "Y" }, { role: "X", assignments: ["b", "a"] }];
        mock.workspace.features = ["B", "A"];
        settings.workingDays = ["MONDAY", "WEDNESDAY"];
        settings.approvalSettings = { approvalRoles: ["ADMIN", "TEAM_MANAGER"] };
        expect((await sync.reconcile()).updated).toEqual([]);
        user.roles = [{ role: "Y" }, { role: "X", assignments: ["b", "a", "a"] }];
        mock.workspace.features = ["A"];
        const result = await sync.reconcile();
        expect(result.updated.map((row) => row.kind).sort()).toEqual(["users", "workspace"]);
    });

    it("refuses a wrong-parent response before committing a webhook refresh", async () => {
        let corrupt = false;
        const { sync, receiver, mock } = await setup({}, {}, async (input, init) => {
            const response = await fetch(input, init);
            if (!corrupt || !new Request(input, init).url.includes("/time-entries?")) return response;
            const entries = await response.json() as Record<string, unknown>[];
            entries[0]!.userId = "000000000000000000003333";
            return Response.json(entries);
        });
        await sync.full();
        corrupt = true;
        const before = await sync.snapshot();
        expect(await receiver.receive(delivery("TIME_ENTRY_UPDATED", { userId: mock.userId }))).toMatchObject({ status: 500 });
        expect(await sync.snapshot()).toEqual(before);
        corrupt = false;
        const entry = mock.state.entries.find((item) => item.userId === mock.userId)!;
        entry.description = "newer";
        expect(await receiver.receive(delivery("TIME_ENTRY_UPDATED", entry))).toMatchObject({ status: 200 });
        expect((await sync.snapshot()).revision).toBe(2);
    });

    it("does not silently narrow the mirror when a member cannot list other users' entries", async () => {
        const { sync, mock } = await setup({ role: "member", profile: "d" });
        await expect(sync.full()).rejects.toMatchObject({ statusCode: 403 });
        expect(mock.requests.at(-1)?.status).toBe(403);
        expect(await sync.snapshot()).toEqual({ revision: 0, records: [] });
    });

    it("schedules repair after a failed scan and stops cleanly", async () => {
        const { ws, storage, mock } = await setup();
        const initial = createSync(ws, storage);
        await initial.full();
        await ws.tags.create({ name: "Missed" });
        const failure = new Error("storage unavailable");
        const load = vi.fn(storage.load.bind(storage)).mockRejectedValueOnce(failure);
        const sync = createSync(ws, { ...storage, load });
        const errors: unknown[] = [];
        let accept!: (value: SyncResult) => void;
        const completed = new Promise<SyncResult>((resolve) => { accept = resolve; });
        const schedule = sync.schedule({
            intervalMs: 5, onError(error) { errors.push(error); }, onResult: accept,
        });
        try {
            expect(await completed).toMatchObject({ source: "reconcile", created: [{ kind: "tags" }] });
            expect(errors).toEqual([failure]);
        } finally {
            await schedule.stop();
        }
        const count = mock.requests.length;
        await new Promise<void>((resolve) => setTimeout(resolve, 20));
        expect(mock.requests).toHaveLength(count);
    });

    it("can request cancellation from the handler and await its completion outside", async () => {
        const { ws, storage } = await setup();
        const sync = createSync(ws, storage);
        let entered!: () => void;
        let release!: () => void;
        const began = new Promise<void>((resolve) => { entered = resolve; });
        const hold = new Promise<void>((resolve) => { release = resolve; });
        let finished = false;
        const schedule = sync.schedule({
            intervalMs: 5,
            onResult: async () => {
                void schedule.stop();
                entered();
                await hold;
                finished = true;
            },
            onError: (error) => { throw error; },
        });
        try {
            await began;
            const stopped = schedule.stop();
            expect(finished).toBe(false);
            release();
            await stopped;
            expect(finished).toBe(true);
        } finally {
            release();
            await schedule.stop();
        }
    });

    it("rejects invalid limits before scanning or starting a timer", async () => {
        const { sync, mock, ws, storage } = await setup();
        for (const options of [{ maxPages: 0 }, { maxPages: 1.5 }, { pageSize: -1 }, { pageSize: 201 }]) {
            expect(() => createSync(ws, storage, options)).toThrow(RangeError);
        }
        for (const intervalMs of [0, 0.5, 2 ** 31, Number.NaN]) {
            expect(() => sync.schedule({ intervalMs, onError: vi.fn() })).toThrow(RangeError);
        }
        expect(mock.requests).toEqual([]);
    });
});
