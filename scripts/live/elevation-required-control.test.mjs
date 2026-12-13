import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { requiredControl } from "../lib/required-control.mjs";

function read(name) {
    const url = new URL("../../spec/evidence/cassettes/elevation/capabilities-fields-" + name + ".json", import.meta.url);
    return JSON.parse(readFileSync(url, "utf8"));
}
const profiles = [
    "project-task-20261213061330936", "project-task-tag-20261213061952686",
    "project-task-description-20261213062516434", "all-20261213062036783",
];
const manual = (r) => ({ ...r.entity, mode: "manual" });

for (const name of profiles) test("the four roles have independent task-only refusals in " + name, () => {
    const run = read(name);
    const original = structuredClone(run);
    const matched = [];
    for (const row of run.rows) {
        const control = requiredControl(row, manual(row), run);
        const taskOnly = row.case === "settings-probe" && row.request.body.taskId && !row.request.body.projectId;
        if (!taskOnly) {
            assert.equal(control, undefined);
            continue;
        }
        assert.equal(row.status, 400);
        assert.equal(row.code, 501);
        assert.equal(row.observed, undefined);
        const positive = run.rows.find((r) => r.case === "settings-probe" && r.role === row.role && r.status === 201);
        assert.equal(positive.response.taskId, row.request.body.taskId);
        assert.deepEqual(control, { ...manual(positive), visibility: "public" });
        matched.push(row.role);
    }
    assert.deepEqual(matched.sort(), ["member", "owner", "project_manager", "team_manager"]);
    assert.deepEqual(run, original);
});

function example() {
    const run = read(profiles.at(-1));
    const { rows } = run;
    const cases = rows.filter((r) => r.case === "settings-probe" && r.role === "member");
    const target = cases.find((r) => r.status === 400 && !r.observed);
    const accepted = cases.find((r) => r.status === 201);
    const actor = rows.find((r) => r.case === "field-roster").response.find((u) => u.id === accepted.response.userId);
    return {
        run, rows, target, accepted, actor, entity: manual(target), first: rows[0],
        end: rows.find((r) => r.case === "field-settings-check"),
        project: rows.find((r) => r.operationId === "createProject"),
        task: rows.find((r) => r.operationId === "addTaskOnProject"),
        tag: rows.find((r) => r.operationId === "postWorkspacesWorkspaceIdTags"),
        projectOnly: cases.find((r) => r.observed === "required-task"),
        neither: cases.find((r) => r.observed === "required-field"),
        cleanup: rows.find((r) => r.method === "DELETE" && r.request.path.endsWith("/" + accepted.response.id)),
    };
}

function rejects(changes) {
    for (const [label, change] of Object.entries(changes)) {
        const sample = example();
        change(sample);
        assert.equal(requiredControl(sample.target, sample.entity, sample.run), undefined, label);
    }
}

test("a generic 400, a different actor, or a missing corner of the comparison is insufficient", () => {
    rejects({
        "unregistered attempt": ({ target }) => { target.case = "field-attempt"; },
        "wrong status": ({ target }) => { target.status = 403; },
        "wrong code": ({ target }) => { target.response.code = 4005; },
        "already attributed": ({ target }) => { target.observed = "required-field"; },
        "different role": ({ accepted }) => { accepted.role = "owner"; },
        "inactive actor": ({ actor }) => { actor.status = "INACTIVE"; },
        "actor now manages": ({ actor }) => { actor.roles = [{ role: "TEAM_MANAGER" }]; },
        "unconfirmed actor": ({ accepted, task }) => { accepted.response.userId = task.response.id; },
        "no project-only control": ({ projectOnly }) => { projectOnly.status = 201; },
        "missing named refusal": ({ neither }) => { delete neither.observed; },
        "unconfirmed cleanup": ({ cleanup }) => { cleanup.status = 403; },
        "ambiguous control": ({ rows, end, accepted }) => {
            rows.splice(rows.indexOf(end), 0, { ...accepted, status: 400, code: 501 });
        },
    });
});

test("settings and the project, task and tag must match the exact recorded context", () => {
    rejects({
        "plan": ({ target }) => { target.plan = "FREE"; },
        "kiosk": ({ first }) => { delete first.observed; },
        "settings drift": ({ end }) => { end.response.workspaceSettings.forceTags = false; },
        "different profile": ({ accepted }) => { accepted.settings = "another"; },
        "different token": ({ neither }) => { neither.tokenType = "addonToken"; },
        "different project": ({ task, tag }) => { task.response.projectId = tag.response.id; },
        "archived project": ({ project }) => { project.response.archived = true; },
        "private project": ({ project }) => { project.response.public = false; },
        "completed task": ({ task }) => { task.response.status = "DONE"; },
        "archived tag": ({ tag }) => { tag.response.archived = true; },
        "intervening archive": ({ rows, target }) => {
            rows.splice(rows.indexOf(target), 0, rows.find((r) => r.operationId === "updateProject"));
        },
        "different endpoint": ({ target }) => { target.operationId = "addTimeEntryForUser"; },
        "different mode": ({ entity }) => { entity.mode = "timer"; },
        "extra dimension": ({ entity }) => { entity.billable = true; },
    });
});

test("the saved control and the three attempts preserve the same minute and synthetic links", () => {
    rejects({
        "invalid interval": ({ target }) => { target.request.body.end = target.request.body.start; },
        "omitted task": ({ target }) => { delete target.request.body.taskId; },
        "included project": ({ target, project }) => { target.request.body.projectId = project.response.id; },
        "explicit null": ({ target }) => { target.request.body.projectId = null; },
        "unexpected body field": ({ target }) => { target.request.body.billable = false; },
        "unrelated note": ({ projectOnly }) => { projectOnly.request.body.description = "zz-sdk-test-different"; },
        "unrelated task": ({ accepted, tag }) => { accepted.request.body.taskId = tag.response.id; },
        "unrelated tag": ({ neither }) => { neither.request.body.tagIds = []; },
        "stored time": ({ accepted }) => { accepted.response.timeInterval.end = accepted.response.timeInterval.start; },
        "stored links": ({ accepted }) => { accepted.response.tagIds = []; },
        "stored description": ({ accepted }) => { accepted.response.description = ""; },
        "approved": ({ accepted }) => { accepted.response.approvalRequestId = accepted.response.id; },
        "locked": ({ accepted }) => { accepted.response.isLocked = true; },
    });
});
