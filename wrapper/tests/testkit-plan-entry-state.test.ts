import { describe, expect, it, onTestFinished } from "vitest";

import { seedWorkspace } from "../../testkit/index.mjs";
import { createClockifyClient } from "../create-client.js";
import { createClockifyLag } from "../lag.js";
import type { WorkspacePlan } from "../plan.js";

import { noMatchingRecords } from "./create-searches.js";

const interval = { start: "2026-12-01T10:00:00Z", end: "2026-12-01T10:01:00Z", description: "Example" };
const action = "timeEntries.create";
const userId = "abc123".repeat(4);

function batch(role: "member" | "owner" = "member") {
    const mock = seedWorkspace({ role, scenarios: ["archived"], userId });
    const projectId = mock.fixtures.projects.public.id;
    const taskId = mock.fixtures.tasks.public.id;
    const project = mock.state.projects.find((row) => row.id === projectId)!;
    const task = mock.tasks.find((row) => row.id === taskId)!;
    const other = { ...task, id: "e".repeat(24) };
    const state = {
        ignore: false, plan: "TRIAL", writes: [] as string[], reads: [] as string[],
        /** Runs at each read of one record, with its ID. */
        onRead: (_id: string): void => undefined,
        /** The answers to the first creates. They create nothing. */
        refusals: [] as Array<() => Response>,
    };
    const prefix = "/api/v1/workspaces/" + mock.workspaceId;
    const sdk = createClockifyClient({
        apiKey: "offline", retryPolicy: false,
        fetch: noMatchingRecords(async (input, init) => {
            const request = new Request(input, init);
            const path = new URL(request.url).pathname;
            if (request.method === "GET") {
                if (path === prefix) return Response.json({ ...mock.workspace, featureSubscriptionType: state.plan });
                state.reads.push(path.split("/").at(-1)!);
                state.onRead(path.split("/").at(-1)!);
                if (path === prefix + "/projects/" + projectId) return Response.json(project);
                for (const row of [task, other]) {
                    if (path === prefix + "/projects/" + projectId + "/tasks/" + String(row.id)) return Response.json(row);
                }
            }
            state.writes.push(request.method);
            if (path === prefix + "/projects/" + projectId + "/tasks/" + taskId && request.method === "PUT") {
                const body = await request.json() as Record<string, unknown>;
                // Clockify clears the people and groups that a task update leaves out (live-task-empty-lists.json).
                const stored = { assigneeIds: [], userGroupIds: [], ...body };
                if (!state.ignore) Object.assign(task, stored);
                return Response.json({ ...task, ...stored });
            }
            if (path === prefix + "/projects/" + projectId && request.method === "PUT") {
                if (!state.ignore) Object.assign(project, { archived: true });
                return Response.json({ ...project, archived: true });
            }
            if (path === prefix + "/time-entries" && request.method === "POST") {
                return state.refusals.shift()?.() ?? Response.json({ workspaceId: mock.workspaceId, id: "a".repeat(24) }, { status: 201 });
            }
            throw new Error("Unexpected request " + path);
        }),
    });
    const ws = sdk.workspace(mock.workspaceId).withContext({ recordedSettings: "0.11", role, userId });
    const entity = { managed: role === "owner" };
    const update = (status: "ACTIVE" | "DONE") => ({
        key: "change", action: "tasks.update", path: { projectId, taskId }, patch: { status }, entity,
    } as const);
    const log = { key: "linked", action, body: { ...interval, projectId, taskId } } as const;
    const archive = { key: "archive", action: "projects.update", path: { projectId }, patch: { archived: true }, entity } as const;
    return { ws, state, project, task, other, taskId, log, update, archive };
}

