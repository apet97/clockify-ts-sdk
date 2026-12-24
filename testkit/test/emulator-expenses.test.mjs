import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator, predictClockifyRequest } from "../emulator.mjs";
import { comparable, differences, recordedSession, sameAnswers, sameReply } from "./recorded-session.mjs";

const full = existsSync(new URL("../../spec/evidence/cassettes/elevation/" +
    "capabilities-sweep-full-baseline-20261214001756817.json", import.meta.url));
const route = local => "/workspaces/" + local.workspaceId + "/expenses";
const input = (local, userId = local.userId) => ({
    amount: 1, billable: false, userId, categoryId: local.state.expenseCategories[0].id,
    date: "2026-12-16T11:50:00Z", notes: "Airport bus",
});
const asMember = local => local.asUser(local.fixtures.otherUserId, {
    settings: local.settings, recordedSettings: local.recordedSettings,
});
function form(fields) {
    const data = new globalThis.FormData();
    for (const [name, value] of Object.entries(fields)) data.append(name, value);
    return data;
}
const send = (actor, path, fields) => actor.fetch(path, { method: "POST", body: form(fields) });
const edit = (actor, path, fields) => actor.fetch(path, { method: "PUT", body: form({ ...fields, changeFields: "NOTES" }) });
async function create(local, fields) {
    const response = await send(local, route(local), fields);
    assert.equal(response.status, 201);
    assert.equal(response.headers.get("X-Clockify-Emulator"), "observed");
    return response.json();
}

test("a multipart expense belongs to the selected user until its deletion", async () => {
    const local = createClockifyEmulator({ rateLimit: false });
    const member = asMember(local);
    const base = route(local);
    const category = await (await local.fetch(base + "/categories", {
        method: "POST", body: JSON.stringify({ name: "Transit" }),
    })).json();
    const fields = { ...input(local, member.userId), categoryId: category.id };
    const denied = await send(member, base, fields);
    assert.equal(denied.status, 403);
    assert.equal((await denied.json()).code, 403);
    assert.equal(local.state.expenses.length, 0);
    const item = await create(local, fields);
    assert.deepEqual(item, {
        id: item.id, workspaceId: local.workspaceId, categoryId: category.id, userId: member.userId,
        quantity: 1, total: 100, notes: fields.notes, billable: false, date: fields.date,
        fileId: null, taskId: null, projectId: null, locked: false,
    });
    const path = base + "/" + item.id;
    const target = local.state.users.find(user => user.id === member.userId);
    target.status = "INACTIVE";
    assert.equal((await local.fetch(path, { method: "DELETE" })).status, 501);
    target.status = "ACTIVE";
    const archive = () => local.fetch(base + "/categories/" + category.id + "/status", {
        method: "PATCH", body: JSON.stringify({ archived: true }),
    });
    // A category that an expense uses can be archived, but takes no new expense.
    assert.equal((await archive()).status, 200);
    assert.equal((await send(local, base, fields)).status, 400);
    assert.equal((await local.fetch(base + "/categories/" + category.id + "/status", { method: "PATCH", body: "{}" })).status, 200);
    const corrected = { ...fields, notes: "Airport bus – return" };
    assert.equal((await edit(member, path, corrected)).status, 403);
    assert.deepEqual(await (await member.fetch(path)).json(), item);
    const saved = await edit(local, path, corrected);
    assert.equal(saved.status, 200);
    assert.deepEqual(await saved.json(), { ...item, notes: corrected.notes });
    assert.deepEqual(await (await member.fetch(path)).json(), { ...item, notes: corrected.notes });
    const deleted = await member.fetch(path, { method: "DELETE" });
    assert.equal(deleted.status, 200);
    assert.equal(await deleted.text(), "");
    assert.equal(local.state.expenses.length, 0);
    assert.equal((await local.fetch(path)).status, 400);
    assert.equal((await archive()).status, 200);
    assert.equal(JSON.stringify(local.requests).includes(fields.notes), false);
});

