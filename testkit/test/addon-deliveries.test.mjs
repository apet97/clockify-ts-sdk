// Compares every recorded webhook delivery with the one that the twin sends for the same change.
//
// The recordings: spec/evidence/webhook-log holds each change of scripts/live/webhook-events-steps.mjs with the events it
// raised and their bodies, and the test makes the same changes in the twin. spec/evidence/webhook-deliveries and
// new-tag.json and new-time-entry.json of the SDK hold one delivery for each event, and CHANGES makes their changes.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

import { STEPS, TOPICS, session } from "../../scripts/live/webhook-events-steps.mjs";
import { WEBHOOK_PAYLOAD_EVIDENCE } from "@apet97/clockify115-sdk/webhook-codecs";

import { ADDON_EMULATOR_EVENTS, emulateAddon } from "../addon.mjs";

const read = path => JSON.parse(readFileSync(new URL("../../" + path, import.meta.url)));

/** The form of one value: what an add-on can rely on. An enum value and a boolean count as themselves. */
function kind(value, key) {
    if (value === null || typeof value === "boolean") return String(value);
    if (typeof value !== "string") return typeof value;
    if (value === "") return "empty text";
    if (/^[0-9a-f]{24}$/.test(value)) return "ID";
    if (/zone$/i.test(key)) return "zone";
    if (/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value)) return "instant";
    if (/^\d{4}-\d\d-\d\dT[\d:.]+$/.test(value)) return "local time";
    if (/^PT(?:\d+[HMS])+$/.test(value)) return "duration";
    return /^[A-Z]+(?:_[A-Z]+)*$/.test(value) ? value : "text";
}

/** Each place where the twin's body has another form than the recorded one: a field, a type, a null or an empty list. */
function differences(live, twin, path = "", key = "") {
    const plain = value => value !== null && typeof value === "object";
    if (!plain(live) || !plain(twin) || Array.isArray(live) !== Array.isArray(twin)) {
        const form = value => Array.isArray(value) ? "list" : plain(value) ? "object" : kind(value, key);
        return form(live) === form(twin) ? [] : [path + ": " + form(twin) + ", recorded " + form(live)];
    }
    // The keys of a count for each user are IDs: they hold no form.
    const values = value => Object.keys(value).some(name => kind(name) === "ID") ? Object.values(value) : value;
    const [a, b] = [values(live), values(twin)];
    if (Array.isArray(a) || Array.isArray(b)) {
        const count = list => Object.keys(list).length;
        if (!count(a) || !count(b)) return count(a) === count(b) ? [] : [path + ": " + (count(b) ? "not empty" : "empty") + ", recorded " + (count(a) ? "not empty" : "empty")];
        // Each item of the twin has the form of some recorded item.
        return [...new Set(b.flatMap(item => a.map(other => differences(other, item, path + "[]", key)).sort((x, y) => x.length - y.length)[0]))];
    }
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].sort().flatMap(name => {
        const at = path ? path + "." + name : name;
        if (!Object.hasOwn(b, name)) return [at + ": missing"];
        if (!Object.hasOwn(a, name)) return [at + ": not recorded"];
        return differences(a[name], b[name], at, name);
    });
}

const names = deliveries => deliveries.map(({ event }) => event).sort().join(", ") || "nothing";
/** What differs between one change in Clockify and in the twin: the answer, the events, or the bodies. */
function compared(live, reply, deliveries) {
    if (reply.ok !== live.status < 400) return ["answered " + reply.status + ", recorded " + live.status];
    if (names(deliveries) !== names(live.deliveries)) return ["raised " + names(deliveries) + ", recorded " + names(live.deliveries)];
    // Clockify sends the deliveries of one change within some milliseconds: only those of one event have an order here.
    const byEvent = list => list.toSorted((a, b) => a.event < b.event ? -1 : a.event > b.event ? 1 : 0);
    const recorded = byEvent(live.deliveries);
    return [...new Set(byEvent(deliveries).flatMap(({ event, body }, index) => differences(recorded[index].body, body).map(item => event + " " + item)))];
}

