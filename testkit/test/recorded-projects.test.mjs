// The twin against sessions with projects that scripts/live/whole-reply-probe.mjs recorded with one API key for each role.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { createClockifyEmulator } from "../emulator.mjs";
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

test("a team manager and a member rename a task, but do not take its assignees away by an update without them", async () => {
    // The assignee is the member, and he is refused like the team manager. An owner and an admin do both, and the refused task keeps its assignee.
    const steps = /^(?:task\.|tasks\.list)/, seen = [];
    const answers = await differences("live-project-writes", (row) => steps.test(row.case), (row, reply) => {
        seen.push([row.role, row.case, reply.status].join(" "));
        return right(row, reply);
    });
    assert.deepEqual(answers, []);
    for (const step of ["owner task.assign 200", "team_manager task.update 403", "member task.update 403", "owner tasks.list 200"]) assert.ok(seen.includes(step), step);

    // The same without recorded requests, in both modes. Without assignees the update stands in the capability sweeps.
    const project = { id: "c".repeat(24), name: "zz project", public: true, billable: true }, task = { id: "d".repeat(24), projectId: project.id, name: "zz task", status: "ACTIVE", billable: true };
    const send = async (role, decisions, own, body = { name: "zz new" }, options = {}) => {
        const twin = createClockifyEmulator({ role, plan: "ENTERPRISE", rateLimit: false, ...(decisions && { decisions }), ...options, seed: { projects: [project], tasks: [{ ...task, ...own }] } });
        const reply = await twin.fetch(`/workspaces/${twin.workspaceId}/projects/${project.id}/tasks/${task.id}`, { method: "PUT", body: JSON.stringify(body) });
        const { assigneeIds, name } = twin.state.tasks.find((item) => item.id === task.id), { code, message, parameter } = await reply.json();
        return { status: reply.status, code, message, parameter, name, assigneeIds };
    };
    const one = { assigneeIds: ["e".repeat(24)] };
    for (const decisions of [undefined, "model"]) for (const role of ["team_manager", "member"]) {
        assert.deepEqual(await send(role, decisions, one), { status: 403, code: 403, message: "You don't have permission to perform this action.", parameter: undefined, name: "zz task", ...one });
        const renamed = await send(role, decisions, {});
        assert.deepEqual([renamed.status, renamed.name], [200, "zz new"], role);
        // Not recorded: a task with user groups, one that is done, and an update that names the assignees.
        for (const [own, body, parameter] of [[{ userGroupIds: ["f".repeat(24)] }, undefined, "seed.tasks"], [{ ...one, status: "DONE" }, undefined, "seed.tasks"],
            [one, { name: "zz new", assigneeIds: ["2".padStart(24, "0")] }, "body.assigneeIds"]]) {
            const { status, parameter: names, name } = await send(role, decisions, own, body);
            assert.deepEqual([status, name], [501, "zz task"], JSON.stringify([role, decisions, own, body]));
            if (decisions) assert.equal(names, parameter, JSON.stringify([role, own, body]));
        }
    }
    for (const role of ["owner", "admin"]) assert.deepEqual((await send(role, "model", one)).assigneeIds, [], role);
});