test("another user's readable expense cannot be transferred, changed or deleted by a member", async t => {
    const local = createClockifyEmulator({ rateLimit: false });
    const member = asMember(local);
    t.after(() => local.close());
    const url = await local.listen();
    const fields = input(local);
    const response = await fetch(url + route(local), { method: "POST", body: form(fields) });
    assert.equal(response.status, 201);
    const item = await response.json();
    const path = route(local) + "/" + item.id;
    assert.deepEqual(await (await member.fetch(path)).json(), item);
    const edited = { ...fields, notes: "Taxi" };
    for (const refused of [
        await send(member, route(local), fields),
        await edit(member, path, edited),
        await member.fetch(path, { method: "DELETE" }),
    ]) {
        assert.equal(refused.status, 403);
        assert.equal((await refused.json()).code, 501);
    }
    assert.equal((await edit(member, path, { ...edited, userId: member.userId })).status, 403);
    assert.deepEqual(await (await fetch(url + path)).json(), item);
    assert.equal((await local.fetch(path, { method: "DELETE" })).status, 200);
});

test("an expense write outside the recordings stays unknown without consuming quota", async () => {
    const local = createClockifyEmulator({ rateLimit: { limit: 1, windowMs: 5000 } });
    const fields = input(local), base = route(local);
    const post = body => local.fetch(base, { method: "POST", body });
    const duplicate = form(fields), empty = form(fields), text = form(fields), folder = form(fields);
    duplicate.append("userId", fields.userId);
    empty.append("file", new globalThis.Blob([]), "example.png");
    text.append("file", "example.png");
    folder.append("file", new globalThis.Blob(["PK"], { type: "application/zip" }), "example.zip");
    const { notes: _notes, ...redacted } = fields;
    assert.equal(predictClockifyRequest({ method: "POST", path: base, body: redacted }, {
        workspaceId: local.workspaceId, role: local.role, userId: local.userId,
        settings: local.settings, recordedSettings: local.recordedSettings, seed: local.state,
    }).http, null);
    const inactive = local.state.users.find(user => user.id === local.fixtures.otherUserId);
    inactive.status = "INACTIVE";
    for (const body of [duplicate, empty, text, folder, JSON.stringify(fields), form({ ...fields, date: "2026-02-30T00:00:00Z" }),
        form({ ...fields, userId: inactive.id }), form({ ...fields, notes: "x".repeat(1048576) })]) {
        const response = await post(body);
        assert.equal(response.status, 501);
        assert.equal(response.headers.get("X-Clockify-Emulator"), "unknown");
    }
    const invalid = await local.fetch(base, {
        method: "POST", headers: { "Content-Type": "multipart/form-data; boundary=test" }, body: "missing",
    });
    assert.equal(invalid.status, 501);
    const item = await create(local, fields), path = base + "/" + item.id;
    assert.equal((await edit(local, path, { ...fields, notes: "Deferred" })).status, 429);
    assert.equal((await local.fetch(path, { method: "DELETE" })).status, 429);
    assert.equal((await post(form(fields))).status, 429);
    assert.deepEqual(local.state.expenses, [item]);
    await local.advance(5000);
    assert.equal((await local.fetch(path, { method: "DELETE" })).status, 200);
});

test("an expense that is locked without a lock date, submitted or invoiced is read but not written, and an administrator deletes one before the lock date", async () => {
    const local = createClockifyEmulator({ rateLimit: false });
    const fields = input(local), item = await create(local, fields), path = route(local) + "/" + item.id;
    for (const patch of [{ locked: true }, { approvalStatus: "APPROVED" }, { invoiced: true }]) {
        local.state.expenses[0] = { ...item, ...patch };
        assert.equal((await local.fetch(path)).status, 200);
        assert.equal((await edit(local, path, { ...fields, notes: "Other" })).status, 501);
        assert.equal((await local.fetch(path, { method: "DELETE" })).status, 501);
        assert.deepEqual(local.state.expenses, [{ ...item, ...patch }]);
    }
    local.state.expenses[0] = item;
    assert.equal((await local.fetch(path + "?hydrated=true")).status, 501);
    const context = { workspaceId: local.workspaceId, userId: local.userId, role: local.role,
        settings: local.settings, recordedSettings: local.recordedSettings, seed: local.state };
    assert.equal(predictClockifyRequest({ method: "PUT", path, body: { ...fields, notes: "Other", changeFields: "NOTES" } }, context).http, 200);
    assert.equal(predictClockifyRequest({ method: "DELETE", path }, {
        ...context, settings: { ...local.settings, lockTimeEntries: "2026-12-17T00:00:00Z" },
    }).http, null);
    // The other roles and writes are in recorded-entries.test.mjs, with the rows of live-settings-lock.json.
    local.settings.lockTimeEntries = "2026-12-17T00:00:00Z";
    assert.equal((await (await local.fetch(path)).json()).locked, true);
    assert.equal((await local.fetch(path, { method: "DELETE" })).status, 200);
    assert.deepEqual(local.state.expenses, []);
});