/** A twin in the state of the recorded workspace. `take` gives the deliveries since the last call. */
function workspace(events, settings) {
    const seen = [];
    const local = emulateAddon({ rateLimit: false, decisions: "model", manifest: { key: "example.clock", webhooks: events.map(event => ({ event, path: "/" })) },
        handler: async request => {
            seen.push({ event: request.headers.get("clockify-webhook-event-type"), body: await request.json() });
            return new Response(null, { status: 200 });
        } });
    Object.assign(local.workspace.workspaceSettings, settings);
    const actors = Object.fromEntries(["owner", "admin", "member"].map(role => [role, local.asRole(role)]));
    const users = Object.fromEntries(Object.entries(actors).map(([role, { userId }]) => [role, userId]));
    local.workspace.memberships = Object.values(users).map(userId => ({ userId, targetId: local.workspaceId, membershipType: "WORKSPACE",
        membershipStatus: "ACTIVE", hourlyRate: { amount: 50 }, costRate: { amount: 0 } }));
    local.state.customFields.push({ id: "c10000000000000000000001", name: "Reference", type: "TXT", entityType: "TIMEENTRY", status: "VISIBLE", required: false });
    async function call(role, method, tail, body) {
        const init = { method, body: body === undefined || body instanceof globalThis.FormData ? body : JSON.stringify(body) };
        // A change that the twin has no request for, as a user makes it in the web app.
        if (role === "act") return { status: 200, ok: true, data: (await local.act(method, tail)).record };
        const response = await actors[role].fetch("/workspaces/" + local.workspaceId + tail, init);
        const text = await response.text();
        return { status: response.status, ok: response.ok, data: text ? JSON.parse(text) : null };
    }
    return { local, call, users, take: () => seen.splice(0) };
}
/**
 * What the twin does not do as Clockify did, by change. `twin` is what the comparison finds, `reason` says why, and a
 * change that is not in the table must be equal. `mend` then brings the twin to where Clockify was, so that the changes
 * after it stay comparable. It may give another request to send instead, and `mended` is what differs after that.
 */
const REFUSED = ["answered 501, recorded 200"];
const plainProject = "The twin holds this project change only for a project without a client and with one membership.";
/** Leaves the entries without the records that Clockify removed from them. */
function release({ local }, { projectId, taskId, tagId }) {
    local.state.entries = local.state.entries.map(row => ({ ...row, ...(projectId && row.projectId === projectId && { projectId: null }),
        ...(taskId && row.taskId === taskId && { taskId: null }), ...(tagId && { tagIds: row.tagIds?.filter(id => id !== tagId) }) }));
}
/** Takes the entries that a delete names out of their project, and drops their tags. */
function detach({ local }, tail) {
    local.state.entries = local.state.entries.map(row => tail.includes(row.id) ? { ...row, projectId: null, tagIds: [] } : row);
}
const last = tail => tail.split("?")[0].split("/").at(-1);
const unpriced = ({ local }) => { local.state.tasks = local.state.tasks.map(row => ({ ...row, hourlyRate: null, costRate: null })); };
const form = values => {
    const data = new globalThis.FormData();
    for (const [key, value] of Object.entries(values)) data.append(key, String(value));
    return data;
};
/** The one form of an expense that the twin takes: amount 1, not billable and without a project. */
function plainExpense(_twin, [role, method, tail, data]) {
    const { projectId: _projectId, changeFields, notes, ...rest } = Object.fromEntries(data);
    return [role, method, tail, form({ ...rest, amount: 1, billable: false, notes: changeFields ? notes + "2" : notes, ...(changeFields && { changeFields: "NOTES" }) })];
}
const byOwner = (twin, request) => ["owner", ...plainExpense(twin, request).slice(1)];
const without = (...keys) => (_twin, [role, method, tail, body]) =>
    [role, method, tail, Object.fromEntries(Object.entries(body).filter(([key]) => !keys.includes(key)))];
