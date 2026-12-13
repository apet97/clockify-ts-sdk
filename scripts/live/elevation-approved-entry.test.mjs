import assert from "node:assert/strict";
import test from "node:test";

import { operations } from "@apet97/clockify115-sdk/operations";

import { projectEvidence, roleNames } from "./elevation.mjs";
import { probeApproved, sameEntryBody } from "./elevation-approved-entry.mjs";

const sample = {
    id: "a".repeat(24), workspaceId: "b".repeat(24), userId: "c".repeat(24),
    type: "REGULAR", billable: true, isLocked: false, description: "never print personal notes",
    taskId: "d".repeat(24), projectId: "e".repeat(24), tagIds: [], customFieldValues: [],
    timeInterval: { start: "2026-01-09T09:00:00Z", end: "2026-01-09T11:00:00Z" },
};
test("approved controls pass only an exact regular-entry body and decline unsupported fields", () => {
    assert.deepEqual(sameEntryBody(sample), {
        ...sample.timeInterval, type: "REGULAR", description: sample.description, billable: true,
        taskId: sample.taskId, projectId: sample.projectId, tagIds: [], customFields: [],
    });
    for (const change of [
        { tagIds: ["x"] }, { type: "BREAK" }, { projectId: null }, { isLocked: true },
        { invoiced: true }, { customFieldValues: [{}] }, { timeInterval: { start: sample.timeInterval.start } },
    ]) assert.throws(() => sameEntryBody({ ...sample, ...change }));
});

function mock(stale) {
    const { workspaceId } = sample;
    const project = projectEvidence(workspaceId).clean;
    const actors = ["WORKSPACE_OWN", "TEAM_MANAGER", "PROJECT_MANAGER", null].map((assigned, index) => ({
        id: index === 1 ? sample.userId : String(index).repeat(24), roles: assigned ? [{ role: assigned }] : [],
    }));
    const rows = [];
    const id = "f".repeat(24);
    let checks = 0;
    let marker;
    const clients = Object.fromEntries(roleNames.map((role, index) => {
        const actor = actors[index];
        const ws = {
            users: { async list() { return actors; } },
            approvals: { async list() {
                const result = [{
                    approvalRequest: { id, workspaceId, type: "TIMESHEET", owner: { userId: sample.userId },
                        status: { state: stale && checks++ ? "PENDING" : "APPROVED" } },
                    entries: [{ id: sample.id, approvalRequestId: id, timeInterval: sample.timeInterval }],
                }];
                rows.push({ ...marker, response: project(result) });
                return result;
            } },
            timeEntries: {
                async create(body) { return { ...body, userId: actor.id, id: String(index + 5).repeat(24), workspaceId }; },
                async delete({ timeEntryId }) { assert.notEqual(timeEntryId, sample.id); },
                async get({ timeEntryId }) {
                    assert.equal(timeEntryId, sample.id);
                    rows.push({ ...marker, role, status: 200, operationId: operations().get("timeEntries.get").operationId, response: project(sample) });
                    return sample;
                },
                async update({ timeEntryId, ...body }) {
                    assert.equal(timeEntryId, sample.id);
                    assert.deepEqual(body, sameEntryBody(sample));
                    rows.push({ ...marker, role, status: 403, operationId: operations().get("timeEntries.update").operationId });
                    throw Object.assign(new Error(), { statusCode: 403 });
                },
            },
        };
        return [role, { workspace: () => ws }];
    }));
    return {
        rows, run: (compare) => probeApproved({
            clients, workspaceId, workspace: { workspaceSettings: {} }, prefix: "zz-sdk-test-approval-",
            project, mark(name, extra) { marker = { case: name, ...extra }; }, calls: () => rows.length, last: () => rows.at(-1),
        }, compare),
    };
}

test("the approval has to remain linked before and after every identical PUT", async () => {
    const stable = mock(false);
    await stable.run(true);
    const probes = stable.rows.filter((row) => row.case === "probe");
    assert.equal(probes.length, 8);
    assert.equal(probes.filter((row) => row.entity.unchanged).length, 4);
    assert.deepEqual(probes.filter((row) => row.entity.subject === "self").map((r) => r.role), ["team_manager", "team_manager"]);
    assert.doesNotMatch(JSON.stringify(stable.rows), /never print personal notes/);
    const changed = mock(true);
    await assert.rejects(changed.run(true), /no_confirmed_entry/);
    assert.equal(changed.rows.some((row) => row.case === "probe" || row.entity?.unchanged), false);
});