test("a team manager's assignment applies only to the saved user and must agree with the roster", async () => {
    const managed = { id: "5".repeat(24), status: "ACTIVE", name: "Traveler", roles: [] };
    const manager = { id: "6".repeat(24), status: "ACTIVE", name: "Manager",
        roles: [{ role: "TEAM_MANAGER", entities: [{ type: "USER", id: managed.id }] }] };
    const local = createClockifyEmulator({ seed: { users: [managed, manager] }, rateLimit: false });
    const assigned = await create(local, input(local, managed.id));
    const unassigned = await create(local, input(local));
    const remove = (item, userId, managedUser) => local.asUser(manager.id, {
        settings: { ...local.settings, canManagerEditUsersTime: true }, recordedSettings: local.recordedSettings,
        scope: { userId, managedUser },
    }).fetch(route(local) + "/" + item.id, { method: "DELETE" });
    assert.equal((await remove(unassigned, managed.id, true)).status, 501);
    assert.equal((await remove(unassigned, local.userId, true)).status, 501);
    assert.equal((await remove(assigned, managed.id, false)).status, 501);
    assert.equal((await remove(unassigned, local.userId, false)).status, full ? 403 : 501);
    assert.deepEqual(local.state.expenses, [assigned, unassigned]);
    assert.equal((await remove(assigned, managed.id, true)).status, full ? 200 : 501);
    assert.deepEqual(local.state.expenses, full ? [unassigned] : [assigned, unassigned]);
});

// The recorded lists leave out the older expenses of the workspace and count them, and they have no totals. Expenses of one day have no fixed order (row 30).
const withoutOrder = (reply, { case: name }) => comparable(name.includes("list") ? reply.expenses.expenses.toSorted((a, b) => a.id.localeCompare(b.id)) : reply);
for (const [name, setting] of [["live-manager-expenses", "off"], ["live-settings-manager-expenses", "on"]]) {
    test("a team manager only reads the expense of a person whom they do not manage, with canManagerEditUsersTime " + setting, () => sameAnswers(name, withoutOrder));
}

test("a scope that says that the team manager does not manage the person gives the refusals of the roster", async () => {
    const person = "5".repeat(24), boss = "6".repeat(24), projectId = "8".repeat(24);
    for (const canManagerEditUsersTime of [true, false]) for (const entities of [[], undefined]) {
        const local = createClockifyEmulator({ rateLimit: false, seed: { projects: [{ id: projectId, name: "Bridge", public: true, clientId: "", archived: false }], users: [
            { id: person, status: "ACTIVE", name: "Traveler", roles: [] }, { id: boss, status: "ACTIVE", name: "Manager", roles: [{ role: "TEAM_MANAGER", ...(entities && { entities }) }] }] } });
        const fields = { ...input(local, person), projectId }, item = await (await send(local, route(local), fields)).json(), path = route(local) + "/" + item.id;
        const actor = local.asUser(boss, { settings: { ...local.settings, canManagerEditUsersTime }, scope: { userId: person, managedUser: false } });
        const list = await actor.fetch(route(local) + "?page-size=200&user-id=" + person), said = "setting " + canManagerEditUsersTime + ", entities " + JSON.stringify(entities);
        assert.deepEqual([list.status, (await list.json()).code], [403, 403], said);
        for (const reply of [await send(actor, route(local), fields), await edit(actor, path, { ...fields, notes: "Later" }), await actor.fetch(path, { method: "DELETE" })]) {
            assert.deepEqual([reply.status, (await reply.json()).code], [403, 501], said);
        }
        assert.equal((await actor.fetch(path)).status, 200, said);
    }
});