const expenses = "The twin takes only an expense of amount 1 that is not billable and has no project.";
const plain = event => [event + " billable: false, recorded true", event + " projectId: empty text, recorded ID"];
const EXCEPTIONS = {
    // The entries of the recorded workspace.
    "projects.updateTemplate (becomes a template)": { reason: plainProject, twin: REFUSED },
    "projects.updateTemplate (stops being a template)": { reason: plainProject, twin: REFUSED },
    "projects.setMembers (removes the owner)": { reason: plainProject, twin: REFUSED },
    "projects.setMembers (adds the owner)": { reason: plainProject, twin: REFUSED },
    "projects.updateMemberships (the owner with a rate)": { reason: plainProject, twin: REFUSED,
        mend({ local, users }, [, , tail]) {
            const { memberships } = local.state.projects.find(row => row.id === tail.split("/")[2]);
            memberships.find(row => row.userId === users.owner).hourlyRate = { amount: 1500, currency: "USD" };
        } },
    "timeEntries.create (a break)": { reason: "The twin saves a break as a regular entry, and does not ask a break for a project.", twin: ["answered 201, recorded 400"] },
    "timeEntries.startTimer (a bulk edit of two entries)": { reason: "The twin edits one entry in one request, not two.", twin: REFUSED },
    "timeEntries.create (a timer starts while another one runs)": { reason: "The twin lets the first timer run on.",
        twin: ["raised NEW_TIMER_STARTED, recorded NEW_TIMER_STARTED, TIMER_STOPPED"],
        mend({ local }) {
            const first = local.state.entries.find(row => !row.timeInterval.end);
            local.state.entries = local.state.entries.filter(row => row !== first);
        } },
    "projects.update (a project rate)": { reason: "An update without billable and without isPublic sets both to false in Clockify. The twin keeps them.",
        twin: ["PROJECT_UPDATED billable: true, recorded false", "PROJECT_UPDATED public: true, recorded false"] },
    "tasks.updateBillableRate": { reason: "The recorded workspace refuses a task rate, and the twin has no setting for that.", twin: ["answered 200, recorded 403"],
        mend: unpriced },
    "tasks.updateCostRate": { reason: "The recorded workspace refuses a task rate, and the twin has no setting for that.", twin: ["answered 200, recorded 403"],
        mend: unpriced },
    "tags.delete (entries use the tag)": { reason: "The twin deletes no tag that an entry uses.", twin: REFUSED,
        mend(twin, request) { release(twin, { tagId: last(request[2]) }); return request; } },
    "tasks.delete (entries use the task)": { reason: "The twin deletes no task that an entry uses.", twin: REFUSED,
        mend(twin, request) { release(twin, { taskId: last(request[2]) }); return request; } },
    "projects.update (a rename with entries)": { reason: "This follows from the task rates that the twin took: they count as a change of the task.",
        twin: ["PROJECT_UPDATED tasks[].auditMetadata: not recorded"] },
    "timeEntries.delete": { reason: "The twin deletes no entry of a project that the member is not in.", twin: ["answered 501, recorded 204"],
        mend(twin, request) { detach(twin, request[2]); return request; },
        mended: ["TIME_ENTRY_DELETED project: null, recorded object", "TIME_ENTRY_DELETED projectId: null, recorded ID"] },
    "timeEntries.deleteMany (two entries)": { reason: "The twin deletes only entries without a tag in one request.", twin: REFUSED,
        mend(twin, request) { detach(twin, request[2]); return request; },
        mended: ["TIME_ENTRY_DELETED project: null, recorded object", "TIME_ENTRY_DELETED projectId: null, recorded ID", "TIME_ENTRY_DELETED tags: empty, recorded not empty"] },
    "projects.delete (with entries and a task)": { reason: "The twin deletes no project that an entry uses.", twin: REFUSED,
        mend(twin, request) { release(twin, { projectId: last(request[2]) }); return request; } },
    // Breaks.
    "timeEntries.create (a break with a project)": { reason: "The twin saves a break as a regular entry.", twin: ["NEW_TIME_ENTRY type: REGULAR, recorded BREAK"] },
    "timeEntries.create (a break timer without a project starts)": { reason: "The twin asks a break timer for a project.", twin: ["answered 400, recorded 201"],
        mend: ({ local }, [role, method, tail, { type: _type, ...body }]) => [role, method, tail, { ...body, projectId: local.state.projects.at(-1).id }],
        mended: ["NEW_TIMER_STARTED project: object, recorded null", "NEW_TIMER_STARTED projectId: ID, recorded null", "NEW_TIMER_STARTED type: REGULAR, recorded BREAK"] },
    "timeEntries.update (a running timer keeps running)": { reason: "The twin saves a break as a regular entry.", twin: ["TIME_ENTRY_UPDATED type: REGULAR, recorded BREAK"] },
    "timeEntries.delete (a running timer)": { reason: "The twin does not delete an entry that runs.", twin: ["answered 501, recorded 204"] },
    // Expenses and invoices.
    "expenses.create": { reason: expenses, twin: ["answered 501, recorded 201"], mend: plainExpense, mended: plain("EXPENSE_CREATED") },
    "expenses.update (the amount)": { reason: expenses, twin: REFUSED, mend: plainExpense, mended: plain("EXPENSE_UPDATED") },
    "expenses.delete": { reason: expenses, twin: plain("EXPENSE_DELETED") },
    "expense-created": { reason: expenses + " It takes a member's own only from the owner.", twin: REFUSED, mend: byOwner, mended: plain("EXPENSE_CREATED") },
    "expense-updated": { reason: expenses + " It takes a member's own only from the owner.", twin: REFUSED, mend: byOwner, mended: plain("EXPENSE_UPDATED") },
    "expense-deleted": { reason: expenses, twin: plain("EXPENSE_DELETED") },
    "invoices.updateStatus (void)": { reason: "The twin holds no reply for a new status of an invoice with items.", twin: REFUSED },
    // The recordings with one delivery for each event.
    "new-client": { reason: "The twin holds no reply for a new client with a note.", twin: REFUSED, mend: without("note"),
        mended: ["NEW_CLIENT note: null, recorded text"] },
    "client-updated": { reason: "The twin holds no reply for a client with an address or a note.", twin: REFUSED, mend: without("email", "address", "note"),
        mended: ["CLIENT_UPDATED address: null, recorded text", "CLIENT_UPDATED email: null, recorded text", "CLIENT_UPDATED note: null, recorded text"] },
    "new-project": { reason: "The twin holds no reply for a new project with a color or a note.", twin: REFUSED, mend: without("color", "note"),
        mended: ["NEW_PROJECT note: empty text, recorded text"] },
    ...Object.fromEntries(["new-task", "task-updated"].map(name => [name, {
        reason: "The twin holds no reply for a task that a request gives an assignee.", twin: REFUSED, mend: without("assigneeIds"),
        ...(name === "new-task" && { mended: ["NEW_TASK assigneeId: empty text, recorded ID", "NEW_TASK assigneeIds: empty, recorded not empty"] }) }])),
    "new-time-entry": { reason: "Only this recording ends the time of the zone with a Z. The other entry deliveries, later and from the test workspace, do not.",
        twin: ["NEW_TIME_ENTRY timeInterval.zonedEnd: local time, recorded instant", "NEW_TIME_ENTRY timeInterval.zonedStart: local time, recorded instant"] },
    "tag-deleted": { reason: "The twin deletes no tag that an entry uses.", twin: REFUSED,
        mend(twin, request) { release(twin, { tagId: last(request[2]) }); return request; } },
    "project-deleted, task-deleted": { reason: "The twin deletes no project that an entry uses.", twin: REFUSED,
        mend(twin, request) { release(twin, { projectId: last(request[2]) }); return request; } },
    "new-approval-request": { reason: "The twin has no request for this change, only act().", twin: REFUSED,
        mend: ({ users }) => ["act", "approvals.submit", { userId: users.member, start: "2025-03-03T00:00:00Z" }] },
    "approval-request-status-updated": { reason: "The twin has no request for this change, only act().", twin: REFUSED,
        mend: (_twin, [, , tail, body]) => ["act", "approvals.updateStatus", { approvalRequestId: last(tail), ...body }] },
    ...Object.fromEntries(["user-deactivated-on-workspace", "user-activated-on-workspace"].map(name => [name, {
        reason: "The twin takes a new status of a member only from act(), and a user of the twin holds few of the settings.", twin: REFUSED,
        mend: (_twin, [, , tail, body]) => ["act", "workspaces.updateUserStatus", { userId: last(tail), ...body }],
        mended: ["alerts", "approval", "collapseAllProjectLists", "darkTheme", "dashboardPinToTop", "dashboardSelection", "dashboardViewType",
            "groupSimilarEntriesDisabled", "invoiceReminders", "isCompactViewOn", "lang", "longRunning", "multiFactorEnabled", "myStartOfDay", "onboarding",
            "projectListCollapse", "projectPickerSpecialFilter", "pto", "reminders", "scheduledReports", "scheduling", "sendNewsletter",
            "showOnlyWorkingDays", "summaryReportSettings", "theme", "timeTrackingManual", "weeklyUpdates"]
            .map(key => name.toUpperCase().replaceAll("-", "_") + " settings." + key + (key === "lang" ? ": text, recorded EN" : ": missing")) }])),
};

