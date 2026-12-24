// The twin against sessions with projects that scripts/live/whole-reply-probe.mjs recorded with one API key for each role.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { replaySession } from "../../scripts/twin/measured.mjs";
import { createClockifyEmulator } from "../emulator.mjs";
import { comparable, differences, same, sameReply } from "./recorded-session.mjs";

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

test("an estimate keeps its amount only when it is active and MANUAL, and without a type it comes from the tasks", async () => {
    assert.deepEqual(await differences("live-estimate-types", (row) => /\/projects/.test(row.request.path), right), []);
});

test("a run of white space in the name of a tag, a client, a project or a task is stored as one space, a no-break space as one more, and none at an end", async () => {
    const named = (row, reply) => same(row, reply) && (row.status >= 400 || JSON.stringify([reply.body].flat().map(({ name }) => name)) === JSON.stringify([row.response].flat().map(({ name }) => name)));
    for (const session of ["live-tag-spaces", "live-tag-spaces-at-the-end", "live-small-gaps"]) {
        assert.deepEqual(await differences(session, (row) => /\/(?:tags|clients|projects|tasks)(?:\/|$)/.test(row.request.path), named), [], session);
    }
    // A rename is recorded with two spaces only, and no recording has a tab at the start or a figure space.
    const twin = createClockifyEmulator({ decisions: "model" }), write = async (method, path, name) => {
        const reply = await twin.fetch("/workspaces/" + twin.workspaceId + "/tags" + path, { method, body: JSON.stringify({ name }) });
        return [reply.status, await reply.json(), reply.headers.get("X-Clockify-Emulator-Evidence")];
    };
    const [status, { id, name }, evidence] = await write("POST", "", "Field  work");
    assert.deepEqual([status, name, evidence], [201, "Field work", null]);
    assert.deepEqual((await write("PUT", "/" + id, "Site  visit")).map((item) => item?.name ?? item), [200, "Site visit", null]);
    for (const [method, path, sent, stored] of [["PUT", "/" + id, "Field \t trip", "Field trip"], ["POST", "", "\tOffice", "Office"], ["POST", "", "Home\u2007office", "Home\u2007office"]]) {
        const [code, tag, mark] = await write(method, path, sent);
        assert.deepEqual([code < 300, tag.name, mark], [true, stored, "inferred"], JSON.stringify(sent));
    }
    assert.deepEqual((await write("PUT", "/" + id, " Field trip ")).slice(1).map((item) => item?.name ?? item), ["Field trip", null]);
});

test("the rate of a member on a project is written and refused as recorded, for each role", async () => {
    assert.deepEqual(await differences("live-project-writes", (row) => /^(?:rates|hourly-rate|cost-rate|read\.after-rates)/.test(row.case), right), []);
});

test("the date of a rate needs seconds and a zone: a project and its members refuse another form, and no recording has one for a task or a person", async () => {
    assert.deepEqual(await differences("live-more-time-forms", (row) => /^(?:project|new-project|member-rate)\.since\./.test(row.case), right), []);
    const twin = createClockifyEmulator({ decisions: "model" }), [person] = twin.state.users, [task] = twin.state.tasks;
    for (const path of ["/projects/" + task.projectId + "/tasks/" + task.id, "/users/" + person.id].flatMap((record) => [record + "/hourly-rate", record + "/cost-rate"])) {
        for (const since of ["2026-01-01", "2026-01-01T08:00:00", "2026-01-01T08:00Z", "2026-01-01T08:00:00+0200"]) {
            const reply = await twin.fetch("/workspaces/" + twin.workspaceId + path, { method: "PUT", body: JSON.stringify({ amount: 100, since }) });
            assert.deepEqual([reply.status, (await reply.json()).parameter], [501, "body.since"], path + " " + since);
        }
    }
});

test("a list of projects by client puts the projects of one client in the order of their names", async () => {
    const order = (row, reply) => same(row, reply) && JSON.stringify(reply.body.map(({ id }) => id)) === JSON.stringify(row.response.map(({ id }) => id));
    assert.deepEqual(await differences("live-page-sizes", (row) => /^projects(?:-by-client)?\./.test(row.case), order), []);
});