test("without model decisions too, a request about a task with assignees is answered where a recording of the role shows one, and cites it", async () => {
    const roles = ["owner", "admin", "project_manager", "team_manager", "member"], other = "e".repeat(24), group = "f".repeat(24);
    const project = { id: "c".repeat(24), name: "zz project", public: true, billable: true }, task = { id: "d".repeat(24), projectId: project.id, name: "zz task", status: "ACTIVE", billable: true };
    const tasks = "/projects/" + project.id + "/tasks", one = tasks + "/" + task.id, times = { start: "2026-12-21T10:00:00Z", end: "2026-12-21T11:00:00Z" };
    const entry = { id: "9".repeat(24), description: "zz entry", projectId: project.id, taskId: task.id, tagIds: [], billable: true, type: "REGULAR", timeInterval: { ...times, duration: "PT1H" } };
    async function send(role, [method, tail, body], own) {
        const twin = createClockifyEmulator({ role, plan: "ENTERPRISE", rateLimit: false, now: "2026-12-22T07:30:00Z",
            seed: { projects: [project], tasks: [{ ...task, ...own }], groups: [{ id: group, name: "zz group", userIds: [] }] } });
        twin.state.entries.push({ ...entry, workspaceId: twin.workspaceId, userId: twin.userId });
        const stored = twin.state.tasks.find((item) => item.id === task.id), me = (value) => JSON.parse(JSON.stringify(value).replaceAll('"me"', JSON.stringify(twin.userId)));
        Object.assign(stored, me(own));
        const reply = await twin.fetch("/workspaces/" + twin.workspaceId + tail, { method, ...(body && { body: JSON.stringify(me(body)) }) });
        const answer = await reply.json(), { source } = twin.requests.at(-1);
        await twin.close();
        return { status: reply.status, answer, source };
    }
    const mine = { assigneeIds: ["me"] }, none = {}, name = "zz new", create = { ...times, description: "zz", projectId: project.id, taskId: task.id };
    for (const [request, own, statuses, assignees] of [
        [["GET", tasks], mine, [200, 200, 200, 200, 200], 1],
        [["GET", one], mine, [200, 501, 200, 501, 501], 1],
        // A team manager and a member may not take the assignees away, and the project manager of the recording manages the project.
        [["PUT", one, { name }], mine, [200, 200, 501, 403, 403], 0],
        [["PUT", one, { name, ...mine }], mine, [200, 200, 501, 501, 501], 1],
        [["PUT", one, { name, ...mine }], none, [200, 200, 200, 200, 200], 1],
        [["PUT", one, { name, estimate: "PT3H" }], none, [200, 200, 200, 200, 200], 0],
        [["PUT", one, { name, assigneeIds: [] }], none, [501, 501, 501, 501, 501]],
        [["PUT", one, { name, assigneeIds: [other] }], none, [400, 400, 501, 501, 501]],
        [["POST", tasks, { name, ...mine }], none, [201, 501, 501, 501, 501], 1],
        [["POST", tasks, { name, estimate: "PT90M", budgetEstimate: 700 }], none, [201, 501, 501, 501, 501], 0],
        [["POST", tasks, { name, userGroupIds: [group] }], none, [201, 501, 501, 501, 501], 0],
        [["GET", one], { userGroupIds: [group] }, [200, 501, 501, 501, 501], 0],
        [["PUT", one, { name }], { userGroupIds: [group] }, [200, 501, 501, 501, 501], 0],
        [["DELETE", one], { ...mine, status: "DONE" }, [501, 501, 501, 501, 501]],
        [["POST", "/time-entries", create], mine, [201, 501, 501, 501, 501]],
        [["POST", "/time-entries", create], { assigneeIds: [other] }, [501, 501, 501, 501, 501]],
    ]) for (const [index, role] of roles.entries()) {
        const { status, answer, source } = await send(role, request, own), what = [role, ...request.slice(0, 2), JSON.stringify([request[2], own, answer])].join(" ");
        assert.equal(status, statuses[index], what);
        if (status === 501) assert.match(answer.reason, /^(?:No recording |Only an owner and an admin have )/, what);
        if (status >= 400) continue;
        if (assignees !== undefined) assert.equal([answer].flat()[0].assigneeIds.length, assignees, what);
        // The row that the answer cites is one of this role and operation, with the same part of a task.
        const [, file, row] = /^spec\/evidence\/recordings\/(.+)#\/rows\/(\d+)$/.exec(source) ?? assert.fail(what + " " + source);
        const { context, rows } = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/" + file, import.meta.url), "utf8")), seen = rows[row];
        assert.deepEqual([seen.role ?? context.role, seen.method ?? seen.request.method, seen.status], [role, request[0], status], what + " " + source);
        const part = Object.keys(request[2] ?? {}).find((key) => /^(?:assignee|userGroup|estimate)/.test(key));
        if (part) assert.ok(seen.request.body[part], what + " " + source);
        else if (request[0] === "GET") assert.ok([seen.response].flat().some((item) => item.assigneeIds.length || item.userGroupIds?.length), what + " " + source);
    }
    // A rule about the read of every entry answers the other roles.
    for (const [role, row] of [["owner", "reads-nulls.json#/rows/24"], ["project_manager", "reads-role-project-manager-nulls.json#/rows/29"]]) {
        assert.equal((await send(role, ["GET", "/time-entries/" + entry.id], mine)).source, "spec/evidence/recordings/" + row);
    }
});