const settingsOf = recording => ({ ...recording.workspaceSettings, forceProjects: recording.workspaceSettings.forceProjects ?? false });

/** Compares one change and records what differs. `reply` is what the walk goes on with. */
async function play(twin, name, live, request, found) {
    // A recording of one delivery does not say which other events the change raised.
    const delivered = () => twin.take().filter(({ event }) => !live.only || live.deliveries.some(item => item.event === event));
    delivered();
    let reply = await twin.call(...request);
    const list = compared(live, reply, delivered());
    if (!list.length) return reply;
    found[name] = { twin: list };
    const other = EXCEPTIONS[name]?.mend?.(twin, request, reply);
    if (other) {
        reply = await twin.call(...other);
        const left = compared(live, reply, delivered());
        if (left.length) found[name].mended = left;
    }
    // A change that the twin still refuses goes on with a record that it does not have.
    return !reply.ok && live.status < 400 ? { ok: true, status: live.status, data: { id: "f".repeat(24), timeInterval: {} } } : reply;
}

/** Fails when a difference is not in the table, and when an entry of the table is no longer true. */
function settle(found, played) {
    const tabled = Object.entries(EXCEPTIONS).filter(([name]) => played.has(name))
        .map(([name, { twin, mended }]) => [name, { twin, ...(mended && { mended }) }]);
    assert.deepEqual(found, Object.fromEntries(tabled));
}