test("the reply to a write of members, a rate or an estimate counts no entries, and the reply to a PUT of the project counts them", async () => {
    const steps = /^step\.(?:project-(?:member|group|estimate|renamed)|member-rate|assignee-left)$/;
    const counted = (row, reply) => same(row, reply) && row.response.duration === reply.body.duration;
    assert.deepEqual(await differences("live-change-order", (row) => steps.test(row.case) && /^\/workspaces\/\w+\/projects\/\w+(?:\/|$)/.test(row.request.path) &&
        typeof row.response?.duration === "string", counted), []);
    // Rows 63 to 65 are updates of a project with an hour and 20 minutes, rows 66 to 75 the other writes to it.
    const written = /^(?:project\.(?:update|estimate|members|memberships)|member\.(?:hourly|cost)-rate)\./;
    assert.deepEqual(await differences("live-null-fields", (row) => written.test(row.case) && row.status === 200 && typeof row.response.duration === "string", counted), []);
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
    const judged = (row) => /^(?:create|list|get|update|delete)\./.test(row.case) && row.response?.message !== "Template doesn't belong to Workspace";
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

test("an owner and an admin send a task back with empty lists and zeros, and finish it with its whole body, as recorded", async () => {
    const seen = [];
    assert.deepEqual(await differences("live-task-empty-lists", ({ request }) => /\/tasks\/[^/]+$/.test(request.path), (row, reply) => {
        seen.push(row.role + " " + reply.status);
        return sameReply(row, reply);
    }), []);
    assert.deepEqual([seen.length, ...new Set(seen)], [24, "owner 200", "admin 200"]);
    // The finished task keeps its assignee, and the reply to its deletion is the whole task.
    assert.deepEqual(await differences("live-task-delete-assigned", ({ request }) => /\/tasks(?:\/[^/]+)?$/.test(request.path), sameReply), []);
});

test("without model decisions too, a request about a task with assignees is answered where a recording of the role shows one, and cites it", async () => {
    const roles = ["owner", "admin", "project_manager", "team_manager", "member"], other = "e".repeat(24), group = "f".repeat(24);
    const project = { id: "c".repeat(24), name: "zz project", public: true, billable: true }, task = { id: "d".repeat(24), projectId: project.id, name: "zz task", status: "ACTIVE", billable: true };
    const tasks = "/projects/" + project.id + "/tasks", one = tasks + "/" + task.id, times = { start: "2026-12-21T10:00:00Z", end: "2026-12-21T11:00:00Z" };
    const entry = { id: "9".repeat(24), description: "zz entry", projectId: project.id, taskId: task.id, tagIds: [], billable: true, type: "REGULAR", timeInterval: { ...times, duration: "PT1H" } };
    async function send(role, [method, tail, body], own, decisions) {
        const twin = createClockifyEmulator({ role, plan: "ENTERPRISE", rateLimit: false, now: "2026-12-22T07:30:00Z", ...(decisions && { decisions }),
            seed: { projects: [project], tasks: [{ ...task, ...own }], groups: [{ id: group, name: "zz group", userIds: [] }] } });
        twin.state.entries.push({ ...entry, workspaceId: twin.workspaceId, userId: twin.userId });
        const stored = twin.state.tasks.find((item) => item.id === task.id), me = (value) => JSON.parse(JSON.stringify(value).replaceAll('"me"', JSON.stringify(twin.userId)));
        Object.assign(stored, me(own));
        const reply = await twin.fetch("/workspaces/" + twin.workspaceId + tail, { method, ...(body && { body: JSON.stringify(me(body)) }) });
        const answer = await reply.json(), { source } = twin.requests.at(-1);
        await twin.close();
        return { status: reply.status, answer, source, decision: reply.headers.get("X-Clockify-Emulator-Decision") };
    }
    const mine = { assigneeIds: ["me"] }, none = {}, name = "zz new", create = { ...times, description: "zz", projectId: project.id, taskId: task.id };
    for (const [request, own, statuses, assignees] of [
        [["GET", tasks], mine, [200, 200, 200, 200, 200], 1],
        [["GET", one], mine, [200, 200, 200, 501, 501], 1],
        // A team manager and a member may not take the assignees away, and the project manager of the recording manages the project.
        [["PUT", one, { name }], mine, [200, 200, 501, 403, 403], 0],
        [["PUT", one, { name, ...mine }], mine, [200, 200, 501, 501, 501], 1],
        // A team manager and a member change neither in a project of the owner (live-manager-task-updates.json rows 14 and 15, live-member-task-updates.json rows 14 and 16).
        [["PUT", one, { name, ...mine }], none, [200, 200, 200, 403, 403], 1],
        [["PUT", one, { name, estimate: "PT3H" }], none, [200, 200, 200, 403, 403], 0],
        // An empty list is recorded for the first three roles, and a zero for an owner and an admin, for a task that has it already.
        [["PUT", one, { name, assigneeIds: [] }], none, [200, 200, 200, 501, 501], 0],
        [["PUT", one, { name, assigneeIds: [], userGroupIds: [] }], mine, [200, 200, 501, 501, 501], 0],
        [["PUT", one, { name, estimate: "PT0S", budgetEstimate: 0 }], none, [200, 200, 200, 200, 200], 0],
        [["PUT", one, { name, budgetEstimate: 0 }], { budgetEstimate: 900 }, [200, 501, 200, 200, 200], 0],
        [["PUT", one, { name, budgetEstimate: 900 }], { budgetEstimate: 900 }, [200, 501, 200, 200, 200], 0],
        [["PUT", one, { name, userGroupIds: [] }], { userGroupIds: [group] }, [501, 501, 501, 501, 501]],
        [["POST", tasks, { name, assigneeIds: [], userGroupIds: [] }], none, [201, 501, 501, 501, 501], 0],
        [["PUT", one, { name, assigneeIds: [other] }], none, [400, 400, 501, 501, 501]],
        [["POST", tasks, { name, ...mine }], none, [201, 501, 201, 201, 201], 1],
        [["POST", tasks, { name, estimate: "PT90M", budgetEstimate: 700 }], none, [201, 501, 501, 201, 201], 0],
        [["POST", tasks, { name, userGroupIds: [group] }], none, [201, 501, 501, 201, 201], 0],
        [["GET", one], { userGroupIds: [group] }, [200, 501, 200, 501, 501], 0],
        [["PUT", one, { name }], { userGroupIds: [group] }, [200, 501, 501, 501, 501], 0],
        [["DELETE", one], { ...mine, status: "DONE" }, [200, 200, 501, 403, 403], 1],
        [["DELETE", one], { userGroupIds: [group], status: "DONE" }, [501, 501, 501, 403, 403]],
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
    // A model decision also takes the empty lists that no recording of the role has, and only such a reply says that the model decided.
    for (const [role, body, own, decided] of [...roles.map((role, index) => [role, { name, assigneeIds: [] }, none, index < 3 ? null : "model"]),
        ["owner", { name, userGroupIds: [] }, { userGroupIds: [group] }, "model"]]) {
        const { status, answer, decision } = await send(role, ["PUT", one, body], own, "model");
        assert.deepEqual([status, answer.assigneeIds, answer.userGroupIds, decision], [200, [], [], decided], role + " " + JSON.stringify(answer));
    }
    // A rule about the read of every entry answers the other roles.
    for (const [role, row] of [["owner", "reads-nulls.json#/rows/24"], ["project_manager", "live-project-manager.json#/rows/57"]]) {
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
    // An empty list says what a missing one does.
    for (const [field, row] of [["memberships", 61], ["tasks", 62]]) {
        const { status, source, people, tasks } = await send("owner", { name: "zz " + field, isPublic: true, [field]: [] });
        assert.deepEqual([status, source, people, tasks], [201, "spec/evidence/recordings/live-null-fields.json#/rows/" + row, [["caller", "ACTIVE"]], []]);
    }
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

const session = (name) => JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/" + name + ".json", import.meta.url), "utf8"));

test("a project manager reads and changes the project that it manages, and its tasks, as recorded", async () => {
    // The row that gives the role names the person. No other row says whose key the role has.
    for (const [name, grant, count] of [["repeats-project-manager-r13", 2, 50], ["omit-defaults-roles", 17, 2], ["omit-defaults", 26, 1]]) {
        const run = session(name), callers = { project_manager: run.rows[grant].request.path.split("/")[4] }, wrong = [];
        let judged = 0;
        await replaySession(name + ".json", { ...run, context: { ...run.context, callers } }, new Map(), (item, row, { body, recordedIds }) => {
            if (item.role !== "project_manager" || !row.request.path.includes("/projects/")) return;
            judged++;
            if (!item.matched) wrong.push([item.index, row.case, item.recorded, item.twin, body?.message]);
            else if (name.startsWith("omit")) {
                const own = JSON.parse(JSON.stringify(body).replace(/[0-9a-f]{24}/g, (id) => recordedIds.get(id) ?? id)), shown = Object.fromEntries(Object.keys(row.response).map((key) => [key, own[key]]));
                const members = (reply) => ({ ...reply, memberships: reply.memberships?.map(({ userId, hourlyRate, costRate }) => ({ userId, hourlyRate, costRate })) });
                assert.deepEqual(members(shown), members(row.response), name + " " + item.index);
            }
        });
        assert.deepEqual([judged, wrong], [count, []], name);
    }
});

test("each answer to a project manager about the project that it manages cites its row, and the others say what is not recorded", async () => {
    const [id, task, boss, other] = ["c", "d", "e", "f"].map((digit) => digit.repeat(24)), project = "/projects/" + id, tasks = project + "/tasks", one = tasks + "/" + task;
    const granted = (row) => "recordings/repeats-project-manager-r13.json#/rows/" + row, kept = (row) => "recordings/clears-project-manager.json#/rows/" + row, matrix = (row) => "role-access-matrix.json#/rows/" + row;
    const denied = "Access Denied", hidden = "Action not allowed. Enable rates in your workspace settings.", rate = { amount: 2500 };
    const permissions = (whoCanCreateTasks, whoCanCreateProjectsAndClients = "EVERYONE") => ({ entityCreationPermissions: { whoCanCreateTasks, whoCanCreateProjectsAndClients, whoCanCreateTags: "EVERYONE" } });
    async function send(decisions, { settings, archived = false, isPublic = true, member = true, status = "ACTIVE" }, [method, path, body]) {
        const { workspaceId, userId, settings: own } = createClockifyEmulator({ role: "project_manager" });
        const person = (userId, name, roles) => ({ id: userId, name, email: name + "@example.invalid", status: "ACTIVE", settings: { timeZone: "UTC", weekStart: "MONDAY" }, roles,
            memberships: [{ userId, targetId: workspaceId, membershipType: "WORKSPACE", membershipStatus: "ACTIVE" }] });
        const twin = createClockifyEmulator({ role: "project_manager", workspaceId, userId, decisions, rateLimit: false, settings: { ...own, ...settings }, seed: {
            users: [person(userId, "manager", [{ role: "PROJECT_MANAGER", entities: [{ id }] }]), person(boss, "boss", [{ role: "OWNER" }]), person(other, "other", [])],
            projects: [{ id, name: "zz project", public: isPublic, archived, billable: true, note: "zz note",
                memberships: [boss, ...(member ? [userId] : [])].map((each) => ({ userId: each, membershipStatus: "ACTIVE" })) }],
            tasks: [{ id: task, projectId: id, name: "zz task", status }] } });
        const reply = await twin.fetch("/workspaces/" + workspaceId + path, { method, ...(body && { body: JSON.stringify(body) }) });
        const answer = await reply.json(), { source } = twin.requests.at(-1), state = structuredClone(twin.state);
        await twin.close();
        return { status: reply.status, answer, source: source?.replace("spec/evidence/", ""), project: state.projects.find((item) => item.id === id), tasks: state.tasks.filter((item) => item.id === task),
            evidence: reply.headers.get("X-Clockify-Emulator-Evidence") };
    }
    const done = { status: "DONE" }, archived = { archived: true }, hiddenProject = { isPublic: false }, closed = { settings: { onlyAdminsCreateProject: true, ...permissions("EVERYONE", "ADMINS") } };
    const forAdmins = { settings: { onlyAdminsCreateTask: true, ...permissions("ADMINS") } }, forManagers = { settings: { onlyAdminsCreateTask: true, ...permissions("ADMINS_AND_PROJECT_MANAGERS") } };
    const open = { settings: { onlyAdminsSeeBillableRates: false } };
    const read = ["GET", project], archive = ["PUT", project, archived], estimate = ["PATCH", project + "/estimate", { timeEstimate: { estimate: "PT10H", type: "MANUAL", resetOption: null, active: true, includeNonBillable: true } }];
    const add = ["POST", project + "/memberships", { userIds: [other] }], rates = ["PATCH", project + "/memberships", { memberships: [{ userId: other, hourlyRate: rate }] }], template = ["PATCH", project + "/template", { isTemplate: true }];
    const memberRate = ["PUT", project + "/users/" + boss + "/hourly-rate", rate], taskRate = ["PUT", one + "/hourly-rate", rate];
    const create = ["POST", tasks, { name: "zz new" }], rename = ["PUT", one, { name: "zz new" }], remove = ["DELETE", one], removeProject = ["DELETE", project];
    for (const decisions of ["recorded", "model"]) for (const [state, request, status, source, text] of [
        [{}, read, 200, granted(56)], [archived, read, 200, granted(56)], [hiddenProject, read, 200, kept(15)], [{ ...hiddenProject, ...archived }, read, 200, kept(15)],
        [{}, archive, 200, granted(55)], [hiddenProject, archive, 200, "recordings/omit-defaults-roles.json#/rows/92"],
        [{}, ["PUT", project, { name: "zz new", note: "zz", billable: true, isPublic: true, color: "#03A9F4" }], 200, granted(55)],
        [{}, estimate, 200, granted(59)], [hiddenProject, estimate, 200, kept(0)], [{ ...hiddenProject, ...closed }, template, 403, kept(16), denied],
        [{}, add, 200, granted(63)], [{}, ["POST", add[1], { ...add[2], remove: false }], 200, granted(63)], [hiddenProject, add, 200, matrix(365)],
        [{}, rates, 403, granted(67), hidden], [hiddenProject, rates, 403, kept(17), hidden],
        [{}, memberRate, 403, granted(71), hidden], [{}, ["PUT", memberRate[1].replace("hourly", "cost"), rate], 403, granted(75), hidden],
        [{ ...hiddenProject, ...archived, ...closed }, removeProject, 403, granted(88), denied],
        [{}, ["GET", tasks], 200, granted(4)], [hiddenProject, ["GET", tasks], 200, matrix(366)],
        [{}, ["GET", one], 200, granted(8)], [done, ["GET", one], 200, granted(8)], [hiddenProject, ["GET", one], 200, matrix(369)],
        [{}, create, 201, granted(3)], [hiddenProject, create, 201, matrix(370)], [{ ...hiddenProject, ...forAdmins }, create, 403, matrix(904), denied],
        [{}, rename, 200, granted(7)], [done, rename, 200, granted(7)], [hiddenProject, rename, 200, matrix(374)], [{ ...hiddenProject, ...forAdmins }, rename, 403, matrix(908), denied],
        [done, remove, 200, granted(20)], [{}, taskRate, 403, granted(11), denied], [{}, ["PUT", one + "/cost-rate", rate], 403, granted(15), denied],
    ]) {
        const reply = await send(decisions, state, request), what = [decisions, JSON.stringify(state), ...request.slice(0, 2), JSON.stringify(reply.answer)].join(" ");
        assert.deepEqual([reply.status, reply.source], [status, source], what);
        if (status >= 400) assert.deepEqual(reply.answer, { code: 501, message: text }, what);
    }
    // An update without isPublic makes a public project private. That is recorded for the owner and an administrator, and not for the project's manager.
    for (const [state, request, isPublic, evidence] of [[{}, archive, false, "inferred"], [{}, ["PUT", project, { ...archived, isPublic: true }], true, null], [hiddenProject, archive, false, null]]) {
        const reply = await send("model", state, request);
        assert.deepEqual([reply.status, reply.project.public, reply.evidence], [200, isPublic, evidence], JSON.stringify([state, request]));
    }
    const unshown = { member: false, ...hiddenProject };
    for (const [state, request, parameter, reason] of [
        [{}, ["PUT", project, { clientId: other }], "body.clientId", /sends clientId in the body/], [{}, ["PUT", project, { hourlyRate: rate }], "body.hourlyRate", /sends hourlyRate in the body/],
        [archived, ["PUT", project, { archived: false }], "seed.projects", /only for an active project/], [hiddenProject, remove, "seed.projects", /private project that it manages/],
        [{ ...archived, ...closed }, removeProject, "seed.projects", /public project that it manages/], [{ ...hiddenProject, ...closed }, removeProject, "seed.projects", /only for an archived project/],
        [{}, template, "seed.projects", /public project that it manages/], [hiddenProject, template, "settings.onlyAdminsCreateProject", /only while onlyAdminsCreateProject is true/],
        [{ ...hiddenProject, ...archived }, removeProject, "settings.onlyAdminsCreateProject", /only while onlyAdminsCreateProject is true/],
        [{}, remove, "seed.tasks", /only for a task that is DONE/], [{}, ["POST", add[1], { ...add[2], remove: true }], "body.remove", /takes members out/],
        ...[["9".repeat(24)], [], undefined].map((userIds) => [{}, ["POST", add[1], { userIds, remove: false }], "body.userIds", /only with userIds/]),
        [{}, ["PATCH", rates[1], { memberships: [{ userId: other }] }], "body.memberships", /that it made itself/],
        [{}, ["PUT", memberRate[1].replace(boss, other), rate], "path.userId", /only for the rate of a member of the project/],
        [open, taskRate, "settings.onlyAdminsSeeBillableRates", /onlyAdminsSeeBillableRates false/], [open, memberRate, "settings.onlyAdminsSeeBillableRates", /onlyAdminsSeeBillableRates false/],
        [hiddenProject, taskRate, "seed.projects", /private project that it manages/], [hiddenProject, memberRate, "seed.projects", /private project that it manages/],
        ...[create, rename, remove].map((request) => [{ ...done, ...forAdmins }, request, "settings.entityCreationPermissions", /this public project while whoCanCreateTasks is not EVERYONE/]),
        ...[create, rename].map((request) => [{ ...hiddenProject, ...forManagers }, request, "settings.entityCreationPermissions", /this private project while whoCanCreateTasks is not EVERYONE/]),
        ...[read, archive, estimate, add, ["GET", tasks], ["GET", one], create, rename].map((request) => [unshown, request, "seed.projects", /private project that it manages and is no member of/]),
    ]) {
        const { status, answer } = await send("recorded", state, request), what = [JSON.stringify(state), ...request.slice(0, 2), JSON.stringify(answer)].join(" ");
        assert.deepEqual([status, answer.parameter], [501, parameter], what);
        assert.match(answer.reason, reason, what);
    }
    // The state after a change: what the update leaves out, the new member, and the task that is gone.
    const { project: after } = await send("recorded", {}, archive);
    assert.deepEqual([after.archived, after.billable, after.public, after.note, after.name], [true, false, false, "zz note", "zz project"]);
    assert.equal((await send("recorded", {}, add)).project.memberships.some((member) => member.userId === other), true);
    assert.deepEqual((await send("recorded", done, remove)).tasks, []);
});

test("a person renames and deletes its own template, whatever its project is", async () => {
    // The owner's template holds a private project, and the others a public one. A second rename finds the name taken. Clockify says at random that a
    // deleted template belongs to no user or to no workspace.
    for (const name of ["repeats-misc", "repeats-admin-misc", "repeats-team-manager-misc", "repeats-project-manager-misc"]) {
        const wrong = [], seen = [];
        await replaySession(name + ".json", session(name), new Map(), (item, row) => {
            if (!/\/templates/.test(row.path)) return;
            if (row.method !== "GET") seen.push(row.method + " " + item.twin.status);
            if (!item.matched && !(item.same.status && /^Template doesn't belong to/.test(item.recorded.message))) wrong.push([item.index, item.case, item.recorded, item.twin]);
        });
        assert.deepEqual([wrong, seen.slice(0, 6)], [[], ["POST 200", "POST 400", "PATCH 200", "PATCH 400", "DELETE 200", "DELETE 500"]], name);
    }
});

test("a project manager manages the project that it makes, and of another role nobody knows it", async () => {
    // The walk of role-access-matrix.json makes each of these projects with the key of the project manager, just before the request.
    const matrix = (row) => "role-access-matrix.json#/rows/" + row, rows = JSON.parse(readFileSync(new URL("../../spec/evidence/role-access-matrix.json", import.meta.url), "utf8")).rows;
    async function own(role, decisions, isPublic) {
        const twin = createClockifyEmulator({ role, decisions, rateLimit: false });
        const send = async (method, path, body) => {
            const reply = await twin.fetch("/workspaces/" + twin.workspaceId + path, { method, ...(body && { body: JSON.stringify(body) }) }), text = await reply.text();
            return { status: reply.status, body: text && JSON.parse(text), source: twin.requests.at(-1).source?.replace("spec/evidence/", ""), evidence: reply.headers.get("X-Clockify-Emulator-Evidence") };
        };
        const accepted = async (...request) => {
            const { status, body } = await send(...request);
            assert.ok(status < 300, [role, decisions, isPublic, ...request.slice(0, 2), JSON.stringify(body)].join(" "));
            return body.id;
        };
        const id = await accepted("POST", "/projects", { name: "zz own", isPublic }), project = "/projects/" + id;
        const task = project + "/tasks/" + await accepted("POST", project + "/tasks", { name: "zz own task" });
        await accepted("PUT", task, { name: "zz own task", status: "DONE" });
        return { twin, send, id, project, task };
    }
    const change = (project) => ["PUT", project, { name: "zz own", archived: true }], replace = (project, userId) => ["PATCH", project + "/memberships", { memberships: [{ userId }] }];
    for (const decisions of ["recorded", "model"]) {
        const open = await own("project_manager", decisions, true), closed = await own("project_manager", decisions, false);
        for (const [{ send }, request, status, source, name] of [
            [open, replace(open.project, open.twin.userId), 200, matrix(467), "project.memberships_replace"], [open, ["DELETE", open.task], 200, "recordings/repeats-project-manager-r13.json#/rows/20", "task.delete"],
            [closed, change(closed.project), 200, "recordings/omit-defaults-roles.json#/rows/92"], [closed, ["DELETE", closed.project], 200, matrix(462), "project.delete_managed"],
        ]) {
            const reply = await send(...request);
            assert.deepEqual([reply.status, reply.source], [status, source], decisions + " " + request.slice(0, 2).join(" ") + " " + JSON.stringify(reply.body));
            if (name) assert.equal(rows.find((row) => row.role === "project_manager" && row.profile === "a" && row.case === name).status, status, name);
        }
        assert.equal(closed.twin.state.projects.some(({ id }) => id === closed.id), false);
        // Its role lists the project, as for one that the owner gave it, and no longer after the deletion. No recording lists the roles after such a creation.
        const listed = async ({ twin, send }) => {
            const { body, evidence } = await send("GET", "/users?include-roles=true&page-size=200");
            return [evidence, body.find(({ id }) => id === twin.userId).roles.find(({ role }) => role === "PROJECT_MANAGER").entities.map(({ id }) => id)];
        };
        const before = createClockifyEmulator({ role: "project_manager" }), given = before.state.users.find(({ id }) => id === before.userId).roles[0].entities.map(({ id }) => id);
        assert.deepEqual(await listed(open), ["inferred", [...given, open.id]]);
        assert.deepEqual(await listed(closed), ["inferred", given]);
        // The project of another person is refused as before.
        const other = open.twin.state.projects.find(({ id, public: shown }) => shown && id !== open.id && !given.includes(id));
        assert.equal((await open.send(...change("/projects/" + other.id))).status, 403);

        for (const role of ["member", "team_manager"]) {
            const { send, twin, project, task } = await own(role, decisions, true);
            for (const request of [change(project), replace(project, twin.userId), ["DELETE", task], ["DELETE", project]]) {
                const { status, body } = await send(...request);
                assert.deepEqual([status, body.parameter], [501, "path.projectId"], [role, decisions, ...request.slice(0, 2)].join(" "));
                assert.match(body.reason, /that it made itself/);
            }
            const other = twin.state.projects.find((item) => item.public && item.id !== project.split("/").at(-1));
            assert.equal((await send(...change("/projects/" + other.id))).status, 403);
        }
    }
});

test("a member and a team manager write the tasks of a private project that they belong to, until the workspace reserves that", async () => {
    // The walk of the roles made the project and its task with the owner's key, and the owner's run had set the estimate of the task that the others repeat. In its state c the three roles had no right to create a task.
    const { rows } = JSON.parse(readFileSync(new URL("../../spec/evidence/role-access-matrix.json", import.meta.url), "utf8"));
    const project = "c".repeat(24), task = "d".repeat(24), create = ["POST", "", { name: "zz new" }], taken = ["POST", "", { name: "zz task" }];
    const update = ["PUT", "/" + task, { name: "zz task", estimate: "PT3H", status: "ACTIVE" }];
    const reserved = (whoCanCreateTasks) => ({ onlyAdminsCreateTask: true, entityCreationPermissions: { whoCanCreateTasks, whoCanCreateProjectsAndClients: "EVERYONE", whoCanCreateTags: "EVERYONE" } });
    async function answer(role, decisions, [method, path, body], { settings, scope, archived = false, status = "ACTIVE", joined = true } = {}) {
        const { userId, ...base } = createClockifyEmulator({ role }), people = base.state.users.map(({ id }) => id).filter((id) => id !== userId || joined);
        const twin = createClockifyEmulator({ role, decisions, rateLimit: false, settings: { ...base.settings, ...settings }, scope: { ...base.scope, ...scope }, seed: {
            projects: [{ id: project, name: "zz private", public: false, archived, billable: false, memberships: people.map((id) => ({ userId: id, membershipStatus: "ACTIVE" })) }],
            tasks: [{ id: task, projectId: project, name: "zz task", estimate: "PT3H", status }] } });
        const reply = await twin.fetch(`/workspaces/${twin.workspaceId}/projects/${project}/tasks${path}`, { method, body: JSON.stringify(body) });
        return { status: reply.status, code: (await reply.json()).code ?? null, source: twin.requests.at(-1).source };
    }
    for (const decisions of ["recorded", "model"]) for (const [role, [created, repeated, updated, refusedCreation, refusedUpdate]] of [["member", [199, 200, 203, 877, 881]], ["team_manager", [548, 549, 552, 931, 935]]]) {
        const inState = (who) => ({ settings: reserved(who), scope: { teamManagerCreation: false } });
        for (const [request, row, name, state] of [
            [create, created, "task.create_joined"], [update, updated, "task.update_joined"], [taken, repeated, "task.create_duplicate_name"],
            [create, refusedCreation, "task.create_joined", inState("ADMINS")], [update, refusedUpdate, "task.update_joined", inState("ADMINS")],
            [create, refusedCreation, "task.create_joined", inState("ADMINS_AND_PROJECT_MANAGERS")],
        ]) {
            const recorded = rows[row], label = [decisions, role, name, JSON.stringify(state)].join(" "), reply = await answer(role, decisions, request, state);
            assert.deepEqual([recorded.role, recorded.case, recorded.profile], [role, name, state ? "c" : "a"], label);
            assert.deepEqual([reply.status, reply.code], [recorded.status, recorded.code], label);
            // The refusal of a taken name cites the owner's row, which holds the text.
            if (request !== taken) assert.equal(reply.source, "spec/evidence/role-access-matrix.json#/rows/" + row, label);
        }
        for (const request of [create, update]) assert.equal((await answer(role, decisions, request, { joined: false })).status, 403, role);
    }
    // The walk had an active project and an active task, and no team manager with the right while the workspace reserves the creation.
    for (const [role, request, state] of [["member", create, { archived: true }], ["member", update, { status: "DONE" }], ["team_manager", create, { settings: reserved("ADMINS"), scope: { teamManagerCreation: true } }]]) {
        assert.equal((await answer(role, "recorded", request, state)).status, 501, role + JSON.stringify(state));
    }
});

test("without model decisions too, the settings that the workspace of the live recordings has for itself keep no request about projects, tasks and entries from its answer", async () => {
    const open = [], seen = new Set();
    for (const name of ["live-outside-projects", "live-task-rates", "live-other-entries", "live-read-lag", "live-read-lag-of-roles", "live-settings-entries", "live-settings-entry-reports", "probe-project-records"]) {
        await replaySession(name + ".json", { ...session(name), decisions: "recorded" }, new Map(), ({ index, role, matched, recorded, twin }, { method, path }) => {
            const table = ["time-entries", "tasks", "projects"].find((name) => path.includes("/" + name));
            // The default mode knows a change of the members and of the template mark only for the project of the first recordings, and says so. So no project is a template here.
            if (!table || /\/(?:memberships|template|from-template)$/.test(path)) return;
            // The lists of a team manager ask for a right that no reply of the recordings states.
            if (/scope\.managerEntryVisibility/.test(twin.message)) return;
            if (matched) seen.add([method, table, role, recorded.status].join(" "));
            else open.push([name, index, role, method, path, recorded.status, twin.status, twin.message].join(" "));
        });
    }
    assert.deepEqual(open, []);
    // Each role reads all three, and makes, changes and deletes projects and tasks or is refused it.
    for (const role of ["owner", "admin", "team_manager", "member"]) for (const table of ["projects", "tasks", "time-entries"]) assert.ok(seen.has(["GET", table, role, 200].join(" ")), role + " " + table);
    for (const kind of ["POST tasks owner 201", "PUT tasks owner 200", "DELETE tasks owner 200", "DELETE projects owner 200", "PATCH projects owner 200", "POST tasks admin 201", "PUT tasks admin 200",
        "DELETE tasks admin 200", "POST tasks member 403", "PUT tasks member 403", "POST tasks team_manager 403", "PUT tasks team_manager 403"]) assert.ok(seen.has(kind), kind);
});

test("in a project of the owner, a team manager and a member rename a task without assignees and change neither its assignees nor its estimate, as recorded", async () => {
    for (const [name, statuses] of [["live-manager-task-updates", [200, 403, 403, 200, 403, 403]], ["live-five-gaps", [403, 403]], ["live-member-task-updates", [200, 403, 403, 200, 403, 403]],
        ["live-manager-in-project", [200, 403, 403, 200, 200, 200, 403, 403, 200, 403, 403]]]) {
        const seen = [];
        assert.deepEqual(await differences(name, ({ path }) => path.includes("/tasks"), (row, reply) => {
            if (row.role !== "owner" && row.method === "PUT") seen.push(reply.status);
            return sameReply(row, reply);
        }), []);
        assert.deepEqual(seen, statuses, name);
    }
    // Whether they belong to the project changes nothing, also through a user group (live-everyday-gaps.json rows 65 and 67). The estimate that the task has
    // already stays accepted. An archived project, a finished task and a caller with a second role as manager of the project have no recording.
    const project = { id: "c".repeat(24), name: "zz project", public: true }, task = { id: "d".repeat(24), projectId: project.id, name: "zz task", status: "ACTIVE" }, person = "6".repeat(24);
    const inside = { memberships: [{ userId: person, membershipType: "PROJECT", membershipStatus: "ACTIVE" }] }, grouped = { userGroups: [{ id: "f".repeat(24) }] };
    const manager = { role: "TEAM_MANAGER", entities: [] }, manages = { role: "PROJECT_MANAGER", entities: [{ id: project.id }] };
    const cases = [[{}, [manager, manages], [501, 501, 501]]];
    for (const roles of [[manager], []]) cases.push(...[{}, inside, grouped, { ...inside, public: false }].map((own) => [own, roles, [403, 403, 200]]),
        [{ ...inside, archived: true }, roles, [501, 501]], [inside, roles, [501, 501], { status: "DONE" }]);
    for (const [own, roles, statuses, state] of cases) {
        for (const [index, change] of [{ assigneeIds: [person] }, { estimate: "PT1H" }, { estimate: "PT0S" }].slice(0, statuses.length).entries()) {
            const twin = createClockifyEmulator({ plan: "ENTERPRISE", rateLimit: false, seed: { projects: [{ ...project, ...own }], tasks: [{ ...task, ...state }], users: [{ id: person, name: "Person", status: "ACTIVE", roles }] } });
            const reply = await twin.asUser(person, { settings: twin.settings }).fetch(`/workspaces/${twin.workspaceId}/projects/${project.id}/tasks/${task.id}`,
                { method: "PUT", body: JSON.stringify({ name: "zz new", ...change }) });
            assert.equal(reply.status, statuses[index], JSON.stringify([own, roles, state, change, await reply.json()]));
            if (reply.status === 403) assert.equal(reply.headers.get("X-Clockify-Emulator-Evidence"), null, JSON.stringify([own, roles, change]));
            await twin.close();
        }
    }
});

test("a project manager changes the people, the groups and the time estimate of a task, and the budget stays", async () => {
    const twin = createClockifyEmulator({ plan: "ENTERPRISE", rateLimit: false }), [project] = twin.state.projects, group = { id: "f".repeat(24), name: "zz group", userIds: [] };
    twin.state.groups.push(group);
    project.public = true;
    const { userId } = twin.asRole("project_manager"), task = { id: "d".repeat(24), projectId: project.id, name: "zz task", status: "ACTIVE", budgetEstimate: 900 };
    twin.state.users.find(({ id }) => id === userId).roles[0].entities = [{ id: project.id }];
    twin.state.tasks.push(task);
    const manager = twin.asUser(userId, { settings: twin.settings });
    const path = "/workspaces/" + twin.workspaceId + "/projects/" + project.id + "/tasks/" + task.id, people = [userId, twin.userId];
    const change = async (body) => {
        const reply = await manager.fetch(path, { method: "PUT", body: JSON.stringify({ name: task.name, ...body }) }), read = await (await twin.fetch(path)).json();
        return [reply.status, (await reply.json()).budgetEstimate, read.assigneeIds, read.userGroupIds, read.estimate, read.budgetEstimate];
    };
    // live-project-manager.json rows 71 to 82: each row is the change, and the next one what the owner reads.
    assert.deepEqual(await change({ assigneeIds: people }), [200, null, people, [], "PT0S", 900]);
    assert.deepEqual(await change({ assigneeIds: [] }), [200, null, [], [], "PT0S", 900]);
    assert.deepEqual(await change({ estimate: "PT2H", assigneeIds: people.slice(0, 1) }), [200, null, people.slice(0, 1), [], "PT2H", 900]);
    assert.deepEqual(await change({ budgetEstimate: 5000 }), [200, null, [], [], "PT2H", 900]);
    assert.deepEqual(await change({ userGroupIds: [group.id] }), [200, null, [], [group.id], "PT2H", 900]);
    await twin.close();
});

test("a session of everyday requests gets its recorded replies: tasks of lower roles, a hydrated project, people of a group and each part of a shared report's filter", async () => {
    // The recorder keeps only the IDs of the people, and only the workspace itself knows the ID of its currency.
    const ids = (people) => people.map(({ id }) => id).toSorted().join();
    const equal = (row, reply) => /^people\./.test(row.case) ? same(row, reply) && ids(reply.body) === ids(row.response) : /^hydrated\./.test(row.case) ? right(row, reply) : sameReply(row, reply);
    assert.deepEqual(await differences("live-everyday-gaps", () => true, equal), []);
});

test("a shared report without amounts keeps the earned ones in its list, and its link has an empty list", async () => {
    assert.deepEqual(await differences("live-open-shared-filter"), []);
});

test("a new shared report with a value that no recording has is marked as inferred, or gets a 501 that names the form", async () => {
    const twin = createClockifyEmulator({ decisions: "model", rateLimit: false }), create = async (filter, type = "SUMMARY") => {
        const reply = await twin.fetch(`/workspaces/${twin.workspaceId}/shared-reports`, { method: "POST", body: JSON.stringify({ name: "Report " + twin.state.sharedReports.length, isPublic: true, type,
            filter: { dateRangeStart: "2026-12-01T00:00:00Z", dateRangeEnd: "2026-12-02T00:00:00Z", ...(type === "SUMMARY" && { summaryFilter: { groups: ["PROJECT"] } }), ...filter } }) });
        return [reply.status, reply.headers.get("X-Clockify-Emulator-Evidence"), (await reply.json()).parameter];
    };
    for (const filter of [{ billable: true }, { archived: false }, { approvalState: "UNAPPROVED" }, { sortOrder: "ASCENDING" }]) assert.deepEqual(await create(filter), [200, null, undefined]);
    for (const filter of [{ billable: false }, { approvalState: "APPROVED" }]) assert.deepEqual(await create(filter), [200, "inferred", undefined]);
    assert.deepEqual(await create({ billable: true, detailedFilter: { page: 1, pageSize: 50 } }, "DETAILED"), [200, "inferred", undefined]);
    for (const [key, value] of Object.entries({ weekStart: "SUNDAY", dateRangeType: "LAST_WEEK", amounts: ["COST"], customFields: [] })) assert.deepEqual(await create({ [key]: value }), [501, null, "body.filter." + key]);
    // The ways to choose records: the recordings have CONTAINS and ALL, a report knows a few more, and a mistyped one is found when the report is made.
    const chosen = (value) => ({ ids: ["a".repeat(24)], contains: "CONTAINS", status: "ALL", ...value }), tagged = (value) => ({ tags: chosen({ containedInTimeentry: "CONTAINS", ...value }) });
    assert.deepEqual(await create({ clients: chosen(), ...tagged() }), [200, null, undefined]);
    for (const filter of [{ clients: chosen({ status: "ARCHIVED" }) }, { clients: chosen({ contains: "DOES_NOT_CONTAIN" }) }, tagged({ containedInTimeentry: "CONTAINS_ONLY" })]) {
        assert.deepEqual(await create(filter), [200, "inferred", undefined]);
    }
    assert.deepEqual(await create({ clients: chosen({ status: "BANANA" }) }), [501, null, "body.filter.clients.status"]);
    assert.deepEqual(await create(tagged({ containedInTimeentry: "BANANA" })), [501, null, "body.filter.tags.containedInTimeentry"]);
    // Only earned amounts are recorded in the list, also beside HIDE_AMOUNT, where Clockify stores them.
    assert.deepEqual(await create({ amountShown: "HIDE_AMOUNT", amounts: ["EARNED"] }), [200, null, undefined]);
    assert.deepEqual(await create({ amountShown: "COST" }), [200, "inferred", undefined]);
    // No recording has a WEEKLY report without amounts, or an update of any report without them.
    assert.deepEqual(await create({ amountShown: "HIDE_AMOUNT", weeklyFilter: { group: "PROJECT", subgroup: "TIME" }, dateRangeEnd: "2026-12-07T23:59:59Z" }, "WEEKLY"), [200, "inferred", undefined]);
    for (const { id, name, filter: { amountShown } } of twin.state.sharedReports) {
        const reply = await twin.fetch(`/workspaces/${twin.workspaceId}/shared-reports/${id}`, { method: "PUT", body: JSON.stringify({ name, isPublic: true }) });
        assert.deepEqual([reply.status, reply.headers.get("X-Clockify-Emulator-Evidence")], [200, amountShown === "HIDE_AMOUNT" ? "inferred" : null]);
    }
    for (const amounts of [["HIDE_AMOUNT"], ["COST"]]) assert.deepEqual(await create({ amountShown: amounts[0], amounts }), [501, null, "body.filter.amounts"]);
});

test("a new project whose billable value comes from a model decision carries the mark of one", async () => {
    const create = async (role, decisions, body) => {
        const twin = createClockifyEmulator({ role, decisions }), reply = await twin.fetch("/workspaces/" + twin.workspaceId + "/projects", { method: "POST", body: JSON.stringify({ name: "zz new", ...body }) });
        return [reply.status, reply.headers.get("X-Clockify-Emulator"), reply.headers.get("X-Clockify-Emulator-Decision")];
    };
    const both = "team_manager+project_manager";
test("only the update of a project takes includeApproved in a rate, because no recording creates one with it", async () => {
    const twin = createClockifyEmulator({ decisions: "model" }), path = "/workspaces/" + twin.workspaceId + "/projects", [{ id, name }] = twin.state.projects;
    const send = async (method, to, body) => {
        const reply = await twin.fetch(to, { method, body: JSON.stringify(body) });
        return [reply.status, (await reply.json()).parameter];
    };
    for (const key of ["hourlyRate", "costRate"]) {
        const rate = { [key]: { amount: 500, includeApproved: true } };
        assert.deepEqual(await send("POST", path, { name: "New " + key, isPublic: true, billable: true, ...rate }), [501, "body." + key]);
        assert.deepEqual(await send("PUT", path + "/" + id, { name, ...rate }), [200, undefined]);
    }
});

    assert.deepEqual(await create(both, "recorded"), [501, "unknown", null]);
    for (const body of [{}, { isPublic: false }]) assert.deepEqual(await create(both, "model", body), [201, "synthetic", "model"]);
    // A recording has the default of the other roles.
    assert.deepEqual(await create("member", "model"), [201, "observed", null]);
});
