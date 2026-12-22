import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator } from "../index.mjs";
import { measuredRefusal } from "../emulator-measured-refusals.generated.mjs";
import { EMPTY_BODY_REFUSALS, MISSING_ID_REFUSALS } from "../emulator-write-refusals.mjs";

// The role keys' measured answers (spec/evidence/recordings/write-errors-*.json, reads-*.json, effects-*.json and
// spec/evidence/samples/write-refusals-repeat-*.json), as the twin gives them.
const send = (actor, workspaceId, method, path, body) => actor.fetch("/workspaces/" + workspaceId + path, {
    method, ...(body !== undefined && { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }) });
const answer = async response => ({ status: response.status, ...(await response.json()) });

test("a role refusal reads Access Denied with body code 501, as Clockify answers it", async () => {
    const e = createClockifyEmulator({ plan: "ENTERPRISE", decisions: "model", rateLimit: false });
    try {
        for (const role of ["team_manager", "member"]) {
            const reply = await send(e.asRole(role), e.workspaceId, "POST", "/holidays",
                { name: "Measured holiday", datePeriod: { startDate: "2026-12-24", endDate: "2026-12-24" } });
            assert.deepEqual(await answer(reply), { status: 403, code: 501, message: "Access Denied" }, role);
        }
    } finally {
        await e.close();
    }
});

test("an empty body is refused for every role that got the owner's answer", async () => {
    const e = createClockifyEmulator({ plan: "ENTERPRISE", decisions: "model", rateLimit: false });
    try {
        const { status, code, message, roles } = EMPTY_BODY_REFUSALS["approvals.submit"];
        assert.deepEqual(roles, ["owner", "admin", "team_manager", "project_manager", "member"]);
        for (const role of roles.slice(1)) {
            assert.deepEqual(await answer(await send(e.asRole(role), e.workspaceId, "POST", "/approval-requests", {})),
                { status, code, message }, role);
        }
    } finally {
        await e.close();
    }
});

test("a role whose empty-body sends were refused for the role gets no body refusal", async () => {
    const { roles } = EMPTY_BODY_REFUSALS["userGroups.addMembers"];
    assert.deepEqual(roles, ["owner", "admin"]);
    const e = createClockifyEmulator({ plan: "ENTERPRISE", decisions: "model", rateLimit: false });
    try {
        const group = await (await send(e, e.workspaceId, "POST", "/user-groups", { name: "Measured group" })).json();
        const reply = await answer(await send(e.asRole("member"), e.workspaceId, "POST", "/user-groups/" + group.id + "/users", {}));
        assert.notDeepEqual(reply, { status: 400, code: EMPTY_BODY_REFUSALS["userGroups.addMembers"].code,
            message: EMPTY_BODY_REFUSALS["userGroups.addMembers"].message });
    } finally {
        await e.close();
    }
});

test("a well-formed path ID that names no record gets the missing-id probe's answer for each role", async () => {
    const e = createClockifyEmulator({ plan: "ENTERPRISE", decisions: "model", rateLimit: false });
    const missing = "0123456789abcdef01234567";
    try {
        const answers = MISSING_ID_REFUSALS["userGroups.delete"].groupId;
        assert.deepEqual(answers.owner, { status: 400, code: 501, message: "User group doesn't belong to Workspace" });
        for (const role of Object.keys(answers)) {
            const actor = role === "owner" ? e : e.asRole(role);
            assert.deepEqual(await answer(await send(actor, e.workspaceId, "DELETE", "/user-groups/" + missing)),
                { status: answers[role].status, code: answers[role].code, message: answers[role].message }, role);
        }
        // The ID is written into the message where Clockify quoted it.
        assert.deepEqual(await answer(await send(e, e.workspaceId, "DELETE", "/holidays/" + missing)),
            { status: 404, code: 501, message: `HOLIDAY with ID '${missing}' not found` });
        // A group the twin holds is not refused this way.
        const [group] = e.state.groups;
        const held = await send(e, e.workspaceId, "DELETE", "/user-groups/" + group.id);
        assert.notEqual((await held.json())?.message, "User group doesn't belong to Workspace");
    } finally {
        await e.close();
    }
});