const everything = new Set();
for (const topic of Object.keys(STEPS)) {
    test("the twin delivers what Clockify delivered for each change of the run: " + topic, async () => {
        const recording = read("spec/evidence/webhook-log/" + topic + ".json");
        const raised = new Set(recording.steps.flatMap(step => step.deliveries.map(({ event }) => event)));
        const twin = workspace(TOPICS[topic].filter(event => raised.has(event)), settingsOf(recording));
        const found = {}, played = new Set(), left = [...recording.steps];
        const run = session(async (role, method, tail, body) => {
            const reply = await twin.call(role, method, tail, body);
            // Not a change of the run: the twin holds no reply for this read or for a new expense category.
            if (tail.startsWith("/custom-fields")) return { ok: true, data: twin.local.state.customFields };
            if (tail !== "/expenses/categories") return reply;
            const row = { id: "c10000000000000000000002", workspaceId: twin.local.workspaceId, name: body.name, archived: false };
            twin.local.state.expenseCategories.push(row);
            return { ok: true, data: row };
        });
        async function change(action, label, ...request) {
            const live = left.shift(), name = action + (label && " (" + label + ")");
            assert.deepEqual([action, label], [live.action, live.label]);
            played.add(name);
            everything.add(name);
            return play(twin, name, live, request, found);
        }
        try {
            await STEPS[topic]({ ...run, change, users: twin.users });
        } finally {
            await twin.local.close();
        }
        assert.deepEqual(left, []);
        settle(found, played);
    });
}

/** The bodies of the recordings that hold one delivery for each event. */
const single = new Map([
    ...readdirSync(new URL("../../spec/evidence/webhook-deliveries/", import.meta.url)).filter(file => file.endsWith(".json"))
        .map(file => [file.slice(0, -5), "spec/evidence/webhook-deliveries/" + file]),
    ...["new-tag", "new-time-entry"].map(name => [name, "wrapper/tests/fixtures/webhook-events/" + name + ".json"]),
].map(([name, path]) => {
    const { context, headers, payload } = read(path);
    return [name, { trigger: context?.trigger, settings: context?.workspaceSettings, delivery: { event: headers["Clockify-Webhook-Event-Type"] ?? headers["clockify-webhook-event-type"], body: payload } }];
}));