test("a team manager whose seed role does not say whom it covers gets no answer about another user's expense", async () => {
    // A manager of the user deletes the expense (capabilities-sweep-manager-edit-82-20261216043026323.json row 2201); another one gets 403 (live-settings-manager-expenses.json row 38).
    const manager = entities => ({ id: "6".repeat(24), status: "ACTIVE", name: "Manager", roles: [{ role: "TEAM_MANAGER", ...(entities && { entities }) }] });
    for (const [entities, status] of [[undefined, 501], [[], 403]]) {
        const local = createClockifyEmulator({ seed: { users: [manager(entities)] }, rateLimit: false });
        const item = await create(local, input(local)), path = route(local) + "/" + item.id;
        local.state.expenses[0].fileId = "a".repeat(24);
        const actor = local.asUser(manager().id, { settings: { ...local.settings, canManagerEditUsersTime: true } });
        assert.equal((await actor.fetch(path + "/files/" + "a".repeat(24))).status, status);
        assert.equal((await actor.fetch(path, { method: "DELETE" })).status, status);
    }
});

test("a disabled workspace preserves existing expenses and never fabricates list contents", async () => {
    const local = createClockifyEmulator({ rateLimit: false });
    const fields = input(local);
    const item = await create(local, fields);
    const base = route(local);
    const path = base + "/" + item.id;
    local.settings.expensesEnabled = false;
    for (const response of [await send(local, base, fields), await local.fetch(path),
        await edit(local, path, { ...fields, notes: "Later" }), await local.fetch(path, { method: "DELETE" }),
        await local.fetch(base + "?page-size=5")]) {
        assert.equal(response.status, full ? 403 : 501);
    }
    // With the module off every role is refused the list (capabilities-sweep-expenses-off-20261213220216570.json rows 1089, 1111, 1133 and 1155), and each
    // request about one expense (capabilities-sweep-targets-expenses-20261213221233896.json rows 67 to 111).
    assert.equal((await local.fetch(base + "?page-size=5&project-id=other")).status, 403);
    assert.equal((await local.fetch(base + "?page-size=200&user-id=" + local.userId)).status, 403);
    assert.deepEqual(local.state.expenses, [item]);
});

test("a receipt denial binds the file to the expense without simulating a successful download", async () => {
    const local = createClockifyEmulator({ rateLimit: false });
    const member = asMember(local);
    const item = await create(local, input(local));
    const path = route(local) + "/" + item.id;
    const fileId = "a".repeat(24) + ".9876543210.png";
    const receipt = path + "/files/" + fileId;
    // An unknown file is refused like a receipt of another user.
    assert.equal((await member.fetch(receipt)).status, 403);
    local.state.expenses[0].fileId = fileId;
    assert.equal((await member.fetch(receipt)).status, 403);
    // The seed holds no bytes for the file.
    assert.equal((await local.fetch(receipt)).status, 501);
});

test("a receipt uploaded with an expense gets its own file ID and downloads as the uploaded bytes", async () => {
    const local = createClockifyEmulator({ rateLimit: false }), content = "%PDF-1.4\n1 0 obj\n<< >>\nendobj\n";
    const body = form(input(local));
    body.append("file", new globalThis.Blob([content], { type: "application/pdf" }), "receipt.pdf");
    const response = await local.fetch(route(local), { method: "POST", body });
    assert.equal(response.status, 201);
    const item = await response.json();
    assert.equal(typeof item.fileId, "string");
    assert.notEqual(item.fileId, item.id);
    const path = route(local) + "/" + item.id;
    assert.equal((await local.fetch(path)).status, 200);
    const download = await local.fetch(path + "/files/" + item.fileId);
    assert.equal(download.status, 200);
    assert.equal(download.headers.get("Content-Type"), "application/octet-stream");
    assert.equal(await download.text(), content);
    assert.equal((await local.fetch(path + "/files/" + "b".repeat(24))).status, 403);
});

test("a receipt is replaced, added and removed by a change of FILE, and only its person and the administrators download it", () =>
    sameAnswers("live-expense-receipts", (body, { request }) => /\/expenses(\/[0-9a-f]{24})?$/.test(request.path) ? body : undefined));