test("without model decisions too, an owner creates a project with an estimate, members or tasks, and a caller who may create none is refused", async () => {
    const recorded = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/probe-project-writes.json", import.meta.url), "utf8")).rows;
    const send = async (role, body, settings) => {
        const twin = createClockifyEmulator({ role, plan: "ENTERPRISE", rateLimit: false, ...(settings && { settings: { ...createClockifyEmulator().settings, ...settings } }) });
        const [other] = twin.state.users.filter((user) => user.id !== twin.userId), sent = JSON.parse(JSON.stringify(body).replaceAll(/"0+6"/g, JSON.stringify(other.id)));
        const reply = await twin.fetch("/workspaces/" + twin.workspaceId + "/projects", { method: "POST", body: JSON.stringify(sent) }), answer = await reply.json(), { source } = twin.requests.at(-1);
        const people = answer.memberships?.map(({ userId, membershipStatus }) => [userId === twin.userId ? "caller" : userId === other.id ? "other" : userId, membershipStatus]);
        const tasks = twin.state.tasks.filter((task) => task.projectId === answer.id).map(({ name, status, assigneeIds, estimate }) => ({ name, status, assigneeIds, estimate }));
        await twin.close();
        return { status: reply.status, answer, source, people, tasks };
    };
    const [estimated, manned, planned] = [21, 22, 23].map((index) => recorded[index].request.body);
    const time = await send("owner", estimated), team = await send("owner", manned), plan = await send("owner", planned);
    for (const [index, reply] of [time, team, plan].entries()) assert.deepEqual([reply.status, reply.source], [201, "spec/evidence/recordings/probe-project-writes.json#/rows/" + (21 + index)]);
    for (const key of ["estimate", "timeEstimate", "budgetEstimate", "public"]) assert.deepEqual(time.answer[key], recorded[21].response[key], key);
    assert.deepEqual(team.people, [["other", "ACTIVE"], ["caller", "ACTIVE"]]);
    const [{ name, status, assigneeIds, estimate }] = recorded[24].response;
    assert.deepEqual(plan.tasks, [{ name, status, assigneeIds, estimate }]);
    for (const body of [estimated, manned, planned]) {
        for (const role of ["admin", "project_manager", "team_manager", "member"]) {
            const { status, answer } = await send(role, body);
            assert.deepEqual([status, answer.parameter, answer.closest], [501, "role", ["owner"]], role + " " + JSON.stringify(answer));
        }
        const refused = await send("member", body, { onlyAdminsCreateProject: true });
        assert.deepEqual([refused.status, refused.answer.message], [403, "Access Denied"], JSON.stringify(refused.answer));
    }
});

test("a read of a task in a project that the caller does not see names the project, and every other request for it is denied without it", async () => {
    // The team manager and the member, with their own API keys: the project, its hydrated form, its tasks, one task, a new task and an update.
    const seen = [];
    for (const session of ["live-outside-projects", "live-project-details"]) {
        const hidden = (row) => row.status === 403 && row.credential !== "installation token" && /\/projects\/\w+(?:\/tasks(?:\/\w+)?)?$/.test(row.request.path);
        assert.deepEqual(await differences(session, hidden, (row, reply) => {
            if (reply.body?.code === 403) seen.push(row.case);
            return same(row, reply);
        }), [], session);
    }
    assert.deepEqual(seen, ["of-owner.task", "of-owner.task", "of-owner-with-member.task", "private.nobody.task", "private.after-the-group.task"]);
});