/** The change behind each of them: `play` names the recordings of one change, and compares it with them. */
const CHANGES = {
    async work({ play, call, users: { member }, local }) {
        const client = await play(["new-client"], "owner", "POST", "/clients", { name: "zz-client", note: "rec" });
        await play(["client-updated"], "owner", "PUT", "/clients/" + client.id, { name: "zz-client", email: "zz@example.com", address: "Street 1", note: "rec2" });
        // What the twin could not take by request.
        const describe = texts => { local.state.clients = local.state.clients.map(row => row.id === client.id ? { ...row, ...texts } : row); };
        describe({ email: "zz@example.com", address: "Street 1", note: "rec2" });
        const body = { name: "zz-project", clientId: client.id, isPublic: true, billable: true, color: "#FF5722", note: "rec" };
        const project = await play(["new-project"], "owner", "POST", "/projects", body);
        const path = "/projects/" + project.id;
        await play(["project-updated"], "owner", "PUT", path, { ...body, note: "rec2" });
        const stored = local.state.projects.find(row => row.id === project.id);
        if (!stored.memberships.some(row => row.userId === member)) stored.memberships.push({ ...stored.memberships[0], userId: member });
        const entry = { start: "2025-03-04T09:00:00Z", end: "2025-03-04T10:00:00Z", billable: true };
        // This recording comes from another workspace: a private project, and a user without a cost rate.
        const other = { ...stored, id: "c10000000000000000000003", name: "zz-other", public: false, note: "", memberships: [{ ...stored.memberships[0], userId: member }] };
        local.state.projects.push(other);
        await call("owner", "PUT", "/projects/" + other.id, { name: other.name, isPublic: false, billable: true, clientId: client.id });
        const person = local.workspace.memberships.find(row => row.userId === member);
        person.costRate = null;
        await play(["new-time-entry"], "member", "POST", "/time-entries", { ...entry, description: "", projectId: other.id });
        person.costRate = { amount: 0 };
        local.state.entries = [];
        local.state.projects = local.state.projects.filter(row => row.id !== other.id);
        await play(["billable-rate-updated"], "owner", "PUT", path + "/users/" + member + "/hourly-rate", { amount: 1234 });
        await play(["cost-rate-updated"], "owner", "PUT", path + "/users/" + member + "/cost-rate", { amount: 567 });
        const task = await play(["new-task"], "owner", "POST", path + "/tasks", { name: "zz-task", assigneeIds: [member] });
        const assign = () => { local.state.tasks = local.state.tasks.map(row => row.id === task.id ? { ...row, assigneeIds: [member] } : row); };
        assign();
        await play(["task-updated"], "owner", "PUT", path + "/tasks/" + task.id, { name: "zz-task2", assigneeIds: [member] });
        assign();
        const tag = await play(["new-tag"], "owner", "POST", "/tags", { name: "zz-tag" });
        await play(["tag-updated"], "owner", "PUT", "/tags/" + tag.id, { name: "zz-tag2" });
        const used = { projectId: project.id, tagIds: [tag.id] };
        const { data: saved } = await call("member", "POST", "/time-entries", { ...entry, ...used, description: "zz-entry" });
        await play(["time-entry-updated"], "member", "PUT", "/time-entries/" + saved.id, { ...entry, ...used, end: "2025-03-04T10:30:00Z", description: "zz-entry2" });
        const now = Math.floor(local.now() / 1000) * 1000, second = at => new Date(at).toISOString().replace(".000Z", "Z");
        const timer = await play(["new-timer-started"], "member", "POST", "/time-entries",
            { start: second(now - 63_000), description: "zz-timer", billable: false, taskId: task.id, ...used });
        await play(["timer-stopped"], "member", "PATCH", "/user/" + member + "/time-entries", { end: second(now) });
        await play(["time-entry-deleted"], "member", "DELETE", "/time-entries/" + timer.id);
        await play(["tag-deleted"], "owner", "DELETE", "/tags/" + tag.id);
        await call("owner", "PUT", path, { ...body, billable: false, note: "rec2", archived: true });
        await play(["project-deleted", "task-deleted"], "owner", "DELETE", path);
        await call("owner", "PUT", "/clients/" + client.id, { name: "zz-client", archived: true });
        describe({ email: null, address: null, note: null });
        await play(["client-deleted"], "owner", "DELETE", "/clients/" + client.id);
    },
    async records({ play, call, users: { member }, local }) {
        const { data: client } = await call("owner", "POST", "/clients", { name: "zz-client" });
        const { data: project } = await call("owner", "POST", "/projects", { name: "zz-project", clientId: client.id, isPublic: true, billable: true });
        const { data: category } = await call("owner", "POST", "/expenses/categories", { name: "zz-category" });
        const spent = { userId: member, categoryId: category.id, projectId: project.id, date: "2025-03-05T00:00:00Z", billable: true, notes: "zz-liverec" };
        const expense = await play(["expense-created"], "member", "POST", "/expenses", form({ ...spent, amount: 12.5 }));
        await play(["expense-updated"], "member", "PUT", "/expenses/" + expense.id, form({ ...spent, amount: 13.5, changeFields: "AMOUNT" }));
        await play(["expense-deleted"], "owner", "DELETE", "/expenses/" + expense.id);
        const bill = { number: "ZZ1", clientId: client.id, currency: "USD", issuedDate: "2026-12-20T00:00:00Z", dueDate: "2027-01-20T00:00:00Z" };
        const invoice = await play(["new-invoice"], "owner", "POST", "/invoices", bill);
        await play(["invoice-updated"], "owner", "PUT", "/invoices/" + invoice.id,
            { ...bill, subject: "zz rec", note: "rec", discountPercent: 0, taxPercent: 0, tax2Percent: 0 });
        const period = { start: "2027-02-01T00:00:00Z", end: "2027-02-02T00:00:00Z" }, note = "zz-liverec";
        const series = "/scheduling/assignments/recurring";
        const [assignment] = [await play(["assignment-created"], "owner", "POST", series, { ...period, userId: member, projectId: project.id, hoursPerDay: 1, note })].flat();
        await play(["assignment-updated"], "owner", "PATCH", series + "/" + assignment.id, { ...period, seriesUpdateOption: "THIS_ONE", hoursPerDay: 2, note });
        await play(["assignment-published"], "owner", "PUT", "/scheduling/assignments/publish", { ...period, notifyUsers: false });
        await play(["assignment-deleted"], "owner", "DELETE", series + "/" + assignment.id + "?seriesUpdateOption=ALL");
        const group = await play(["user-group-created"], "owner", "POST", "/user-groups", { name: "zz-group" });
        const groups = "/user-groups/" + group.id;
        await play(["user-group-updated"], "owner", "PUT", groups, { name: "zz-group2" });
        // The twin holds no reply for a new member of a group.
        local.state.groups = local.state.groups.map(row => row.id === group.id ? { ...row, userIds: [member] } : row);
        await play(["user-group-deleted"], "owner", "DELETE", groups);
    },
    async people({ play, call, users: { member } }) {
        const { data: project } = await call("owner", "POST", "/projects", { name: "zz-project", isPublic: true });
        await call("member", "POST", "/time-entries", { start: "2025-03-04T09:00:00Z", end: "2025-03-04T10:00:00Z", description: "zz-entry", projectId: project.id });
        const approval = await play(["new-approval-request"], "member", "POST", "/approval-requests", { period: "WEEKLY", periodStart: "2025-03-03T00:00:00Z" });
        await play(["approval-request-status-updated"], "admin", "PATCH", "/approval-requests/" + approval.id, { state: "APPROVED" });
        const { data: policy } = await call("owner", "POST", "/time-off/policies", { name: "zz-policy", approve: { requiresApproval: true }, everyoneIncludingNew: true });
        await play(["balance-updated"], "owner", "PATCH", "/time-off/balance/policy/" + policy.id, { userIds: [member], value: 5, note: "zz-liverec" });
        const requests = "/time-off/policies/" + policy.id + "/requests";
        const leave = day => ({ note: "zz-liverec", timeOffPeriod: { period: { start: day + "T00:00:00Z", end: day + "T23:59:59Z" } } });
        const first = await play(["time-off-requested"], "member", "POST", requests, leave("2027-03-01"));
        await play(["time-off-request-approved"], "admin", "PATCH", requests + "/" + first.id, { status: "APPROVED" });
        const { data: second } = await call("member", "POST", requests, leave("2027-03-02"));
        await play(["time-off-request-rejected"], "admin", "PATCH", requests + "/" + second.id, { status: "REJECTED", note: "rec" });
        const { data: third } = await call("member", "POST", requests, leave("2027-03-03"));
        await play(["time-off-request-withdrawn"], "member", "DELETE", requests + "/" + third.id);
        await play(["user-deactivated-on-workspace"], "owner", "PUT", "/users/" + member, { status: "INACTIVE" });
        await play(["user-activated-on-workspace"], "owner", "PUT", "/users/" + member, { status: "ACTIVE" });
    },
};