test("a malformed ID gets the recorded text for its form, in each request that was recorded with one", async () => {
    const z = "z".repeat(24), quotes = /invalid hexadecimal character|Invalid ObjectId/, no = "No recording of this request has an ID that is not 24 hexadecimal digits.";
    // The two texts of a person's ID (live-small-refusals.json rows 29 and 37). "Invalid ObjectId" quotes the whole ID (live-timers.json row 22).
    const others = { ["y".repeat(24)]: "invalid hexadecimal character: [y]", "not-an-id": "state should be: hexString has 24 characters" };
    for (const role of ["owner", "admin", "team_manager", "project_manager", "member"]) {
        const file = "write-errors" + (role === "owner" ? "" : "-" + role.replace("_", "-")) + ".json";
        const { rows } = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/" + file, import.meta.url), "utf8"));
        const e = createClockifyEmulator({ plan: "ENTERPRISE", rateLimit: false }), actor = role === "owner" ? e : e.asRole(role);
        const ids = { workspaces: e.workspaceId, projects: e.state.projects[0].id, user: actor.userId };
        const local = (value, id) => value && JSON.parse(JSON.stringify(value).replaceAll(z, id)
            .replace(/(?:\/(workspaces|projects|user)\/)?\b0{12}[0-9a-f]{12}\b/g, (_, table) => table ? "/" + table + "/" + ids[table] : e.userId));
        const ask = async ({ method, request }, id) => {
            const { path, body } = local(request, id), reply = await actor.fetch(path, { method, ...(body && { body: JSON.stringify(body) }) });
            return { status: reply.status, body: await reply.json() };
        };
        // The twin has no answer to a member's rate on a project that it does not hold.
        const cases = rows.filter(({ entity, response, path }) => entity?.malformedId && quotes.test(response?.message) && !path.endsWith("-rate"));
        assert.equal(cases.length, { owner: 5, admin: 5, team_manager: 9, project_manager: 8, member: 8 }[role]);
        for (const recorded of cases) {
            assert.deepEqual(await ask(recorded, z), { status: recorded.status, body: recorded.response }, role + " " + recorded.case);
            for (const [id, text] of Object.entries(others)) {
                const { status, body: { code, message } } = await ask(recorded, id);
                assert.deepEqual([status, code, message], [400, 501, recorded.response.message.startsWith("Invalid") ? `Invalid ObjectId: '${id}'` : text], role + " " + recorded.case);
            }
        }
        if (role !== "owner") continue;
        const project = "/projects/" + ids.projects, entry = { start: "2026-12-01T09:00:00Z", end: "2026-12-01T10:00:00Z" };
        const held = e.state.entries.find(({ userId, timeInterval }) => userId === e.userId && timeInterval.end).id;
        for (const [method, path, body, parameter] of [
            ["PATCH", project + "/memberships", { memberships: [{ userId: z }] }, "body.memberships"],
            ["POST", project + "/tasks", { name: "zz-task", userGroupIds: [z] }, "body.userGroupIds"],
            ["PUT", "/user/" + z + "/time-entries", [{ id: held, ...entry }], "path.userId"],
            ["DELETE", "/user/" + z + "/time-entries?time-entry-ids=" + held, undefined, "path.userId"],
            ["POST", "/user/" + z + "/time-entries/" + held + "/duplicate", undefined, "path.userId"],
        ]) {
            const reply = await send(e, e.workspaceId, method, path, body), answered = await reply.json();
            assert.deepEqual([reply.status, answered.parameter, answered.reason], [501, parameter, no], method + " " + path);
        }
    }
});

