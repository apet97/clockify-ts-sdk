import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { createMockClockifyServer, MOCK_ROLE_FIXTURES as fx, type MockClockifyServer } from "../../testkit/index.mjs";
import { createClockifyClient } from "../create-client.js";
import { CAPABILITY_PROFILES } from "../internal/capability-data.js";
import {
    MemoryPlanJournal, MutationPlanError, PlanJournalError, resolveMutation, type ApplyOptions,
    type PlanJournal, type WorkspaceChange, type WorkspacePlan,
} from "../plan.js";

const matrix = fileURLToPath(new URL("../../spec/evidence/role-access-matrix.json", import.meta.url));
const projectId = fx.projects.public.id;
const body = { start: "2026-02-01T10:00:00Z", end: "2026-02-01T10:30:00Z", description: "A shift", projectId };
const create = (key = "shift-1") => ({ action: "timeEntries.create", key, body: { ...body, description: key } } as const);
const update = {
    action: "timeEntries.update", key: "correct", path: { timeEntryId: fx.entries.own.id }, patch: { description: "Corrected" },
} as const;
const remove = { action: "timeEntries.delete", key: "remove", path: { timeEntryId: fx.entries.other.id } } as const;
let server: MockClockifyServer;

async function setup(options: {
    transport?: typeof fetch; failRequest?: NonNullable<Parameters<typeof createMockClockifyServer>[0]>["failRequest"];
} = {}) {
    server = createMockClockifyServer({
        roleProfile: { matrix, role: "owner", profile: "a", now: "2026-12-16T12:00:00Z" },
        ...(options.failRequest && { failRequest: options.failRequest }),
    });
    const baseUrl = await server.listen();
    const client = createClockifyClient({
        apiKey: "mock", baseUrl, ...(options.transport && { fetch: options.transport }),
    });
    const ws = client.workspace(server.workspaceId).withContext({ userId: server.userId, role: "owner", region: "global" });
    return { ws, client };
}

afterEach(async () => { await server.close(); });
const writes = () => server.requests.filter((r) => r.method !== "GET");
const roundTrip = (plan: WorkspacePlan) => JSON.parse(JSON.stringify(plan)) as WorkspacePlan;