for (const [domain, changes] of Object.entries(CHANGES)) {
    test("the twin delivers the recorded body of each event: " + domain, async () => {
        // The recordings that the changes name are the events that the twin subscribes to.
        const mine = new Set([...changes.toString().matchAll(/"([a-z]+(?:-[a-z]+)+)"/g)].map(([, name]) => name).filter(name => single.has(name)));
        const twin = workspace([...mine].map(name => single.get(name).delivery.event), { ...single.get("tag-updated").settings, forceProjects: false });
        const found = {}, played = new Set();
        const call = async (role, method, tail, body) => {
            const reply = await twin.call(role, method, tail, body);
            if (tail !== "/expenses/categories") {
                assert.ok(reply.ok, method + " " + tail + " " + JSON.stringify(reply.data));
                return reply;
            }
            const row = { id: "c10000000000000000000002", workspaceId: twin.local.workspaceId, name: body.name, archived: false };
            twin.local.state.expenseCategories.push(row);
            return { ok: true, data: row };
        };
        async function compare(names, ...request) {
            const { trigger } = single.get(names[0]), name = names.join(", ");
            if (trigger) assert.deepEqual(request.slice(0, 2), [trigger.role, trigger.method], name);
            for (const item of names) { played.add(item); everything.add(item); }
            played.add(name);
            return (await play(twin, name, { status: 200, only: true, deliveries: names.map(item => single.get(item).delivery) }, request, found)).data;
        }
        try {
            await changes({ ...twin, call, play: compare });
        } finally {
            await twin.local.close();
        }
        assert.deepEqual([...mine].filter(name => !played.has(name)), []);
        settle(found, played);
    });
}

test("every recording is compared, and the table of exceptions names only changes that were made", () => {
    assert.deepEqual([...single.keys()].filter(name => !everything.has(name)), []);
    assert.deepEqual(Object.keys(EXCEPTIONS).filter(name => !everything.has(name) && !name.split(", ").every(item => everything.has(item))), []);
});

const runs = Object.keys(STEPS).flatMap(topic => read("spec/evidence/webhook-log/" + topic + ".json").steps);
/** The changes that only the recordings with one delivery show, with those recordings. */
const SINGLE = {
    "approvals.submit": ["new-approval-request"], "approvals.updateStatus": ["approval-request-status-updated"],
    "timeOff.submit": ["time-off-requested"], "timeOff.withdraw": ["time-off-request-withdrawn"], "balances.update": ["balance-updated"],
    "timeOff.changeTimeOffRequestStatus": ["time-off-request-approved", "time-off-request-rejected"],
    "workspaces.updateUserStatus": ["user-activated-on-workspace", "user-deactivated-on-workspace"],
};
const noUser = "A measurement would change a member, a role, a profile or an address of the test workspace.";
const noLeave = "A measurement would send a time-off request or change one in the test workspace.";
const webApp = "The public API has no operation for it: only the web app makes this change.";
const byState = "The twin names the event by the state of the timer, as recorded for timeEntries.create, update and updateForUser.";
/** The changes, or one event of a change, that no recording shows. */
const UNMEASURED = {
    "memberProfiles.update": noUser, "users.updateUserCustomFieldValue": noUser, "workspaces.addUser": noUser, "workspaces.addLimitedUsers": noUser,
    "workspaces.joinUser": noUser, "workspaces.removeMember": noUser, "workspaces.changeUserEmail": noUser,
    "timeOff.submitForUser": noLeave, "timeOff.update": noLeave, "timeOff.start": "The event comes when the first day of an approved request begins. " + noLeave,
    "timeEntries.restore": webApp, "timeEntries.split": webApp, "expenses.restore": webApp,
    "timeEntries.createForUser NEW_TIMER_STARTED": byState, "timeEntries.createForUser TIMER_STOPPED": byState, "timeEntries.startTimer TIMER_STOPPED": byState,
};