describe("a time entry depending on an earlier change in the same plan", () => {
    it("detects paid fields in the request, including zero rates and task budgets", async () => {
        const { ws, state, archive, log, update } = batch("owner");
        state.plan = "BASIC";
        const plan = await ws.plan([
            { key: "cost", action: "projects.create", body: { name: "Budget", costRate: { amount: 0 } },
                entity: { costRate: false } },
            { ...archive, key: "rate", patch: { costRate: { amount: 5 } } },
            { key: "task", action: "tasks.create", path: { projectId: log.body.projectId },
                body: { name: "Budget task", budgetEstimate: 0 } },
            { ...update("DONE"), key: "billable", patch: { billable: true } },
            { key: "base", action: "projects.create", body: { name: "Ordinary", billable: false },
                entity: { costRate: true, taskRate: true } },
        ]);
        // A workspace on FREE changed a task to billable (spec/evidence/plan-free-20261222.json#/rows/13), so that has no gate.
        expect(plan.items.map(({ capability }) => capability.requiredPlan)).toEqual(
            ["PRO", "PRO", "PRO", undefined, undefined],
        );
        expect(plan.items[4]?.capability.status).toBe("unknown");
        await expect(ws.apply(plan, { budget: 5 })).rejects.toMatchObject({ code: "restricted", key: "cost" });
        expect(state.writes).toEqual([]);
    });

    it("reports a plan exclusion for a requested break even without a measured role case", async () => {
        const { ws, state } = batch("member");
        state.plan = "FREE";
        const plan = await ws.plan([
            { key: "break", action, body: { ...interval, type: "BREAK" }, entity: { entryType: "REGULAR" } },
            { key: "regular", action, body: interval, entity: { entryType: "BREAK" } },
        ]);
        expect(plan.items[0]?.capability).toMatchObject({ status: "restricted", evidence: "documented",
            requiredPlan: "BASIC", requiredFeatures: ["time-tracking", "breaks"] });
        // Since 426bfa15 a Free workspace answers from the member's measured Trial case: a role answers the same on every tier that has it.
        expect(plan.items[1]?.capability).toMatchObject({ status: "supported", evidence: "observed",
            match: { plan: { supplied: "FREE", recorded: "TRIAL", inheritanceSource: "spec/model/plans.json#/roles" } } });
        expect(state.writes).toEqual([]);
    });

    it("keeps name-only project creation separate from a stale private visibility hint", async () => {
        const { ws, state } = batch("owner");
        state.plan = "FREE";
        const plan = await ws.withContext({ entity: { visibility: "private" } }).plan([
            { key: "create", action: "projects.create", body: { name: "Just a name" } },
            { key: "empty", action: "projects.create", body: { name: "No estimate", estimate: {}, memberships: [{}] } },
        ]);
        expect(plan.items).toHaveLength(2);
        for (const item of plan.items) {
            expect(item.capability.status).toBe("unknown");
            expect(item.restriction).toBeUndefined();
        }
        expect(state.writes).toEqual([]);
    });

    it("uses the requested project visibility for Free even with a stale public hint", async () => {
        const { ws, state, archive } = batch("owner");
        state.plan = "FREE";
        const plan = await ws.plan([
            { key: "create", action: "projects.create", body: { name: "Proposed", isPublic: false },
                entity: { visibility: "public" } },
            { ...archive, key: "change", patch: { isPublic: false } },
        ]);
        for (const item of plan.items) {
            expect(item.capability).toMatchObject({ status: "restricted", evidence: "documented",
                reason: "plan_feature_unavailable", requiredPlan: "BASIC" });
            expect(item.restriction).toBeDefined();
        }
        await expect(ws.apply(plan, { budget: 2 })).rejects.toMatchObject({ code: "restricted", key: "create" });
        expect(state.writes).toEqual([]);
    });

    it("sees the planned task closure, refusing the whole batch before the first write", async () => {
        const { ws, state, log, update } = batch();
        const plan = await ws.plan([update("DONE"), log]);
        expect(plan.items.map((item) => item.capability.status)).toEqual(["supported", "restricted"]);
        expect(plan.items[1]?.capability.source).toMatch(/capabilities-entities-public-entries-/);
        await expect(ws.apply(plan, { budget: 2 })).rejects.toMatchObject({ code: "restricted", key: "linked" });
        expect(state.writes).toEqual([]);
    });

    it.each([{ assigneeId: "d".repeat(24) }, { assigneeIds: [userId] }, { userGroupIds: ["c".repeat(24)] }])(
        "withholds the unassigned task prediction for %o and preserves the plan exclusion", async (assignment) => {
            const { ws, state, task, log } = batch();
            Object.assign(task, assignment);
            const plan = await ws.plan([{ ...log, entity: { taskStatus: "ACTIVE" } }]);
            expect(plan.items[0]?.capability).toMatchObject({
                status: "unknown", evidence: "none", reason: expect.stringMatching(/assignment/i),
            });
            state.plan = "FREE";
            const paid = await ws.plan([{ ...log, body: { ...log.body, billable: true } }]);
            expect(paid.items[0]?.capability).toMatchObject({
                status: "restricted", evidence: "documented", requiredPlan: "BASIC",
            });
            expect(state.writes).toEqual([]);
        },
    );

    it("keeps the member deletion limit even on an assigned task", async () => {
        const { ws, task, update, state } = batch();
        Object.assign(task, { assigneeIds: [userId] });
        const plan = await ws.plan([{ key: "remove", action: "tasks.delete", path: update("ACTIVE").path }]);
        expect(plan.items[0]?.capability).toMatchObject({
            status: "restricted", evidence: "inferred", reason: "role_permission_unavailable",
        });
        expect(plan.counts.restricted).toBe(1);
        expect(state.writes).toEqual([]);
    });

    it("withholds a dependent entry when the plan assigns the task or reopens an assigned task", async () => {
        const { ws, state, task, log, update } = batch();
        const assigned = await ws.plan([{ ...update("ACTIVE"), patch: { assigneeIds: ["c".repeat(24)] } }, log]);
        Object.assign(task, { status: "DONE", userGroupIds: ["d".repeat(24)] });
        const reopened = await ws.plan([update("ACTIVE"), log]);
        for (const plan of [assigned, reopened]) {
            expect(plan.items[1]?.capability).toMatchObject({ status: "unknown", evidence: "none" });
            expect(plan.items[1]?.restriction).toMatch(/earlier change/i);
            await expect(ws.apply(plan, { budget: 2 })).rejects.toMatchObject({ code: "restricted", key: "linked" });
        }
        expect(state.writes).toEqual([]);
    });

    it.each([false, true])("checks that the earlier group removal took effect before logging, ignored %s", async (ignore) => {
        const { ws, state, task, log, update } = batch();
        task.userGroupIds = ["c".repeat(24)];
        const plan = await ws.plan([{ ...update("ACTIVE"), patch: { userGroupIds: [] } }, log]);
        expect(plan.items[1]?.capability.status).toBe("supported");
        state.ignore = ignore;
        const apply = ws.apply(plan, { budget: 2 });
        if (ignore) {
            await expect(apply).rejects.toMatchObject({ code: "stale", key: "linked" });
            expect(state.writes).toEqual(["PUT"]);
        } else {
            await expect(apply).resolves.toMatchObject({ complete: true, applied: 2 });
            expect(state.writes).toEqual(["PUT", "POST"]);
        }
    });

    it("can reopen a task and resume from the recorded edit without sending a second PUT", async () => {
        const { ws, state, task, log, update } = batch();
        task.status = "DONE";
        const plan = await ws.plan([update("ACTIVE"), log]);
        expect(plan.items.map((item) => item.capability.status)).toEqual(["supported", "supported"]);
        await expect(ws.apply(plan, { budget: 2, onProgress() { throw new Error("interrupted"); } })).rejects.toThrow("interrupted");
        expect(state.writes).toEqual(["PUT"]);
        const restored = JSON.parse(JSON.stringify(plan)) as WorkspacePlan;
        task.status = "DONE";
        await expect(ws.apply(restored, { budget: 2 })).rejects.toMatchObject({ code: "restricted", key: "linked" });
        expect(state.writes).toEqual(["PUT"]);
        task.status = "ACTIVE";
        // A plan the model does not recognize leaves the entry unknown, and apply withholds it.
        state.plan = "UNRECOGNIZED_PLAN";
        await expect(ws.apply(restored, { budget: 2 })).rejects.toMatchObject({ code: "restricted", key: "linked" });
        expect(state.writes).toEqual(["PUT"]);
        // Since 426bfa15 a Free workspace answers from the member's measured Trial case, so the entry is no longer withheld there.
        state.plan = "FREE";
        await expect(ws.apply(restored, { budget: 2 })).resolves.toMatchObject({ complete: true, applied: 1, skipped: 1 });
        expect(state.writes).toEqual(["PUT", "POST"]);
    });

    it.each(["ignored", "reverted"])("withholds the entry when the task edit is %s", async (mode) => {
        const { ws, state, task, log, update } = batch();
        task.status = "DONE";
        const plan = await ws.plan([update("ACTIVE"), log]);
        state.ignore = mode === "ignored";
        await expect(ws.apply(plan, { budget: 2, onProgress() {
            if (mode === "reverted") task.status = "DONE";
        } })).rejects.toMatchObject({ code: "stale", key: "linked" });
        expect(state.writes).toEqual(["PUT"]);
    });

    it("does not project a task change onto another task or add a read before that entry", async () => {
        const { ws, state, other, log, update } = batch();
        const unrelated = { ...log, body: { ...log.body, taskId: other.id } };
        const plan = await ws.plan([update("DONE"), unrelated]);
        expect(plan.counts.restricted).toBe(0);
        state.reads.length = 0;
        await expect(ws.apply(plan, { budget: 2 })).resolves.toMatchObject({ complete: true, applied: 2 });
        expect(state.writes).toEqual(["PUT", "POST"]);
        expect(state.reads.filter((id) => id === other.id)).toHaveLength(1);
    });

    it("confirms an earlier project archive before creating an entry against it", async () => {
        const { ws, state, archive, log } = batch("owner");
        const plan = await ws.plan([archive, log]);
        expect(plan.items[1]?.capability).toMatchObject({
            status: "supported", source: expect.stringMatching(/capabilities-entities-public-entries-.*#rows\/33$/),
        });
        state.ignore = true;
        await expect(ws.apply(plan, { budget: 2 })).rejects.toMatchObject({ code: "stale", key: "linked" });
        expect(state.writes).toEqual(["PUT"]);
    });

    it.each([
        ["Clockify refused it for its rate limit", () => Response.json({ message: "Too many requests!", code: 429 }, { status: 429, headers: { "Retry-After": "0" } })],
        ["its answer was lost and a read shows that it was not applied", () => Response.json({ message: "Service unavailable." }, { status: 503 })],
    ])("confirms the earlier archive again before it sends an entry again, because %s", async (_why, answer) => {
        const { ws, state, project, archive, log } = batch("owner");
        const plan = await ws.plan([archive, log]);
        state.refusals.push(() => {
            project.archived = false;
            return answer();
        });
        await expect(ws.apply(plan, { budget: 2, lag: createClockifyLag({ scale: 0 }) })).rejects.toMatchObject({ code: "stale", key: "linked" });
        expect(state.writes).toEqual(["PUT", "POST"]);
    });

    it.each([
        ["an only change", false],
        ["the first change", true],
    ])("reads the record of %s again just before the send, because a colleague can change it while other records are read", async (_which, more) => {
        const { ws, state, project, task, archive, update } = batch("owner");
        const plan = await ws.plan([update("DONE"), ...(more ? [archive] : [])]);
        state.onRead = (id) => { if (id === project.id) task.name = "Renamed by a colleague"; };
        await expect(ws.apply(plan, { budget: 2 })).rejects.toMatchObject({ code: "stale", key: "change" });
        expect(state.writes).toEqual([]);
        expect(task.name).toBe("Renamed by a colleague");
    });

    it("requires membership evidence after a public project is made private", async () => {
        const { ws, archive, log } = batch("owner");
        const makePrivate = { ...archive, key: "private", patch: { isPublic: false } };
        const plan = await ws.plan([makePrivate, log, {
            ...log, key: "confirmed", entity: { projectMember: true },
        }]);
        expect(plan.items[1]?.capability.status).toBe("unknown");
        expect(plan.items[1]?.restriction).toMatch(/earlier change/i);
        expect(plan.items[2]?.capability).toMatchObject({
            status: "supported", source: expect.stringMatching(/capabilities-entities-private-entries-/),
        });
    });

    it("identifies an unmeasured result or a removed task as a local restriction", async () => {
        const { ws, state, task, log, update } = batch("owner");
        const unknown = await ws.plan([update("DONE"), { ...log, body: { ...log.body, tagIds: ["d".repeat(24)] } }]);
        task.status = "DONE";
        const removed = await ws.plan([{
            key: "remove", action: "tasks.delete", path: update("DONE").path, entity: { managed: true },
        }, log]);
        for (const plan of [unknown, removed]) {
            expect(plan.items[1]?.capability).toMatchObject({ status: "unknown", evidence: "none" });
            expect(plan.items[1]?.restriction).toMatch(/earlier change/i);
            await expect(ws.apply(plan, { budget: 2 })).rejects.toMatchObject({ code: "restricted", key: "linked" });
        }
        expect(state.writes).toEqual([]);
    });
});

async function fixture(locked = false, timeInterval: unknown = interval, role: "member" | "owner" = "member") {
    const mock = seedWorkspace({ role, scenarios: [locked ? "locked" : "archived"], userId });
    const projectId = mock.fixtures.projects.public.id;
    const taskId = mock.fixtures.tasks.public.id;
    const project = mock.state.projects.find((row) => row.id === projectId)!;
    const task = mock.tasks.find((row) => row.id === taskId)!;
    const entry = {
        id: mock.fixtures.entries.own.id, userId, workspaceId: mock.workspaceId,
        projectId: null, taskId: null, tagIds: [], approvalRequestId: null, timeInterval,
        description: interval.description, billable: false, customFieldValues: [], type: "REGULAR",
    };
    const prefix = "/api/v1/workspaces/" + mock.workspaceId;
    const projectPath = prefix + "/projects/" + projectId;
    const taskPath = projectPath + "/tasks/" + taskId;
    const writes: string[] = [];
    onTestFinished(() => { expect(writes).toEqual([]); });
    const state = { taskReads: 0, denied: false };
    const sdk = createClockifyClient({
        apiKey: "offline", retryPolicy: false,
        fetch: async (input, init) => {
            const request = new Request(input, init);
            const path = new URL(request.url).pathname;
            if (request.method !== "GET") writes.push(request.method);
            if (path === prefix) return Response.json(mock.workspace);
            if (path === projectPath) return Response.json(project);
            if (path === taskPath) {
                state.taskReads++;
                return state.denied ? Response.json({}, { status: 403 }) : Response.json(task);
            }
            if (path === prefix + "/time-entries/" + entry.id) return Response.json(entry);
            throw new Error("Unexpected request " + path);
        },
    });
    const ws = (await sdk.workspace(mock.workspaceId).withSettings(role)).withContext({ recordedSettings: "0.11" });
    const body = { ...interval, projectId, taskId };
    return { ws, body, task, state, timeEntryId: entry.id };
}

describe("planning writes against the current time entry and task state", () => {
    it("checks a shared task once per pass and refuses the entire plan if the task closes before apply", async () => {
        const { ws, body, task, state } = await fixture();
        const plan = await ws.plan([
            { key: "first", action, body: interval },
            { key: "linked", action, body, entity: { taskStatus: "ACTIVE" } },
            { key: "also-linked", action, body: { ...body, description: "Another entry" } },
        ]);
        expect(plan.items.map((item) => item.capability.status)).toEqual(["supported", "supported", "supported"]);
        expect(state.taskReads).toBe(1);
        task.status = "DONE";
        await expect(ws.apply(plan, { budget: 3 })).rejects.toMatchObject({ code: "restricted", key: "linked" });
        expect(state.taskReads).toBe(2);
    });

    it("uses the actual task status with or without a stale hint", async () => {
        const { ws, body, task } = await fixture();
        task.status = "DONE";
        const plan = await ws.plan([
            { key: "linked", action, body },
            { key: "stale", action, body, entity: { taskStatus: "ACTIVE" } },
        ]);
        expect(plan.counts.restricted).toBe(2);
        for (const item of plan.items) expect(item.capability).toMatchObject({
            status: "restricted", source: expect.stringMatching(/capabilities-entities-public-entries-/),
        });
        task.status = "ACTIVE";
        const reopened = await ws.plan([{ key: "reopened", action, body, entity: { taskStatus: "DONE" } }]);
        expect(reopened.items[0]?.capability.status).toBe("supported");
    });

    it("skips an unknown locked task and verifies an explicit status before using a lock observation", async () => {
        const { ws, body, state } = await fixture(true);
        const locked = await ws.plan([{ key: "locked", action, body }]);
        expect(locked.items[0]).toMatchObject({ capability: { status: "unknown" }, restriction: expect.stringMatching(/locked/i) });
        expect(state.taskReads).toBe(0);
        const explicit = await ws.plan([{ key: "explicit", action, body, entity: { taskStatus: "ACTIVE" } }]);
        expect(explicit.items[0]?.capability.status).toBe("restricted");
        expect(state.taskReads).toBe(1);
    });

    it.each([false, true])("does not extend the locked owner exception to breaks or billable entries, project %s", async (project) => {
        const { ws: owner, body } = await fixture(true, interval, "owner");
        const regular = { ...interval, ...(project && { projectId: body.projectId }) };
        const plan = await owner.plan([
            { key: "measured", action, body: regular, entity: { billable: true } },
            { key: "billable", action, body: { ...regular, billable: true }, entity: { billable: false } },
            { key: "break", action, body: { ...regular, type: "BREAK" } },
        ]);
        expect(plan.items[0]?.capability.status).toBe("supported");
        for (const item of plan.items.slice(1)) {
            expect(item.capability).toMatchObject({ status: "unknown", evidence: "none" });
            expect(item.restriction).toMatch(/locked/i);
        }
        await expect(owner.apply(plan, { budget: 3 })).rejects.toMatchObject({ code: "restricted", key: "billable" });
    });

    it("separates the local missing-field safeguard from evidence for a billable entry", async () => {
        const { ws } = await fixture();
        const entity = { kiosk: false, requiredCustomField: true };
        const plan = await ws.plan([
            { key: "control", action, body: interval, entity },
            { key: "billable", action, body: { ...interval, billable: true }, entity },
        ]);
        expect(plan.items[0]?.capability).toMatchObject({ status: "restricted", evidence: "observed" });
        expect(plan.items[1]?.capability).toMatchObject({ status: "unknown", evidence: "none" });
        expect(plan.items[1]?.restriction).toMatch(/unknown.*without the billable flag/i);
    });

    it.each([
        { id: "a".repeat(24) }, { projectId: "a".repeat(24) }, { workspaceId: "a".repeat(24) },
        { status: undefined }, { status: "ALL" },
    ])("rejects an unverified task response %o", async (change) => {
        const { ws, body, task } = await fixture();
        Object.assign(task, change);
        await expect(ws.plan([{ key: "unverified", action, body, entity: { taskStatus: "ACTIVE" } }])).rejects.toThrow(/task/i);
    });

    it("does not use a prior observation if access to the task is lost", async () => {
        const { ws, body, state } = await fixture();
        const plan = await ws.plan([{ key: "linked", action, body }]);
        state.denied = true;
        await expect(ws.apply(plan, { budget: 1 })).rejects.toMatchObject({ statusCode: 403 });
    });

    it("cannot verify a linked task without its project", async () => {
        const { ws, body, state } = await fixture();
        const input = { ...interval, taskId: body.taskId };
        await expect(ws.plan([{ key: "missing-project", action, body: input }])).rejects.toThrow(/project/i);
        expect(state.taskReads).toBe(0);
    });

    it("uses the entry owner over a stale self assertion", async () => {
        const { ws, timeEntryId } = await fixture();
        const other = ws.withContext({ userId: "d".repeat(24) });
        const plan = await other.plan([{
            key: "other", action: "timeEntries.delete", path: { timeEntryId }, entity: { subject: "self" },
        }]);
        expect(plan.counts.restricted).toBe(1);
    });

    it("does not apply completed-entry permissions to a running timer", async () => {
        const { ws, timeEntryId } = await fixture(false, { start: interval.start, end: null });
        const path = { timeEntryId };
        for (const actor of [userId, "d".repeat(24)]) {
            const bound = ws.withContext({ userId: actor });
            const update = { key: "edit", action: "timeEntries.update", path } as const;
            const edit = await bound.plan([{ ...update, patch: { description: "Still open" } }]);
            const finish = await bound.plan([{ ...update, patch: { end: interval.end } }]);
            const remove = await bound.plan([{ key: "remove", action: "timeEntries.delete", path }]);
            const stale = await bound.withContext({ entity: { running: false } }).plan([{
                ...update, patch: { description: "Still open" }, entity: { mode: "manual" },
            }]);
            for (const plan of [edit, finish, remove, stale]) {
                expect(plan.items[0]?.capability).toMatchObject({ status: "unknown", evidence: "none" });
                expect(plan.counts.restricted).toBe(0);
            }
        }
    });

    it("does not infer a completed or running state from an omitted end in the original response", async () => {
        const { ws, timeEntryId } = await fixture(false, { start: interval.start });
        const bound = ws.withContext({ userId });
        const path = { timeEntryId };
        const update = { key: "edit", action: "timeEntries.update", path } as const;
        await expect(bound.plan([{ ...update, patch: { description: "Correction" } }])).rejects.toThrow(/end is missing/);
        const finish = await bound.plan([{ ...update, patch: { end: interval.end } }]);
        const remove = await bound.plan([{ key: "remove", action: "timeEntries.delete", path }]);
        for (const plan of [finish, remove]) {
            expect(plan.items[0]?.capability).toMatchObject({ status: "unknown", evidence: "none" });
        }
    });

    it("recognizes the retained end in a merged replacement when a patch changes just the description", async () => {
        const { ws, timeEntryId } = await fixture();
        const update = {
            key: "edit", action: "timeEntries.update", path: { timeEntryId }, patch: { description: "Correction" },
        } as const;
        const self = ws.withContext({ userId });
        expect((await self.plan([update])).items[0]?.capability.status).toBe("supported");
        expect((await ws.withContext({ userId: "d".repeat(24) }).plan([update])).items[0]?.capability.status).toBe("restricted");
        for (const entity of [{ running: true }, { mode: "timer" }] as const) {
            expect((await self.plan([{ ...update, entity }])).items[0]?.capability.status).toBe("unknown");
        }
    });

    it.each([null, {}, { end: interval.end }, { start: interval.start, end: "invalid" },
        { start: interval.end, end: interval.start }])("withholds a delete prediction for an unverified interval %o", async (current) => {
        const { ws, timeEntryId } = await fixture(false, current);
        const plan = await ws.withContext({ userId }).plan([{ key: "remove", action: "timeEntries.delete", path: { timeEntryId } }]);
        expect(plan.items[0]?.capability).toMatchObject({ status: "unknown", evidence: "none" });
    });

    it("keeps local lock and approval guards on a timer whose permission is unknown", async () => {
        const { ws, timeEntryId } = await fixture(false, { start: interval.start, end: null });
        const bound = ws.withContext({ userId });
        for (const flag of ["locked", "approved"] as const) {
            const plan = await bound.plan([{
                key: "edit", action: "timeEntries.update", path: { timeEntryId },
                patch: { description: "Correction" }, entity: { [flag]: true },
            }]);
            expect(plan.items[0]?.capability.status).toBe("unknown");
            expect(plan.items[0]?.restriction).toContain(flag);
            await expect(bound.apply(plan, { budget: 1 })).rejects.toMatchObject({ code: "restricted" });
        }
    });

    it.each([
        [userId, "supported"], ["d".repeat(24), "restricted"],
        [userId.toUpperCase(), "unknown"], ["invalid", "unknown"],
    ] as const)("uses the same identity comparison as can() for actor %s", async (actor, expected) => {
        const { ws, timeEntryId } = await fixture();
        const bound = ws.withContext({ userId: actor });
        const entity = { userId, approved: false, project: false, locked: false };
        const direct = bound.can("timeEntries.delete", { entity });
        expect(direct.status).toBe(expected);
        const plan = await bound.plan([{ key: "delete", action: "timeEntries.delete", path: { timeEntryId } }]);
        expect(plan.items[0]?.capability).toEqual(direct);
    });
});