describe("reviewing a workspace plan", () => {
    it("presents safe replacements alongside creates, deletes and no-ops and preserves untouched values", async () => {
        const { ws } = await setup();
        const before = structuredClone(server.state.entries);
        const noop = { action: "tags.update", key: "noop", path: { tagId: fx.tag.id }, patch: { name: fx.tag.name } } as const;
        const plan = await ws.plan([create(), update, remove, noop]);
        expect(writes()).toEqual([]);
        expect(plan.counts).toEqual({ creates: 1, updates: 1, deletes: 1, mutations: 3, unchanged: 1, restricted: 0 });
        expect(plan.items[1]).toMatchObject({
            before: before[0], changed: ["description"], request: { body: { description: "Corrected", taskId: fx.tasks.joined.id } },
        });
        expect(plan.items[2]?.before).toEqual(before[1]);
        const results: string[] = [];
        const result = await ws.apply(roundTrip(plan), {
            budget: 3, onProgress: (item) => { results.push(item.status); },
        });
        expect(result).toMatchObject({ complete: true, applied: 3, skipped: 0, unchanged: 1 });
        expect(results).toEqual(["applied", "applied", "applied", "unchanged"]);
        expect(writes().map((r) => r.method)).toEqual(["POST", "PUT", "DELETE"]);
        expect(server.state.entries).toHaveLength(before.length);
        expect(server.state.entries[0]).toMatchObject({ description: "Corrected", taskId: fx.tasks.joined.id });
        expect(server.state.entries.some((row) => row.id === fx.entries.other.id)).toBe(false);
        expect(await ws.apply(plan, { budget: 3 })).toMatchObject({ complete: true, applied: 0, skipped: 3, unchanged: 1 });
        expect(writes()).toHaveLength(3);
    });

    it("takes an immutable snapshot before the first read and rejects changed serialized plans", async () => {
        const { ws } = await setup();
        const original = { ...create(), body: { ...body } };
        const planning = ws.plan([original]);
        original.body.description = "Edited later";
        const plan = await planning;
        expect(plan.items[0]?.request.body?.description).toBe("A shift");
        expect(Object.isFrozen(plan.items[0]?.request.body)).toBe(true);
        const tampered = roundTrip(plan);
        tampered.items[0]!.request.body!.description = "Changed";
        await expect(ws.apply(tampered, { budget: 1 })).rejects.toMatchObject({ code: "invalid" });
        await expect(ws.withContext({ userId: fx.otherUserId }).apply(plan, { budget: 1 })).rejects.toMatchObject({ code: "scope" });
        expect(writes()).toEqual([]);
    });

    it("rejects bad inputs, duplicate keys and multiple replacements of one record before reading anything", async () => {
        const { ws } = await setup();
        await expect(ws.plan([update, { ...create(), key: " " }])).rejects.toThrow(TypeError);
        await expect(ws.plan([create(), create()])).rejects.toMatchObject({ code: "duplicate" });
        await expect(ws.plan([update, { ...update, key: "another" }])).rejects.toBeInstanceOf(MutationPlanError);
        await expect(ws.plan([{ ...create(), action: "workspaces.delete" } as unknown as WorkspaceChange])).rejects.toThrow();
        expect(server.requests).toHaveLength(0);
        expect(await ws.apply(await ws.plan([]), { budget: 0 })).toMatchObject({ complete: true, results: [] });
        expect(server.requests).toHaveLength(0);
    });

    it("rejects over-budget and invalid budgets without consulting the journal or dispatching a call", async () => {
        const { ws } = await setup();
        const plan = await ws.plan([create(), create("other")]);
        const count = server.requests.length;
        for (const budget of [0, 1, 2.5, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
            await expect(ws.apply(plan, { budget })).rejects.toMatchObject({ code: "budget" });
        }
        expect(server.requests).toHaveLength(count);
        expect(await ws.planJournal.read(plan.items[0]!.journalKey)).toBeUndefined();
    });

    it("flags exact role restrictions, required fields and approved rows, refusing the whole plan", async () => {
        const { ws } = await setup();
        const profile = CAPABILITY_PROFILES.find((p) => p.settings.lockTimeEntries !== null)!;
        const member = ws.withContext({ ...profile, role: "member" });
        const plan = await member.plan([create(), { ...update, entity: { approved: true } }]);
        expect(plan.counts.restricted).toBe(2);
        expect(plan.items[0]?.capability).toMatchObject({ status: "restricted", evidence: "observed" });
        expect(plan.items[1]?.restriction).toMatch(/approved/);
        await expect(member.apply(plan, { budget: 2 })).rejects.toMatchObject({ code: "restricted" });
        const missing = await ws.plan([{ ...create(), body: { start: body.start, end: body.end } }]);
        expect(missing.items[0]?.restriction).toMatch(/project/);
        expect(writes()).toEqual([]);
    });

    it("rechecks fresh settings and existing records before applying the first change", async () => {
        const { ws } = await setup();
        const single = await ws.plan([create()]);
        server.workspace!.workspaceSettings.forceTags = true;
        await expect(ws.apply(single, { budget: 1 })).rejects.toMatchObject({ code: "restricted" });
        server.workspace!.workspaceSettings.forceTags = false;
        const mixed = await ws.plan([create(), update]);
        server.state.entries[0]!.description = "Edited elsewhere";
        await expect(ws.apply(mixed, { budget: 2 })).rejects.toMatchObject({ code: "stale", key: "correct" });
        expect(writes()).toEqual([]);
    });
});

describe("journaled execution", () => {
    it("reopens a saved plan after progress throws and never posts a committed create again", async () => {
        const { ws, client } = await setup();
        const plan = await ws.plan(Array.from({ length: 52 }, (_, i) => create("row-" + String(i))));
        const stopping: ApplyOptions = {
            budget: 52, onProgress(item) { if (item.position === 17) throw new Error("Interrupted"); },
        };
        await expect(ws.apply(plan, stopping)).rejects.toThrow("Interrupted");
        expect(writes()).toHaveLength(17);
        const next = client.workspace(server.workspaceId).withContext({ userId: server.userId });
        const result = await next.apply(roundTrip(plan), { budget: 52 });
        expect(result).toMatchObject({ applied: 35, skipped: 17, complete: true });
        const ids = result.results.map((row) => row.entityId);
        expect(new Set(ids).size).toBe(52);
        expect(server.state.entries.filter((row) => ids.includes(String(row.id)))).toHaveLength(52);
        const requests = server.requests.length;
        expect(await ws.apply(plan, { budget: 52 })).toMatchObject({ applied: 0, skipped: 52 });
        expect(server.requests).toHaveLength(requests);
    });

    it("stops when a successful POST loses its response until an operator verifies that entry", async () => {
        let lose = true;
        const { ws } = await setup({
            transport: async (input, options) => {
                const req = new Request(input, options);
                const response = await fetch(req);
                if (req.method === "POST" && lose) {
                    lose = false;
                    await response.arrayBuffer();
                    throw new Error("The response was lost.");
                }
                return response;
            },
        });
        const plan = await ws.plan([create(), create("shift-2")]);
        const first = await ws.apply(plan, { budget: 2, readBack: false });
        expect(first.complete).toBe(false);
        expect(first.results).toHaveLength(1);
        const uncertain = first.results[0]!;
        expect(uncertain.status).toBe("reconcile");
        const entry = server.state.entries.find((e) => e.description === "shift-1")!;
        expect(entry.id).toBeTruthy();
        const second = await ws.apply(plan, { budget: 2, readBack: false });
        expect(second.results[0]?.status).toBe("reconcile");
        expect(writes()).toHaveLength(1);
        await resolveMutation(ws.planJournal, uncertain.journalKey, uncertain.record!, { outcome: "applied", entityId: String(entry.id) });
        expect(await ws.apply(plan, { budget: 2 })).toMatchObject({ complete: true, applied: 1, skipped: 1 });
        expect(writes()).toHaveLength(2);
    });

    it("treats an unidentifiable or inconsistent create response as ambiguous", async () => {
        const { ws } = await setup({
            transport: async (input, init) => {
                const request = new Request(input, init);
                return request.method === "POST" ? Response.json({}, { status: 201 }) : fetch(request);
            },
        });
        const plan = await ws.plan([create()]);
        const first = await ws.apply(plan, { budget: 1, readBack: false });
        expect(first.results[0]).toMatchObject({ status: "reconcile", record: { state: "reconcile" } });
        expect((await ws.apply(plan, { budget: 1, readBack: false })).complete).toBe(false);
    });

    it("does not dispatch again after the server accepts a write and the journal fails to finalize it", async () => {
        const { ws } = await setup();
        const memory = new MemoryPlanJournal();
        const journal: PlanJournal = {
            read: (key) => memory.read(key),
            compareAndSet(key, revision, row) {
                if (row.state === "committed") throw new Error("Storage offline");
                return memory.compareAndSet(key, revision, row);
            },
        };
        const plan = await ws.plan([create()]);
        await expect(ws.apply(plan, { budget: 1, journal })).rejects.toBeInstanceOf(PlanJournalError);
        expect((await ws.apply(plan, { budget: 1, journal })).results[0]).toMatchObject({
            status: "reconcile", record: { state: "pending" },
        });
        expect(writes()).toHaveLength(1);
    });

    it("keeps a create answered with 400 unresolved and never sends it again (AM-4)", async () => {
        let reject = true;
        const { ws } = await setup({ failRequest: ({ method }) => method === "POST" && reject ? 400 : undefined });
        const plan = await ws.plan([create()]);
        const first = await ws.apply(plan, { budget: 1, readBack: false });
        expect(first.results[0]?.status).toBe("reconcile");
        expect(writes()).toHaveLength(1);
        reject = false;
        expect((await ws.apply(plan, { budget: 1, readBack: false })).results[0]?.status).toBe("reconcile");
        expect(writes()).toHaveLength(1);
    });

    it("detects a reused key with different content before writing any item in the next batch", async () => {
        const { ws } = await setup();
        await ws.apply(await ws.plan([create()]), { budget: 1 });
        const next = await ws.plan([create("fresh"), { ...create(), body: { ...body, description: "unexpected" } }]);
        await expect(ws.apply(next, { budget: 2 })).rejects.toMatchObject({ code: "fingerprint-mismatch" });
        expect(writes()).toHaveLength(1);
    });

    it("lets only one concurrent apply claim the same create", async () => {
        const { ws } = await setup();
        const plan = await ws.plan([create()]);
        const results = await Promise.all([ws.apply(plan, { budget: 1 }), ws.apply(plan, { budget: 1 })]);
        expect(results.reduce((n, r) => n + r.applied, 0)).toBe(1);
        expect(writes()).toHaveLength(1);
        expect(await ws.apply(plan, { budget: 1 })).toMatchObject({ complete: true, skipped: 1 });
    });
});