test("each change of the twin's event table has a recording that shows its events, or a reason why it has none", () => {
    const shown = new Map(Object.entries(SINGLE).map(([change, files]) => [change, new Set(files.map(name => single.get(name).delivery.event))]));
    for (const { action, status, deliveries } of runs) {
        if (status >= 400) continue;
        if (!shown.has(action)) shown.set(action, new Set());
        for (const { event } of deliveries) shown.get(action).add(event);
    }
    const table = Object.entries(ADDON_EMULATOR_EVENTS).flatMap(([change, events]) => events.map(event => [change, event]));
    const missing = table.filter(([change, event]) => !shown.get(change)?.has(event)).map(([change, event]) => shown.has(change) ? change + " " + event : change);
    assert.deepEqual([...new Set(missing)].sort(), Object.keys(UNMEASURED).sort());
    // And the other way: the twin raises each event that a recording shows.
    for (const [change, events] of shown) {
        for (const event of events) assert.ok(ADDON_EMULATOR_EVENTS[change]?.includes(event), change + " raised " + event);
        if (!events.size) assert.equal(ADDON_EMULATOR_EVENTS[change], undefined, change + " raised nothing");
    }
});

/** The events whose body the twin makes up, each with changes that raise it. */
const INVENTED = {
    EXPENSE_RESTORED: ["expenses.restore"], LIMITED_USERS_ADDED_TO_WORKSPACE: ["workspaces.addLimitedUsers"],
    TIME_ENTRY_RESTORED: ["timeEntries.restore"], TIME_ENTRY_SPLIT: ["timeEntries.split"],
    TIME_OFF_REQUEST_STARTED: ["timeOff.start"], TIME_OFF_REQUEST_UPDATED: ["timeOff.update"],
    USERS_INVITED_TO_WORKSPACE: ["workspaces.addUser"], USER_DELETED_FROM_WORKSPACE: ["workspaces.removeMember"],
    USER_EMAIL_CHANGED: ["workspaces.changeUserEmail"], USER_JOINED_WORKSPACE: ["workspaces.joinUser"],
    USER_UPDATED: ["memberProfiles.update", "users.updateUserCustomFieldValue"],
};

test("the events without a recorded body are the invented ones", () => {
    const recorded = new Set([...[...single.values()].map(({ delivery }) => delivery.event), ...runs.flatMap(({ deliveries }) => deliveries.map(({ event }) => event))]);
    const raisable = {};
    for (const [change, events] of Object.entries(ADDON_EMULATOR_EVENTS)) for (const event of events) (raisable[event] ??= []).push(change);
    const invented = Object.fromEntries(Object.entries(raisable).filter(([event]) => !recorded.has(event)).map(([event, changes]) => [event, changes.sort()]));
    assert.deepEqual(invented, INVENTED);
    // unrecorded() asks the SDK's evidence, so the two lists must agree.
    assert.deepEqual(Object.keys(raisable).filter(event => WEBHOOK_PAYLOAD_EVIDENCE[event] !== "recorded").sort(), Object.keys(INVENTED).sort());
});

test("unrecorded() names each refused request and each invented delivery once, and still sends the delivery", async () => {
    const seen = [];
    const events = ["TIME_ENTRY_SPLIT", "NEW_TIME_ENTRY", "USERS_INVITED_TO_WORKSPACE"];
    const local = emulateAddon({ rateLimit: false, manifest: { key: "example.clock", webhooks: events.map(event => ({ event, path: "/" })) },
        handler: async request => { seen.push(request.headers.get("clockify-webhook-event-type")); return new Response(null, { status: 200 }); } });
    const path = "/workspaces/" + local.workspaceId;
    const entry = { start: "2026-12-01T10:00:00Z", end: "2026-12-01T11:00:00Z", description: "Review" };
    const { id } = await (await local.fetch(path + "/time-entries", { method: "POST", body: JSON.stringify(entry) })).json();
    assert.deepEqual(local.unrecorded(), []);
    await local.act("timeEntries.split", { timeEntryId: id });
    await local.act("timeEntries.split", { timeEntryId: id });
    // No path of the manifest hears this event: nothing was sent.
    await local.act("workspaces.addLimitedUsers", { names: ["Kiosk"] });
    for (let time = 0; time < 2; time++) await local.fetch(path + "/tags?invented=1");
    assert.deepEqual(seen, ["NEW_TIME_ENTRY", "TIME_ENTRY_SPLIT", "TIME_ENTRY_SPLIT"]);
    const [request, delivery, ...rest] = local.unrecorded();
    assert.deepEqual(rest, []);
    assert.deepEqual([request.kind, request.operation, request.parameter], ["request", "tags.list", "query.invented"]);
    assert.deepEqual([delivery.kind, delivery.event, delivery.change], ["delivery", "TIME_ENTRY_SPLIT", "timeEntries.split"]);
    assert.match(delivery.reason, /made up/);
    await local.close();
});