test("a downloaded receipt has the recorded type, first bytes and size, except for the PDF that Clockify makes longer", async () => {
    const { rows, send, twin } = recordedSession("live-expense-receipts"), longer = [];
    try {
        for (const [index, row] of rows.entries()) {
            const { file } = await send(row);
            if (!row.download) continue;
            // Clockify writes each file again, so none is the one that was sent.
            const { sent, sameAsSent, ...recorded } = row.download;
            assert.equal(sameAsSent, false);
            if (recorded.bytes > sent) longer.push([index, file.bytes, recorded.bytes]);
            assert.deepEqual(recorded.bytes > sent ? { ...file, bytes: recorded.bytes } : file, recorded, index + " " + row.case);
        }
        assert.deepEqual(longer, [20, 27, 41, 57].map((index) => [index, 327, 473]));
    } finally {
        await twin.close();
    }
});

test("an empty receipt is known only as a PNG, a JPEG and a PDF, and no file is stored for it", async () => {
    assert.deepEqual(await differences("live-invoiced-cases", (row) => row.case.startsWith("empty-"), sameReply), []);
    const local = createClockifyEmulator({ role: "owner", decisions: "model" }), before = local.state.expenses.length;
    const empty = type => send(local, route(local), { ...input(local), file: new globalThis.File([], "zz-empty", { type }) });
    assert.equal((await (await empty("image/png")).json()).fileId, null);
    assert.equal((await (await empty("text/plain")).json()).parameter, "body.file");
    assert.equal(local.state.expenses.length, before + 1);
});

test("a new expense keeps an empty projectId, taskId or note as it was sent", async () => {
    assert.deepEqual(await differences("live-empty-texts", (row) => row.case.startsWith("expense."), sameReply), []);
    // The report shows such an expense as one without a project and a task. No recording has it in a report.
    const local = createClockifyEmulator({ role: "owner", decisions: "model" }), { id } = await create(local, { ...input(local), projectId: "", taskId: "" });
    const report = await (await local.fetch("/workspaces/" + local.workspaceId + "/reports/expenses/detailed", { method: "POST", body: JSON.stringify({ dateRangeStart: "2026-01-01T00:00:00Z",
        dateRangeEnd: "2026-12-31T23:59:59Z", exportType: "JSON" }) })).json();
    assert.deepEqual(report.expenses.filter(({ _id }) => _id === id).map(({ projectId, taskId }) => [projectId, taskId]), [[null, null]]);
});

test("while only administrators change the billable flag, a member neither changes it in an expense nor sees it", async () => {
    const { rows, send, twin } = recordedSession("live-settings-billable");
    try {
        for (const [index, row] of rows.entries()) {
            twin.settings.onlyAdminsCanChangeBillableStatus = row.settings !== "baseline";
            const { status, body } = await send(row), at = index + " " + row.role + " " + row.case;
            if (row.path.includes("/expenses")) assert.deepEqual([status, comparable(body, row.response)], [row.status, row.response], at);
        }
        // The reads of the sweep hide the flag from a member too, and from no other role (capabilities-sweep-member-billable-off-20261214032900249.json).
        const caller = rows[44].request.body.userId, member = twin.asUser(caller, { settings: twin.settings }), base = "/workspaces/" + twin.workspaceId + "/expenses";
        const own = twin.state.expenses.find(({ userId }) => userId === caller);
        const label = ({ headers }) => ["X-Clockify-Emulator", "X-Clockify-Emulator-Evidence"].map((name) => headers.get(name));
        const flags = async (actor) => {
            const reply = await actor.fetch(base + "?user-id=" + caller), { expenses } = await reply.json();
            return [expenses.expenses.map((row) => row.billable), label(reply)];
        };
        // The member sent false for the second one, and it has the flag of its project.
        assert.deepEqual([await flags(twin), await flags(member)], [[[true, true], ["observed", null]], [[undefined, undefined], ["observed", null]]]);
        assert.deepEqual(label(await member.fetch(base + "/" + own.id)), ["observed", null]);
        // A change of another field keeps the flag, and its reply hides it.
        const change = { ...rows[45].request.body, categoryId: own.categoryId, projectId: own.projectId, notes: "Return trip", changeFields: "NOTES" };
        const reply = await member.fetch(base + "/" + own.id, { method: "PUT", body: form(change) });
        assert.deepEqual([label(reply), reply.status, "billable" in await reply.json(), own.billable, twin.state.expenses.find(({ id }) => id === own.id).billable], [["observed", null], 200, false, true, true]);
    } finally {
        await twin.close();
    }
});

