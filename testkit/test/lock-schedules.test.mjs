import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ServerResponse } from "node:http";
import { Readable } from "node:stream";
import test from "node:test";

import { MOCK_ROLE_FIXTURES as FX, MOCK_ROLES, seedWorkspace } from "../index.mjs";

// Invoke the same mock request handler without opening a socket or using an API key.
async function request(mock, path, body) {
    const req = Object.assign(Readable.from(body ? [JSON.stringify(body)] : []), {
        method: body ? "POST" : "GET", url: "/api/v1/workspaces/" + mock.workspaceId + path, headers: {},
    });
    const res = new ServerResponse(req);
    const payload = await new Promise((resolve) => {
        res.end = resolve;
        mock.server.emit("request", req, res);
    });
    return { status: res.statusCode, body: JSON.parse(payload), derived: res.mockDerived };
}

const captures = {
    fixed: "locked-20261213060628963",
    weekly: "automatic-20261213060811925",
    monthly: "automatic-20261213060919425",
    "older-than-months": "automatic-20261213061021103",
    "older-than-weeks": "automatic-20261213061119060",
    "older-than-days": "automatic-20261213061220658",
};

function evidence(schedule) {
    const path = "../../spec/evidence/cassettes/elevation/capabilities-fields-" + captures[schedule] + ".json";
    const run = JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
    return { settings: run.settings, controls: run.rows.filter((r) => r.case === "settings-probe") };
}

function input({ request }) {
    return {
        ...request.body, projectId: FX.projects.public.id,
        ...(request.body.taskId && { taskId: FX.tasks.public.id }),
    };
}

for (const lockSchedule of Object.keys(captures)) {
    test(lockSchedule + " replays every recorded role, task and cutoff control independently of now", async () => {
        const { settings, controls } = evidence(lockSchedule);
        assert.equal(controls.length, 24);
        for (const role of MOCK_ROLES) {
            const mock = seedWorkspace({ scenarios: [role, "locked"], lockSchedule, now: "2032-01-01" });
            const workspace = (await request(mock, "")).body;
            const rows = controls.filter((row) => row.role === role);
            assert.equal(rows.length, 6);
            const profile = settings[rows[0].settings];
            assert.deepEqual(workspace.workspaceSettings, profile);
            assert.equal(workspace.featureSubscriptionType, rows[0].plan);
            const samples = mock.state.entries.filter((e) => e.description.endsWith(" cutoff"));
            assert.deepEqual(samples.map((entry) => Date.parse(entry.timeInterval.start)),
                rows.filter((row) => !row.request.body.taskId).map((row) => Date.parse(row.request.body.start)).sort());
            assert.deepEqual(samples.map((e) => e.isLocked), [true, false, false]);
            for (const row of rows) {
                const size = mock.state.entries.length;
                const sent = input(row);
                const { status, body } = await request(mock, "/time-entries", sent);
                assert.equal(status, row.status);
                if (status === 403) {
                    assert.equal(body.code, row.code);
                    assert.equal(mock.state.entries.length, size);
                } else {
                    assert.equal(status, 201);
                    assert.equal(mock.state.entries.length, size + 1);
                    assert.equal(body.userId, mock.userId);
                    assert.equal(body.workspaceId, mock.workspaceId);
                    assert.equal(body.projectId, sent.projectId);
                    assert.equal(body.taskId, sent.taskId ?? null);
                    assert.equal(body.isLocked, row.response.isLocked);
                    assert.deepEqual(body.timeInterval, row.response.timeInterval);
                    assert.equal(body.billable, row.response.billable);
                }
            }
        }
    });
}

test("unmeasured entry shapes and delegated requests do not fall through to the owner or role matrix", async () => {
    const body = input(evidence("weekly").controls.find((r) => r.entity.locked && r.entity.task));
    for (const role of MOCK_ROLES) {
        const mock = seedWorkspace({ role, scenarios: ["locked"], lockSchedule: "weekly" });
        const initial = structuredClone(mock.state.entries);
        const unmeasured = async (patch, path = "/time-entries") => {
            const result = await request(mock, path, { ...body, ...patch });
            assert.equal(result.status, 404);
            assert.equal(result.body.code, "not_found");
            assert.equal(result.derived, "unmeasured_lock_control");
        };
        await unmeasured({ projectId: undefined, taskId: undefined });
        await unmeasured({ projectId: FX.projects.joined.id, taskId: FX.tasks.joined.id });
        await unmeasured({ taskId: FX.tasks.joined.id });
        await unmeasured({ description: " " });
        await unmeasured({ end: undefined });
        await unmeasured({ end: body.start });
        await unmeasured({ tagIds: [FX.tag.id] });
        await unmeasured({ billable: true });
        await unmeasured({}, "/user/" + FX.otherUserId + "/time-entries");
        await unmeasured({}, "/user/" + mock.userId + "/time-entries");
        const task = mock.tasks.find((item) => item.id === body.taskId);
        task.status = "DONE";
        await unmeasured({});
        delete task.status;
        await unmeasured({});
        const project = mock.state.projects.find((item) => item.id === body.projectId);
        project.archived = true;
        await unmeasured({ taskId: undefined });
        project.archived = false;
        mock.workspace.workspaceSettings.lockTimeEntries = null;
        await unmeasured({ taskId: undefined });
        assert.deepEqual(mock.state.entries, initial);
    }
});

test("the schedule is opt-in and refuses unsupported settings or scenario combinations", () => {
    const options = { scenarios: ["locked"], lockSchedule: "weekly" };
    for (const patch of [
        { scenarios: [] }, { scenarios: ["locked", "required-custom-fields"] }, { lockSchedule: "daily" },
        { lockSchedule: null }, { profile: "f" }, { reportRounding: "up-15" },
    ]) assert.throws(() => seedWorkspace({ ...options, ...patch }), /lockSchedule/);
    const original = seedWorkspace({ scenarios: ["locked", "approved"] });
    assert.equal(original.workspace.workspaceSettings.automaticLock, null);
    assert.equal(original.state.entries.filter((e) => e.description.endsWith(" cutoff")).length, 2);
});