test("a task rate is refused for its amount, then for the role, then for the task, and last for the setting, as recorded", async () => {
    const files = { owner: "write-errors", admin: "write-errors-admin", team_manager: "write-errors-team-manager", project_manager: "write-errors-project-manager", member: "write-errors-member" };
    const e = createClockifyEmulator({ plan: "ENTERPRISE", rateLimit: false }), missing = "f".repeat(24);
    const made = async (path, body) => (await (await send(e, e.workspaceId, "POST", path, body)).json()).id;
    const project = await made("/projects", { name: "Task rates", isPublic: true }), task = await made(`/projects/${project}/tasks`, { name: "Rated" });
    const other = await made("/projects", { name: "Other", isPublic: true }), foreign = await made(`/projects/${other}/tasks`, { name: "Elsewhere" });
    e.configure({ settings: { taskRateEnabled: false } });
    for (const [role, file] of Object.entries(files)) {
        const { rows, context } = JSON.parse(readFileSync(new URL(`../../spec/evidence/recordings/${file}.json`, import.meta.url), "utf8"));
        assert.equal(context.workspaceSettings.taskRateEnabled, false, file);
        for (const [index, row] of rows.entries()) {
            const [, kind, state] = /^task\.(cost|hourly)\.(empty|missing|malformed)$/.exec(row.case ?? "") ?? [];
            if (!kind) continue;
            for (const id of state === "empty" ? [task] : state === "missing" ? [missing, foreign] : [row.request.path.split("/").at(-2)]) {
                const reply = await send(e.asRole(role), e.workspaceId, row.method, `/projects/${project}/tasks/${id}/${kind}-rate`, row.request.body);
                assert.deepEqual(await answer(reply), { status: row.status, ...row.response }, `${file} row ${index}`);
            }
        }
        // A body with a date and no amount has the same refusal (clears-*.json rows 102 and 105, clears-roles-*.json rows 13 and 14). A valid write
        // of an existing task is refused last, because the workspace has no task rates (reads-writes*.json rows 10 and 11).
        for (const [kind, message] of [["cost", "Amount is required"], ["hourly", "must not be null"]]) {
            const write = body => send(e.asRole(role), e.workspaceId, "PUT", `/projects/${project}/tasks/${task}/${kind}-rate`, body);
            assert.deepEqual(await answer(await write({ since: "2020-01-01T00:00:00Z" })), { status: 400, code: 501, message }, role);
            assert.deepEqual(await answer(await write({ amount: 500 })), { status: 403, code: 501, message: "Access Denied" }, role);
        }
    }
});

test("a team manager and a member change the members of no project, and a PATCH without members is refused before the role, as recorded", async () => {
    const files = { admin: "write-errors-admin", team_manager: "write-errors-team-manager", project_manager: "write-errors-project-manager", member: "write-errors-member" };
    const e = createClockifyEmulator({ plan: "ENTERPRISE", rateLimit: false }), missing = "f".repeat(24), project = { ...e.fixtures.projects.public };
    // A project with a client, a rate and several members: the recorded projects have each of them (live-project-writes.json rows 67, 68, 88 and 89).
    Object.assign(e.state.projects.find(({ id }) => id === project.id), { clientId: e.state.clients[0].id, hourlyRate: { amount: 700, currency: "USD" },
        memberships: [e.userId, e.fixtures.otherUserId].map(userId => ({ userId, targetId: project.id, membershipType: "PROJECT", membershipStatus: "ACTIVE", hourlyRate: null, costRate: null })) });
    const before = structuredClone(e.state.projects);
    for (const [role, file] of Object.entries(files)) {
        const { rows } = JSON.parse(readFileSync(new URL(`../../spec/evidence/recordings/${file}.json`, import.meta.url), "utf8"));
        for (const [index, row] of rows.entries()) {
            const [, set, state] = /^project\.members(hips)?\.(empty|user-missing|user-malformed|missing|malformed)$/.exec(row.case ?? "") ?? [];
            // A project manager's own projects are not known here, and an administrator's empty POST is a success.
            if (!state || (role === "project_manager" && !(set && state === "empty")) || row.status < 400) continue;
            const id = state === "missing" ? missing : state === "malformed" ? "z".repeat(24) : project.id;
            const body = JSON.parse(JSON.stringify(row.request.body).replaceAll(/0{23}2/g, missing).replaceAll(/0{23}9/g, e.userId));
            const reply = await send(e.asRole(role), e.workspaceId, row.method, `/projects/${id}/memberships`, body);
            assert.deepEqual(await answer(reply), { status: row.status, ...row.response }, `${file} row ${index}`);
        }
    }
    for (const role of ["team_manager", "member"]) for (const [method, body] of [["POST", { userIds: [e.userId], remove: false }], ["POST", {}], ["PATCH", { memberships: [{ userId: e.userId }] }]]) {
        const reply = await send(e.asRole(role), e.workspaceId, method, `/projects/${project.id}/memberships`, body);
        assert.deepEqual(await answer(reply), { status: 403, code: 501, message: "Access Denied" }, role + " " + method);
    }
    assert.deepEqual(e.state.projects, before);
});

