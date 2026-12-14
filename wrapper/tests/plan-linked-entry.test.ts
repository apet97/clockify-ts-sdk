import { readFileSync } from "node:fs";

import { describe, expect, it, onTestFinished } from "vitest";

import { createClockifyClient } from "../create-client.js";

const baseline = new URL(
    "../../spec/evidence/cassettes/elevation/capabilities-sweep-full-baseline-20261214001756817.json", import.meta.url,
);
const { rows } = JSON.parse(readFileSync(baseline, "utf8")) as { rows: { response: { workspaceSettings: object } }[] };
const workspaceSettings = rows[0]!.response.workspaceSettings;
const workspaceId = "a".repeat(24);
const projectId = "b".repeat(24);
const taskId = "c".repeat(24);
const timeEntryId = "d".repeat(24);
const userId = "e".repeat(24);
const tagId = "f".repeat(24);
const otherId = "1".repeat(24);
const entity = { project: true, taskStatus: "ACTIVE" } as const;
const edit = {
    key: "edit", action: "timeEntries.update", path: { timeEntryId }, patch: { description: "Corrected" },
    entity: { ...entity, kiosk: false, description: true },
} as const;
const remove = { key: "remove", action: "timeEntries.delete", path: { timeEntryId }, entity } as const;

// The full baseline's linked PUT and DELETE used an active task without assignments.
// Keep the entry unchanged while varying the scoped task read or an earlier plan item.
function fixture() {
    const entry = {
        id: timeEntryId, userId, workspaceId, projectId, taskId, tagIds: [tagId], approvalRequestId: null,
        timeInterval: { start: "2026-12-01T10:00:00Z", end: "2026-12-01T10:01:00Z" },
        description: "Original", billable: false, isLocked: false, customFieldValues: [], type: "REGULAR",
    };
    const task = {
        id: taskId, projectId, name: "Task", status: "ACTIVE", assigneeIds: [], userGroupIds: [],
        billable: false, estimate: "PT0S", budgetEstimate: 0,
    };
    const prefix = "/api/v1/workspaces/" + workspaceId;
    const reads: string[] = [];
    const writes: string[] = [];
    onTestFinished(() => { expect(writes).toEqual([]); });
    const client = createClockifyClient({
        apiKey: "offline", retryPolicy: false,
        fetch: async (input, init) => {
            const request = new Request(input, init);
            const path = new URL(request.url).pathname;
            if (request.method !== "GET") writes.push(request.method);
            if (path === prefix) return Response.json({ id: workspaceId, featureSubscriptionType: "PRO", workspaceSettings });
            if (path === prefix + "/time-entries/" + timeEntryId) return Response.json(entry);
            if (path === prefix + "/projects/" + projectId) return Response.json({ id: projectId, workspaceId, public: true, archived: false });
            if (path === prefix + "/projects/" + projectId + "/tasks/" + taskId) {
                reads.push(path);
                return Response.json(task);
            }
            throw new Error("Unexpected request " + path);
        },
    });
    const ws = client.workspace(workspaceId).withContext({ role: "member", userId });
    return { ws, task, entry, reads };
}

describe("planning task assignments", () => {
    const path = { projectId };
    const entity = { managed: false };
    const create = { key: "task", action: "tasks.create", path, entity } as const;
    it("only recognizes an unassigned task creation on the recorded project", async () => {
        const { ws } = fixture();
        const plan = await ws.plan([
            { ...create, body: { name: "Open" } },
            { ...create, key: "single", body: { name: "Single", assigneeId: otherId } },
            { ...create, key: "multi", body: { name: "Team", assigneeIds: [userId, otherId] } },
        ]);
        expect(plan.items.map((item) => item.capability.status)).toEqual(["supported", "unknown", "unknown"]);
    });

    it("does not treat adding or removing an assignee as an ordinary task edit", async () => {
        const { ws, task } = fixture();
        const update = { key: "edit", action: "tasks.update", path: { ...path, taskId }, entity } as const;
        const added = await ws.plan([{ ...update, patch: { assigneeIds: [userId] } }]);
        expect(added.items[0]?.capability.status).toBe("unknown");
        Object.assign(task, { assigneeIds: [userId] });
        const removed = await ws.plan([{ ...update, patch: { assigneeIds: [] } }]);
        expect(removed.items[0]?.capability.status).toBe("unknown");
    });
});

describe.each([edit, remove])("planning $action against a linked task", (change) => {
    it("accepts a matching control and rechecks the task on the next plan", async () => {
        const { ws, task } = fixture();
        expect((await ws.plan([change])).items[0]?.capability).toMatchObject({ status: "supported", evidence: "observed" });
        task.status = "DONE";
        expect((await ws.plan([change])).items[0]?.capability).toMatchObject({ status: "unknown", evidence: "none" });
    });

    it.each([{ assigneeId: otherId }, { assigneeIds: [userId] }, { userGroupIds: [otherId] }])(
        "withholds the observation for an assigned task %o", async (assignment) => {
            const { ws, task } = fixture();
            Object.assign(task, assignment);
            expect((await ws.plan([change])).items[0]?.capability.status).toBe("unknown");
        },
    );

    it("uses the projected task state and blocks an unconfirmed dependent write", async () => {
        const { ws } = fixture();
        const plan = await ws.plan([
            { key: "close", action: "tasks.update", path: { projectId, taskId }, patch: { status: "DONE" } }, change,
        ]);
        expect(plan.items[1]?.capability.status).toBe("unknown");
        expect(plan.items[1]?.restriction).toMatch(/earlier change/i);
    });

    it("rejects a task from another project before applying the reviewed change", async () => {
        const { ws, task } = fixture();
        const plan = await ws.plan([change]);
        task.projectId = otherId;
        await expect(ws.apply(plan, { budget: 1 })).rejects.toThrow(/task scope/i);
    });
});

it.each([{ taskId: otherId }, { tagIds: [otherId] }])("does not use a retained link for replacement %o", async (patch) => {
    const { ws, reads } = fixture();
    const plan = await ws.plan([{ ...edit, patch }]);
    expect(plan.items[0]?.capability.status).toBe("unknown");
    expect(reads).toEqual([]);
});

it("does not turn adding a task into a retained-task edit", async () => {
    const { ws, entry } = fixture();
    Object.assign(entry, { taskId: null });
    expect((await ws.plan([{ ...edit, patch: { taskId } }])).items[0]?.capability.status).toBe("unknown");
});

it("keeps the documented plan restriction on an unmeasured move without consulting the task", async () => {
    const { ws, reads } = fixture();
    const free = (await ws.withSettings("member")).withContext({ plan: "FREE" });
    const plan = await free.plan([{ ...edit, patch: { taskId: otherId, billable: true } }]);
    expect(plan.items[0]?.capability).toMatchObject({ status: "restricted", evidence: "documented", requiredPlan: "BASIC" });
    expect(reads).toEqual([]);
});