// A new expense has the flag of its project. A later change by the member keeps the flag that the expense has, also when that is not the one of its project.
for (const name of ["live-settings-billable-expense", "live-settings-billable-changes"]) {
    test("while only administrators change the billable flag, a member never sets it (" + name + ")", async () => {
        const { rows, send, twin } = recordedSession(name);
        // The expenses of a list were made within two seconds. IDs from one second have no order, so the rows of a list are compared by ID.
        const flags = ({ expenses }) => (expenses.expenses ?? expenses).map((row) => [row.id ?? row._id, "billable" in row, row.billable]).sort();
        try {
            for (const [index, row] of rows.entries()) {
                const { status, body } = await send(row), at = index + " " + row.role + " " + row.case;
                assert.equal(status, row.status, at + " " + JSON.stringify(body)?.slice(0, 200));
                if (/^(?:list|report\.expenses)/.test(row.case)) assert.deepEqual(flags(body), flags(row.response), at);
                else if (row.request.path.includes("/expenses")) assert.deepEqual(comparable(body, row.response), row.response, at);
            }
        } finally {
            await twin.close();
        }
    });
}

test("while only administrators change the billable flag, a project manager's expense is known only with the flag of its project", async () => {
    const local = createClockifyEmulator({ role: "project_manager", decisions: "model" }), [project] = local.state.projects;
    local.settings.onlyAdminsCanChangeBillableStatus = true;
    const answer = async (billable) => {
        const reply = await send(local, route(local), { ...input(local), projectId: project.id, billable });
        return [reply.status, (await reply.json()).parameter];
    };
    assert.deepEqual([await answer(!project.billable), await answer(project.billable)], [[501, "role"], [201, undefined]]);
});

test("the weeks of the expense list stand in Clockify's order, which follows the dates as a Java map keeps them", async () => {
    const { rows, send, twin } = recordedSession("live-open-expense-days"), seen = [];
    for (const row of rows) {
        const { body } = await send(row);
        if (row.case === "list") seen.push([body.weeklyTotals, row.response.weeklyTotals]);
    }
    await twin.close();
    assert.equal(seen.length, 2);
    for (const [answered, recorded] of seen) assert.deepEqual(answered, recorded);
});

test("up to twelve weeks of the expense list stand as recorded, and more of them are inferred", async () => {
    // Nine weeks of an owner whose week starts on Wednesday, in no order of time (reads-role-owner-nulls.json row 9).
    const { rows } = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/reads-role-owner-nulls.json", import.meta.url), "utf8"));
    const recorded = rows[9].response.weeklyTotals.map(({ date }) => date), weeks = async dates => {
        const local = createClockifyEmulator({ rateLimit: false }), [category] = local.state.expenseCategories;
        local.state.users.find(({ id }) => id === local.userId).settings.weekStart = "WEDNESDAY";
        local.state.expenses = dates.map((date, at) => ({ id: String(at + 100).padStart(24, "0"), workspaceId: local.workspaceId, userId: local.userId, date: date + "T00:00:00Z", categoryId: category.id, quantity: 100, total: 100, billable: false }));
        const response = await local.fetch(route(local)), { weeklyTotals } = await response.json();
        return [response.headers.get("X-Clockify-Emulator-Evidence"), weeklyTotals.map(({ date }) => date)];
    };
    assert.deepEqual(await weeks(recorded.toSorted()), [null, recorded]);
    const [mark, many] = await weeks(Array.from({ length: 13 }, (_, at) => new Date(Date.UTC(2026, 0, 7 + 7 * at)).toISOString().slice(0, 10)));
    assert.deepEqual([mark, many.length], ["inferred", 13]);
});