test("a project PUT of archived alone archives it, so the cleanup delete that follows succeeds", async () => {
    const e = createClockifyEmulator({ plan: "ENTERPRISE", decisions: "model", rateLimit: false });
    try {
        const made = await (await send(e, e.workspaceId, "POST", "/projects", { name: "Measured cleanup" })).json();
        const archived = await send(e, e.workspaceId, "PUT", "/projects/" + made.id, { archived: true });
        assert.equal(archived.status, 200);
        assert.deepEqual((({ name, archived }) => ({ name, archived }))(await archived.json()), { name: "Measured cleanup", archived: true });
        assert.equal((await send(e, e.workspaceId, "DELETE", "/projects/" + made.id)).status, 200);
    } finally {
        await e.close();
    }
});

test("a workspace custom-field list with several fields, or a field created without type facts, lists them by name and type", async () => {
    const e = createClockifyEmulator({ plan: "ENTERPRISE", decisions: "model", rateLimit: false });
    try {
        for (const name of ["re-lag-a", "re-lag-b"]) {
            assert.equal((await send(e, e.workspaceId, "POST", "/custom-fields", { name, type: "TXT" })).status, 201);
        }
        const all = await send(e, e.workspaceId, "GET", "/custom-fields");
        assert.deepEqual((await all.json()).map(field => field.name), ["re-lag-a", "re-lag-b"]);
        const named = await send(e, e.workspaceId, "GET", "/custom-fields?name=re-lag-b");
        assert.deepEqual((await named.json()).map(field => field.name), ["re-lag-b"]);
        // A create without type and status makes an inactive time-entry field (directory-custom-fields.json#/rows/0).
        const typed = await send(e, e.workspaceId, "GET", "/custom-fields?entity-type=TIMEENTRY&status=INACTIVE");
        assert.deepEqual((await typed.json()).map(field => field.name), ["re-lag-a", "re-lag-b"]);
    } finally {
        await e.close();
    }
});

const recorded = name => JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/" + name + ".json", import.meta.url), "utf8"));
const id = n => String(n).padStart(24, "0");

