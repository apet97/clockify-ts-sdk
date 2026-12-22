// The twin against sessions with projects that scripts/live/whole-reply-probe.mjs recorded with one API key for each role.
import assert from "node:assert/strict";
import { test } from "node:test";

import { comparable, differences, same } from "./recorded-session.mjs";

// The order of the members that one request adds is none of its own: live-people-filters row 3 and live-change-order row 57 differ.
// Only the workspace itself knows the ID of its currency.
const sorted = (value) => JSON.parse(JSON.stringify(value), (key, item) => key === "memberships" && Array.isArray(item) ?
    item.toSorted((a, b) => a.userId < b.userId ? -1 : 1) : key === "currencyId" ? null : key === "currency" ? item?.code ?? item : item);
// Records of the same time or name come in any order, and the person of an entry is not part of these tests.
const byId = (value) => JSON.parse(JSON.stringify(value), (key, item) => key === "user" ? undefined : Array.isArray(item) && item.every((row) => row?.id) ?
    item.toSorted((a, b) => a.id < b.id ? -1 : 1) : item);
/** Whether a refusal has the recorded code and text, and a success every recorded field and value. */
function right(row, reply) {
    if (!same(row, reply) || row.status >= 400) return same(row, reply);
    const [expected, actual] = [row.response, reply.body].map(sorted);
    assert.deepEqual(comparable(actual, expected), comparable(expected, expected), row.role + " " + row.case);
    return true;
}

test("an estimate write stores the active estimate, and the other one keeps its values and, beside an active one, its reset", async () => {
    for (const session of ["live-project-writes", "live-project-details"]) {
        assert.deepEqual(await differences(session, (row) => /^estimate\./.test(row.case), right), [], session);
    }
});

test("the rate of a member on a project is written and refused as recorded, for each role", async () => {
    assert.deepEqual(await differences("live-project-writes", (row) => /^(?:rates|hourly-rate|cost-rate|read\.after-rates)/.test(row.case), right), []);
});

test("the reply to a write of members, a rate or an estimate counts no entries, and the reply to a PUT of the project counts them", async () => {
    const steps = /^step\.(?:project-(?:member|group|estimate|renamed)|member-rate|assignee-left)$/;
    const counted = (row, reply) => same(row, reply) && row.response.duration === reply.body.duration;
    assert.deepEqual(await differences("live-change-order", (row) => steps.test(row.case) && /^\/workspaces\/\w+\/projects\/\w+(?:\/|$)/.test(row.request.path) &&
        typeof row.response?.duration === "string", counted), []);
});

test("an entry has the rate of its task, and the setting that hides the amounts decides what a member and a team manager see of them", async () => {
    // Entries, projects and tasks, also with hydrated=true. The rows without `settings` ran under the changed settings.
    const amounts = /^(?:task-rate|entry|entries|task|tasks|project|projects|amounts)\b/;
    const shown = (row, reply) => right({ ...row, response: byId(row.response) }, { ...reply, body: byId(reply.body) });
    for (const session of ["live-settings-rates", "live-settings-task-rates"]) {
        assert.deepEqual(await differences(session, (row) => !row.settings && amounts.test(row.case), shown), [], session);
    }
});

test("a copy of a template, the template mark and the members of a project are answered as recorded, for each role", async () => {
    const steps = /^(?:template|templates|copy|members|replace-members)\b/;
    // The lists of the recording leave out the projects that it did not make.
    const own = (row, reply) => Array.isArray(row.response) ? row.status === reply.status : right(row, reply);
    assert.deepEqual(await differences("live-project-writes", (row) => steps.test(row.case), own), []);
});

test("a team manager or a member who leaves out the assignees of a task is refused, and the task keeps them", async () => {
    const steps = (row) => /^(?:task\.|tasks\.list)/.test(row.case);
    assert.deepEqual(await differences("live-project-writes", steps, right), []);
});

test("the setting of a field for a project is written as recorded, whatever the status of the field, and a new one without a status is invisible", async () => {
    const byField = (value) => Array.isArray(value) ? value.toSorted((a, b) => a.name < b.name ? -1 : 1) : value;
    const shown = (row, reply) => right({ ...row, response: byField(row.response) }, { ...reply, body: byField(reply.body) });
    assert.deepEqual(await differences("live-project-details", (row) => /^field\./.test(row.case), shown), []);
});

test("the templates of a person are written, listed and refused as recorded, for each role", async () => {
    // For a template that does not exist, Clockify names the user or the workspace at random (row 52).
    const judged = (row) => /^(?:create|list|get|update|delete)\./.test(row.case) && row.case !== "list.hydrated" && row.response?.message !== "Template doesn't belong to Workspace";
    assert.deepEqual(await differences("live-templates", judged, right), []);
});

test("the list of projects by a person, a group, the budget, the progress and the total is the recorded one, for an owner and a member", async () => {
    // The copies of a template also have a copy of its task, and only the hydrated list shows the ID of that one.
    const plain = (projects) => projects.map((project) => project.tasks ? { ...project, tasks: project.tasks.map(({ id: _, ...task }) => task) } : project);
    const ids = (projects) => JSON.stringify(projects.map((project) => project.id));
    const order = (row, reply) => right({ ...row, response: plain(row.response) }, { ...reply, body: plain(reply.body) }) && ids(reply.body) === ids(row.response);
    assert.deepEqual(await differences("live-project-writes", (row) => /^list\.(?:of|without|by|hydrated)/.test(row.case), order), []);
});