// input-limits-<role>.json and input-limits-<role>-more.json: 62 requests, most with one value past a limit, sent with the key of each role.
test("each role gets the recorded answer to a value past a limit, before its role is checked", async () => {
    const day = "2024-03-14T08:", roles = ["admin", "team-manager", "project-manager", "member"], differences = [];
    for (const more of ["", "-more"]) {
        const files = roles.map(role => recorded("input-limits-" + role + more));
        for (const { rows, context } of files) {
            const { role } = context, named = at => recorded("input-limits-" + role.replace("_", "-")).rows[at].request.body.name;
            const e = createClockifyEmulator({ role, userId: id(5), workspaceId: id(1), plan: context.plan, settings: context.settings.before.workspaceSettings, rateLimit: false, seed: {
                tags: [{ id: id(2), name: named(2), archived: false }], clients: [{ id: id(3), name: named(5), archived: false }],
                projects: [{ id: id(4), name: named(9), clientId: id(3), public: true, archived: false, billable: false, memberships: [] }],
                tasks: [{ id: id(6), projectId: id(4), name: named(18), status: "ACTIVE" }],
                entries: [{ id: id(7), userId: id(5), projectId: id(4), taskId: null, tagIds: [], billable: false, type: "REGULAR", description: "", isLocked: false,
                    timeInterval: { start: day + "00:00Z", end: day + "10:00Z", duration: "PT10M" }, customFieldValues: [] }],
                customFields: [{ id: id(9), name: "zz-field", type: "TXT", entityType: "TIMEENTRY", status: "INACTIVE", required: false }],
                expenseCategories: [{ id: id(10), name: "zz-category", archived: false, hasUnitPrice: false, priceInCents: 0, unit: null }],
                invoices: [{ id: id(11), number: "zz-invoice", clientId: id(3), currency: "USD", status: "UNSENT", amount: 0, items: [] }],
                holidays: [{ id: id(13), name: "zz-holiday", datePeriod: { startDate: "2031-03-03", endDate: "2031-03-03" } }],
                policies: [{ id: id(14), name: "zz-policy" }],
            } });
            try {
                for (const [at, { case: name, method, request: { path, query, body }, response }] of rows.entries()) {
                    // A request that only some roles may send is refused to the others for their role, and measures no limit.
                    if (files.some(file => file.rows[at].status !== 400)) continue;
                    const form = path.includes("/expenses") && !path.includes("/categories") && new globalThis.FormData();
                    if (form) for (const [key, value] of Object.entries(body)) form.append(key, value);
                    const reply = await e.fetch(path + (query ? "?" + new URLSearchParams(query) : ""), { method,
                        ...(body !== undefined && (form ? { body: form } : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } })) });
                    const text = await reply.text(), got = text ? JSON.parse(text) : null;
                    // Of two wrong values Clockify names either one: each role's answer to the same request is as good.
                    if (reply.status !== 400 || got.code !== response.code || !files.some(file => file.rows[at].response.message === got.message)) {
                        differences.push([role, name, response.message, reply.status, got?.message].join(" | "));
                    }
                }
            } finally {
                await e.close();
            }
        }
    }
    assert.deepEqual(differences, []);
});

// The owner's rows of input-limits.json: 36 and 45 (projects), 59 and 61 (tasks). Clockify trims the name that it stores, so the role of the writer
// does not matter. The refusal of a project's taken name is recorded for the owner and an admin only.
test("a name is stored without the space around it for every role, and is then taken", async () => {
    const { rows } = recorded("input-limits"), row = name => rows.find(item => item.case === name);
    const [project, takenProject, task, takenTask] = ["project.name-padded", "project.dup-padded", "task.name-padded", "task.dup-exact"].map(row);
    for (const role of ["owner", "admin", "team_manager", "project_manager", "member"]) {
        const e = createClockifyEmulator({ role, userId: id(5), workspaceId: id(1), rateLimit: false, seed: { projects: [{ id: id(4), name: "zz-other",
            clientId: "", public: true, archived: false, billable: false, memberships: [{ userId: id(5), membershipType: "PROJECT", membershipStatus: "ACTIVE" }] }] } });
        const create = async (path, name) => {
            const reply = await e.fetch("/workspaces/" + id(1) + "/" + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
            return [reply.status, await reply.json()];
        };
        try {
            for (const [path, padded, taken, answered] of [["projects", project, takenProject, ["owner", "admin"].includes(role)],
                ["projects/" + id(4) + "/tasks", task, takenTask, true]]) {
                const { name } = padded.request.body;
                const [status, stored] = await create(path, name);
                assert.deepEqual([status, stored.name], [padded.status, name.trim()], role + " " + path);
                const [again, reply] = await create(path, name);
                const message = taken.response.message.replaceAll(taken.request.body.name.trim(), name.trim());
                if (answered) assert.deepEqual([again, reply.message], [taken.status, message], role + " " + path);
                else assert.equal(again, 501, role + " " + path);
            }
        } finally {
            await e.close();
        }
    }
});

test("every refusal in the tables of the twin has a recording row to cite", () => {
    const answers = [...Object.entries(EMPTY_BODY_REFUSALS),
        ...Object.entries(MISSING_ID_REFUSALS).flatMap(([action, parameters]) =>
            Object.values(parameters).flatMap(roles => Object.values(roles).map(answer => [action, answer])))];
    assert.ok(answers.length > 100);
    for (const [action, { status, code }] of answers) assert.ok(measuredRefusal(action, status, code), [action, status, code].join(" "));
});
