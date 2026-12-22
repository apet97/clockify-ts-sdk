// Compares every recorded webhook delivery with the one that the twin sends for the same change.
//
// The recordings: spec/evidence/webhook-log holds each change of scripts/live/webhook-events-steps.mjs with the events it
// raised and their bodies, and the test makes the same changes in the twin. A person made the changes of its page.json in
// Clockify's web app, and PAGE makes them here. spec/evidence/webhook-deliveries and
// new-tag.json and new-time-entry.json of the SDK hold one delivery for each event, and CHANGES makes their changes.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

import { STEPS, TOPICS, session } from "../../scripts/live/webhook-events-steps.mjs";
import { WEBHOOK_PAYLOAD_EVIDENCE } from "@apet97/clockify115-sdk/webhook-codecs";

import { ADDON_EMULATOR_EVENTS, emulateAddon } from "../addon.mjs";

const read = path => JSON.parse(readFileSync(new URL("../../" + path, import.meta.url)));

const isId = value => typeof value === "string" && /^[0-9a-f]{24}$/.test(value);
const time = /^\d{4}-\d\d-\d\dT[\d:.]+Z?$/;
/** The recorder's names end with the time of its run. */
const unstamped = value => value.replace(/^(zz-.*)-[0-9a-z]{8}$/, "$1");

/**
 * How a recorded value and the twin's are compared. The same change gives the same value, so they must be equal, except:
 * a text that the recording replaced, a colour, a zone, an invoice number and the time in an audit or an object ID have
 * only a form; a time of the run itself is a time, or the start of a day; and a duration with seconds counts in minutes,
 * because the timers of a run do not run equally long here.
 */
function readings(live, twin, key, run) {
    const form = value => {
        if (value === null || typeof value === "boolean") return String(value);
        if (typeof value === "number") return /^(?:timestamp|date|updatedAt)$/.test(key) ? "number" : String(value);
        if (value === "") return "empty text";
        if (isId(value)) return "ID";
        if (/zone$/i.test(key)) return "zone";
        if (time.test(value)) {
            const text = value.endsWith("Z") ? "instant" : "local time";
            const moving = typeof live === "string" && time.test(live) && Math.abs(Date.parse(live) - Date.parse(run.at)) < 1.5 * 86_400_000;
            return !moving ? value : (value.includes("T00:00:00") ? "day as " : "") + text;
        }
        if (/^PT(?:\d+[HMS])+$/.test(value)) return /[1-9]\d*S$/.test(live) ? value.replace(/\d+S$/, "") + " and seconds" : value;
        return /^(?:color|number|name)$/.test(key) && !/^zz/.test(live) || /^fixture/i.test(live) ? "text" : unstamped(value);
    };
    return [form(live), form(twin)];
}

/**
 * Each place where the twin's body differs from the recorded one. `run.ids` holds the twin's ID for each recorded one:
 * one recorded record is one record of the twin in all deliveries of a run.
 */
function differences(live, twin, run, path = "", key = "") {
    const plain = value => value !== null && typeof value === "object";
    if (!plain(live) || !plain(twin) || Array.isArray(live) !== Array.isArray(twin)) {
        if (plain(live) || plain(twin)) {
            const form = value => Array.isArray(value) ? "list" : plain(value) ? "object" : readings(value, value, key, run)[0];
            return [path + ": " + form(twin) + ", recorded " + form(live)];
        }
        const [a, b] = readings(live, twin, key, run);
        if (a !== b) return [path + ": " + b + ", recorded " + a];
        if (a !== "ID") return [];
        if (!run.ids.has(live) && ![...run.ids.values()].includes(twin)) run.ids.set(live, twin);
        return run.ids.get(live) === twin ? [] : [path + ": another record"];
    }
    // A count for each user has IDs as keys.
    const counts = value => Object.entries(value).map(([id, count]) => ({ id, count }));
    if (!Array.isArray(live) && Object.keys(live).some(isId)) return differences(counts(live), counts(twin), run, path, key);
    if (Array.isArray(live)) {
        // The item about the same record is compared, else the next one: the order of a list has no meaning. Several
        // bare IDs do not say which is which, so only their number counts until another field tells.
        const idOf = item => plain(item) ? item.id ?? item.customFieldId ?? item.userId : item;
        const left = [...twin];
        const known = item => run.ids.get(idOf(item));
        const pairs = live.toSorted((a, b) => Boolean(known(b)) - Boolean(known(a))).flatMap(item => {
            const index = known(item) ? left.findIndex(other => idOf(other) === known(item)) : 0;
            return index < 0 || !left.length ? [] : [[item, left.splice(index, 1)[0]]];
        });
        return [...live.length === twin.length ? [] : [path + ": " + twin.length + " items, recorded " + live.length],
            ...new Set(pairs.filter(([item]) => live.length === 1 || known(item) || !("count" in Object(item) || isId(item)))
                .flatMap(([item, other]) => differences(item, other, run, path + "[]", key)))];
    }
    return [...new Set([...Object.keys(live), ...Object.keys(twin)])].sort().flatMap(name => {
        const at = path ? path + "." + name : name;
        if (!Object.hasOwn(twin, name)) return [at + ": missing"];
        if (!Object.hasOwn(live, name)) return [at + ": not recorded"];
        return differences(live[name], twin[name], run, at, name);
    });
}

const names = deliveries => deliveries.map(({ event }) => event).sort().join(", ") || "nothing";
/** What differs between one change in Clockify and in the twin: the answer, the events, or the bodies. */
function compared(live, reply, deliveries, run) {
    if (reply.ok !== live.status < 400) return ["answered " + reply.status + ", recorded " + live.status];
    if (names(deliveries) !== names(live.deliveries)) return ["raised " + names(deliveries) + ", recorded " + names(live.deliveries)];
    const order = list => list.map(({ event }) => event).join(", ");
    if (live.ordered && order(deliveries) !== order(live.deliveries)) return ["raised in the order " + order(deliveries) + ", recorded " + order(live.deliveries)];
    // Clockify sends the deliveries of one change within some milliseconds: only those of one event have an order here.
    const byEvent = list => list.toSorted((a, b) => a.event < b.event ? -1 : a.event > b.event ? 1 : 0);
    const recorded = byEvent(live.deliveries);
    const left = byEvent(deliveries);
    return [...new Set(recorded.flatMap(({ event, body }) => {
        const known = left.findIndex(item => item.event === event && item.body.id && item.body.id === run.ids.get(body.id));
        return differences(body, left.splice(Math.max(known, 0), 1)[0].body, run).map(item => event + " " + item);
    }))];
}

/** The time-entry fields of the recorded workspace: a split delivers each field itself. */
const recordedFields = read("spec/evidence/webhook-log/page.json").steps[0].deliveries.find(({ event }) => event === "TIME_ENTRY_SPLIT")
    .body.customFieldValues.map(({ customFieldDto: { workspaceId: _workspaceId, ...field } }) => field);

/**
 * A twin in the state of the recorded workspace. `take` gives the deliveries since the last call. `at` is the time of the
 * recording and `option` the default of the third field in it.
 */
function workspace(events, settings, { at, option = "fixture-text", now }) {
    const seen = [];
    const local = emulateAddon({ rateLimit: false, decisions: "model", ...(now && { now }), manifest: { key: "example.clock", webhooks: events.map(event => ({ event, path: "/" })) },
        handler: async request => {
            seen.push({ event: request.headers.get("clockify-webhook-event-type"), body: await request.json() });
            return new Response(null, { status: 200 });
        } });
    Object.assign(local.workspace.workspaceSettings, settings);
    const actors = Object.fromEntries(["owner", "admin", "member"].map(role => [role, local.asRole(role)]));
    const users = Object.fromEntries(Object.entries(actors).map(([role, { userId }]) => [role, userId]));
    local.workspace.memberships = Object.values(users).map(userId => ({ userId, targetId: local.workspaceId, membershipType: "WORKSPACE",
        membershipStatus: "ACTIVE", hourlyRate: { amount: userId === users.owner ? 1200 : 50 }, costRate: { amount: 0 } }));
    local.state.users.find(({ id }) => id === users.owner).settings.timeZone = "Europe/Belgrade";
    // Five of the recorded fields are hidden, and the twin takes no entry request in a workspace with a hidden field. Only a
    // split and a restore show the difference: the changes of the page set it with `hide`.
    const fields = hidden => recordedFields.map(({ status, projectDefaultValues: _defaults, ...field }) =>
        ({ ...field, status: hidden ? status : "VISIBLE", workspaceDefaultValue: field.workspaceDefaultValue && option }));
    const hide = hidden => { local.state.customFields = fields(hidden); };
    hide(false);
    async function call(role, method, tail, body) {
        const init = { method, body: body === undefined || body instanceof globalThis.FormData ? body : JSON.stringify(body) };
        // A change that the twin has no request for, as a user makes it in the web app.
        if (role === "act") return { status: 200, ok: true, data: (await local.act(method, tail)).record };
        const response = await actors[role].fetch("/workspaces/" + local.workspaceId + tail, init);
        const text = await response.text();
        return { status: response.status, ok: response.ok, data: text ? JSON.parse(text) : null };
    }
    return { local, call, users, fields, hide, run: { at, ids: new Map() }, take: () => seen.splice(0) };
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
/** The twin stops a timer only in a workspace with at most one time-entry field. */
function oneField({ local }, request) {
    local.state.customFields = local.state.customFields.slice(5, 6);
    return request;
}
const oneFieldLeft = "TIMER_STOPPED customFieldValues: 1 items, recorded 7";
const byOwner = (twin, request) => ["owner", ...plainExpense(twin, request).slice(1)];
const without = (...keys) => (_twin, [role, method, tail, body]) =>
    [role, method, tail, Object.fromEntries(Object.entries(body).filter(([key]) => !keys.includes(key)))];
const expenses = "The twin takes only an expense of amount 1 that is not billable and has no project.";
const plain = (event, total, notes) => [event + " billable: false, recorded true", ...(notes ? [event + " notes: " + notes + "2, recorded " + notes] : []),
    event + " projectId: empty text, recorded ID", event + " total: 100, recorded " + total];
const noBreak = "The twin takes no break in a workspace with several time-entry fields.";
const noBalance = "The twin keeps no balance with a request.";
const EXCEPTIONS = {
    // The entries of the recorded workspace.
    "projects.updateTemplate (becomes a template)": { reason: plainProject, twin: REFUSED },
    "projects.updateTemplate (stops being a template)": { reason: plainProject, twin: REFUSED },
    "projects.setMembers (removes the owner)": { reason: plainProject, twin: REFUSED },
    "projects.setMembers (adds the owner)": { reason: plainProject, twin: REFUSED },
    "projects.updateMemberships (the owner with a rate)": { reason: plainProject, twin: REFUSED,
        mend({ local, users }, [, , tail, body]) {
            const { memberships } = local.state.projects.find(row => row.id === tail.split("/")[2]);
            memberships.find(row => row.userId === users.owner).hourlyRate = { ...body.memberships[0].hourlyRate, currency: "USD" };
        } },
    "timeEntries.startTimer (a bulk edit of two entries)": { reason: "The twin edits one entry in one request, not two.", twin: REFUSED,
        mend({ local }, [, , , edits]) {
            local.state.entries = local.state.entries.map(row => {
                const { id: _id, start: _start, end: _end, ...changes } = edits.find(({ id }) => id === row.id) ?? {};
                return { ...row, ...changes };
            });
        } },
    "timeEntries.updateForUser (the timer stops)": { reason: "The twin stops a timer only in a workspace with at most one time-entry field.",
        twin: REFUSED, mend: oneField, mended: [oneFieldLeft] },
    "projects.update (a project rate)": { reason: "An update without billable and without isPublic sets both to false in Clockify. The twin keeps them.",
        twin: ["PROJECT_UPDATED billable: true, recorded false", "PROJECT_UPDATED public: true, recorded false"] },
    "tasks.updateBillableRate": { reason: "The recorded workspace refuses a task rate, and the twin has no setting for that.", twin: ["answered 200, recorded 403"],
        mend: unpriced },
    "tasks.updateCostRate": { reason: "The recorded workspace refuses a task rate, and the twin has no setting for that.", twin: ["answered 200, recorded 403"],
        mend: unpriced },
    "tags.delete (entries use the tag)": { reason: "The twin deletes no tag that an entry uses.", twin: REFUSED,
        mend(twin, request) { release(twin, { tagId: last(request[2]) }); return request; } },
    "tasks.delete (entries use the task)": { reason: "The twin deletes no task that an entry uses.", twin: REFUSED,
        mend(twin, request) { release(twin, { taskId: last(request[2]) }); return request; },
        mended: ["TASK_DELETED duration: PT and seconds, recorded PT4H and seconds"] },
    "projects.update (a rename with entries)": { reason: "This follows from the task rates that the twin took: they count as a change of the task.",
        twin: ["PROJECT_UPDATED tasks[].auditMetadata: not recorded"] },
    "timeEntries.delete": { reason: "The twin deletes no entry of a project that the member is not in.", twin: ["answered 501, recorded 204"],
        mend(twin, request) { detach(twin, request[2]); return request; },
        mended: ["TIME_ENTRY_DELETED project: null, recorded object", "TIME_ENTRY_DELETED projectId: null, recorded ID"] },
    "timeEntries.deleteMany (two entries)": { reason: "The twin deletes only entries without a tag in one request.", twin: REFUSED,
        mend(twin, request) { detach(twin, request[2]); return request; },
        mended: ["TIME_ENTRY_DELETED project: null, recorded object", "TIME_ENTRY_DELETED projectId: null, recorded ID", "TIME_ENTRY_DELETED tags: 0 items, recorded 1"] },
    "projects.delete (with entries and a task)": { reason: "The twin deletes no project that an entry uses.", twin: REFUSED,
        mend(twin, request) { release(twin, { projectId: last(request[2]) }); return request; } },
    // Breaks.
    "timeEntries.create (a break with a project)": { reason: noBreak, twin: ["answered 501, recorded 201"] },
    "timeEntries.create (a break timer without a project starts)": { reason: noBreak, twin: ["answered 501, recorded 201"],
        mend: ({ local }, [role, method, tail, { type: _type, ...body }]) => [role, method, tail, { ...body, projectId: local.state.projects.at(-1).id }],
        mended: ["NEW_TIMER_STARTED project: object, recorded null", "NEW_TIMER_STARTED projectId: ID, recorded null", "NEW_TIMER_STARTED type: REGULAR, recorded BREAK"] },
    "timeEntries.update (a running timer keeps running)": { reason: noBreak + " So the entry is a regular one, and the break before it is missing.",
        twin: ["TIME_ENTRY_UPDATED project.duration: PT0S, recorded PT30M", "TIME_ENTRY_UPDATED type: REGULAR, recorded BREAK"] },
    "timeEntries.delete (a running timer)": { reason: "The twin does not delete an entry that runs.", twin: ["answered 501, recorded 204"] },
    // Expenses and invoices.
    "expenses.create": { reason: expenses, twin: ["answered 501, recorded 201"], mend: plainExpense, mended: plain("EXPENSE_CREATED", 1250) },
    "expenses.update (the amount)": { reason: expenses, twin: REFUSED, mend: plainExpense, mended: plain("EXPENSE_UPDATED", 1350, "zz-expense") },
    "expenses.delete": { reason: expenses, twin: plain("EXPENSE_DELETED", 1350, "zz-expense") },
    "expense-created": { reason: expenses + " It takes a member's own only from the owner.", twin: REFUSED, mend: byOwner, mended: plain("EXPENSE_CREATED", 1250) },
    "expense-updated": { reason: expenses + " It takes a member's own only from the owner.", twin: REFUSED, mend: byOwner, mended: plain("EXPENSE_UPDATED", 1350, "zz-liverec") },
    "expense-deleted": { reason: expenses, twin: plain("EXPENSE_DELETED", 1350, "zz-liverec") },
    "invoices.updateStatus (void)": { reason: "The twin holds no reply for a new status of an invoice with items.", twin: REFUSED },
    // The recordings with one delivery for each event.
    "new-client": { reason: "The twin holds no reply for a new client with a note.", twin: REFUSED, mend: without("note"),
        mended: ["NEW_CLIENT note: null, recorded rec"] },
    "client-updated": { reason: "The twin holds no reply for a client with an address or a note.", twin: REFUSED, mend: without("email", "address", "note"),
        mended: ["CLIENT_UPDATED address: null, recorded Street 1", "CLIENT_UPDATED email: null, recorded zz@example.com", "CLIENT_UPDATED note: null, recorded rec2"] },
    "new-project": { reason: "The twin holds no reply for a new project with a color or a note.", twin: REFUSED, mend: without("color", "note"),
        mended: ["NEW_PROJECT note: empty text, recorded rec"] },
    ...Object.fromEntries(["new-task", "task-updated"].map(name => [name, {
        reason: "The twin holds no reply for a task that a request gives an assignee.", twin: REFUSED, mend: without("assigneeIds"),
        ...(name === "new-task" && { mended: ["NEW_TASK assigneeId: empty text, recorded ID", "NEW_TASK assigneeIds: 0 items, recorded 1"] }) }])),
    "new-time-entry": { reason: "Only this recording ends the time of the zone with a Z. The other entry deliveries, later and from the test workspace, do not. " +
        "And its entry has the rate 1200, while the project and the user have 5000: the recording does not hold where 1200 comes from.",
        twin: ["NEW_TIME_ENTRY hourlyRate: 5000, recorded 1200", "NEW_TIME_ENTRY timeInterval.zonedEnd: local time, recorded instant", "NEW_TIME_ENTRY timeInterval.zonedStart: local time, recorded instant"] },
    "timer-stopped": { reason: "The twin stops no timer on a task that has an assignee, and none in a workspace with several time-entry fields.", twin: REFUSED,
        mend(twin, request) {
            twin.local.state.tasks = twin.local.state.tasks.map(row => ({ ...row, assigneeIds: [] }));
            return oneField(twin, request);
        },
        mended: [oneFieldLeft, "TIMER_STOPPED task.assigneeId: empty text, recorded ID", "TIMER_STOPPED task.assigneeIds: 0 items, recorded 1"] },
    "tag-deleted": { reason: "The twin deletes no tag that an entry uses.", twin: REFUSED,
        mend(twin, request) { release(twin, { tagId: last(request[2]) }); return request; } },
    "project-deleted, task-deleted": { reason: "The twin deletes no project that an entry uses.", twin: REFUSED,
        mend(twin, request) { release(twin, { projectId: last(request[2]) }); return request; } },
    "new-approval-request": { reason: "The twin has no request for this change, only act(), which its own caller makes.", twin: REFUSED,
        mend: ({ users }) => ["act", "approvals.submit", { userId: users.member, start: "2025-03-03T00:00:00Z" }],
        mended: ["NEW_APPROVAL_REQUEST status.updatedBy: another record"] },
    "approval-request-status-updated": { reason: "The twin has no request for this change, only act(), which its own caller makes.", twin: REFUSED,
        mend: (_twin, [, , tail, body]) => ["act", "approvals.updateStatus", { approvalRequestId: last(tail), ...body }],
        mended: ["APPROVAL_REQUEST_STATUS_UPDATED status.updatedBy: another record"] },
    ...Object.fromEntries([["time-off-requested", 5], ["time-off-request-approved", 5], ["time-off-request-rejected", 4], ["time-off-request-withdrawn", 4]]
        .map(([name, balance]) => [name, { reason: noBalance, twin: [name.toUpperCase().replaceAll("-", "_") + " balanceValueAtRequest: 0, recorded " + balance] }])),
    ...Object.fromEntries(["user-deactivated-on-workspace", "user-activated-on-workspace"].map(name => [name, {
        reason: "The twin takes a new status of a member only from act(), and a user of the twin holds few of the settings.", twin: REFUSED,
        mend: (_twin, [, , tail, body]) => ["act", "workspaces.updateUserStatus", { userId: last(tail), ...body }],
        mended: ["alerts", "approval", "collapseAllProjectLists", "darkTheme", "dashboardPinToTop", "dashboardSelection", "dashboardViewType", "dateFormat",
            "groupSimilarEntriesDisabled", "invoiceReminders", "isCompactViewOn", "lang", "longRunning", "multiFactorEnabled", "myStartOfDay", "onboarding",
            "projectListCollapse", "projectPickerSpecialFilter", "pto", "reminders", "scheduledReports", "scheduling", "sendNewsletter",
            "showOnlyWorkingDays", "summaryReportSettings", "theme", "timeTrackingManual", "weeklyUpdates"]
            .map(key => name.toUpperCase().replaceAll("-", "_") + " settings." + key + ({ lang: ": en, recorded EN", dateFormat: ": YYYY-MM-DD, recorded DD/MM/YYYY" }[key] ?? ": missing")) }])),
};

const settingsOf = recording => ({ ...recording.workspaceSettings, forceProjects: recording.workspaceSettings.forceProjects ?? false });

/** Compares one change and records what differs. `reply` is what the walk goes on with. */
async function play(twin, name, live, request, found) {
    // A recording of one delivery does not say which other events the change raised.
    const delivered = () => twin.take().filter(({ event }) => !live.only || live.deliveries.some(item => item.event === event));
    delivered();
    twin.hide(live.hidden === true);
    let reply = await twin.call(...request);
    const list = compared(live, reply, delivered(), twin.run);
    if (!list.length) return reply;
    found[name] = { twin: list };
    const other = EXCEPTIONS[name]?.mend?.(twin, request, reply);
    if (other) {
        reply = await twin.call(...other);
        const left = compared(live, reply, delivered(), twin.run);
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
    test("the twin delivers what Clockify delivered for each change of the run: " + topic, async t => {
        const recording = read("spec/evidence/webhook-log/" + topic + ".json");
        const raised = new Set(recording.steps.flatMap(step => step.deliveries.map(({ event }) => event)));
        // The steps read the time themselves. The two clocks start at the time of the run and wait 3 seconds before each change, as the run did.
        const now = Date.parse(recording.recordedAt);
        t.mock.timers.enable({ apis: ["Date"], now });
        const twin = workspace(TOPICS[topic].filter(event => raised.has(event)), settingsOf(recording), { at: recording.recordedAt, now: new Date(now).toISOString() });
        const found = {}, played = new Set(), left = [...recording.steps];
        const run = session(async (role, method, tail, body) => {
            const reply = await twin.call(role, method, tail, body);
            // Not a change of the run: the twin holds no reply for this read or for a new expense category.
            if (tail.startsWith("/custom-fields")) return { ok: true, data: twin.fields(true) };
            if (tail !== "/expenses/categories") return reply;
            const row = { id: "c10000000000000000000002", workspaceId: twin.local.workspaceId, name: body.name, archived: false };
            twin.local.state.expenseCategories.push(row);
            return { ok: true, data: row };
        });
        async function change(action, label, ...request) {
            t.mock.timers.tick(3_000);
            await twin.local.advance(3_000);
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

const PAGE = read("spec/evidence/webhook-log/page.json");
/** The change of each step of the page run: its name in the twin, and the request or act() that makes it. */
const PAGE_CHANGES = [
    ({ split }) => ["timeEntries.split", "act", "timeEntries.split", { timeEntryId: split, at: "2026-12-22T01:00:00Z" }],
    ({ pause }) => ["timeEntries.split", "act", "timeEntries.split", { timeEntryId: pause }],
    ({ timer }) => ["timeEntries.split", "act", "timeEntries.split", { timeEntryId: timer, at: "2026-12-22T02:30:00Z" }],
    ({ undo }) => ["timeEntries.delete", "owner", "DELETE", "/time-entries/" + undo],
    ({ undo }) => ["timeEntries.restore", "act", "timeEntries.restore", { timeEntryId: undo }],
    ({ expense }) => ["expenses.delete", "owner", "DELETE", "/expenses/" + expense],
    ({ expense }) => ["expenses.restore", "act", "expenses.restore", { expenseId: expense }],
];
const pageName = index => "page: " + PAGE.steps[index].label;

test("the twin delivers what Clockify delivered for each change that its page made", async () => {
    const twin = workspace(PAGE.events, settingsOf(PAGE), { at: "2000-01-01T00:00:00Z", now: "2026-12-22T02:35:00Z" });
    const { local, users: { owner }, call } = twin;
    const project = (await call("owner", "POST", "/projects", { name: "zz-page", isPublic: true, billable: true })).data.id;
    const task = (await call("owner", "POST", "/projects/" + project + "/tasks", { name: "zz-task" })).data.id;
    const [one, two] = [(await call("owner", "POST", "/tags", { name: "zz-tag-a" })).data.id, (await call("owner", "POST", "/tags", { name: "zz-tag-b" })).data.id];
    const id = Object.fromEntries(["split", "pause", "timer", "undo", "expense"].map((name, index) => [name, "e1000000000000000000000" + index]));
    const row = { userId: owner, workspaceId: local.workspaceId, billable: true, type: "REGULAR", projectId: project, taskId: null, tagIds: null, customFieldValues: [] };
    const interval = (start, end, duration) => ({ timeInterval: { start, end, duration } });
    const full = { taskId: task, tagIds: [one, two], customFieldValues: [{ customFieldId: recordedFields[5].id, value: "zz-value" }] };
    local.state.entries = [
        { ...row, ...full, id: id.split, description: "zz-split", ...interval("2026-12-22T00:00:00Z", "2026-12-22T02:00:00Z", "PT2H") },
        { ...row, id: id.pause, description: "zz-break", billable: false, type: "BREAK", ...interval("2026-12-21T12:00:00Z", "2026-12-21T12:30:00Z", "PT30M") },
        { ...row, ...full, id: id.timer, description: "zz-running", ...interval("2026-12-22T02:20:05Z", null, null) },
        { ...row, id: id.undo, description: "zz-undo", tagIds: [one], ...interval("2026-12-21T20:00:00Z", "2026-12-21T21:00:00Z", "PT1H") },
    ];
    local.state.expenses.push({ id: id.expense, workspaceId: local.workspaceId, userId: owner, date: "2026-12-22T00:00:00Z", projectId: project, taskId: null,
        categoryId: "c10000000000000000000002", notes: "zz-expense", quantity: 1, billable: true, fileId: null, total: 1250, locked: false });
    const found = {}, played = new Set();
    for (const [index, live] of PAGE.steps.entries()) {
        const name = pageName(index), [, ...request] = PAGE_CHANGES[index](id);
        played.add(name);
        everything.add(name);
        await play(twin, name, { ...live, ordered: true, hidden: request[0] === "act" }, request, found);
        // The page lists the entries after a split: the same parts, with the same times.
        const parts = rows => rows.map(({ timeInterval: { start, end, duration } }) => [start, end, duration].join(" ")).sort();
        if (live.readBack && request[0] === "act") assert.deepEqual(parts(local.state.entries), parts(live.readBack.entries), name);
    }
    await local.close();
    assert.deepEqual(local.unrecorded().filter(({ kind }) => kind === "delivery"), []);
    settle(found, played);
});

/** The bodies of the recordings that hold one delivery for each event. */
const single = new Map([
    ...readdirSync(new URL("../../spec/evidence/webhook-deliveries/", import.meta.url)).filter(file => file.endsWith(".json"))
        .map(file => [file.slice(0, -5), "spec/evidence/webhook-deliveries/" + file]),
    ...["new-tag", "new-time-entry"].map(name => [name, "wrapper/tests/fixtures/webhook-events/" + name + ".json"]),
].map(([name, path]) => {
    const { context, headers, payload } = read(path);
    return [name, { at: context ? "2026-12-20T21:21:00Z" : payload.timeInterval?.start ?? "2026-12-17T00:00:00Z", trigger: context?.trigger, settings: context?.workspaceSettings, delivery: { event: headers["Clockify-Webhook-Event-Type"] ?? headers["clockify-webhook-event-type"], body: payload } }];
}));

/** The change behind each of them: `play` names the recordings of one change, and compares it with them. */
const CHANGES = {
    async work({ play, call, users: { member }, local }) {
        const client = await play(["new-client"], "owner", "POST", "/clients", { name: "zz-liverec-client", note: "rec" });
        await play(["client-updated"], "owner", "PUT", "/clients/" + client.id, { name: "zz-liverec-client", email: "zz@example.com", address: "Street 1", note: "rec2" });
        // What the twin could not take by request.
        const describe = texts => { local.state.clients = local.state.clients.map(row => row.id === client.id ? { ...row, ...texts } : row); };
        describe({ email: "zz@example.com", address: "Street 1", note: "rec2" });
        const body = { name: "zz-liverec-project", clientId: client.id, isPublic: true, billable: true, color: "#FF5722", note: "rec" };
        const project = await play(["new-project"], "owner", "POST", "/projects", body);
        const path = "/projects/" + project.id;
        await play(["project-updated"], "owner", "PUT", path, { ...body, note: "rec2" });
        const stored = local.state.projects.find(row => row.id === project.id);
        if (!stored.memberships.some(row => row.userId === member)) stored.memberships.push({ ...stored.memberships[0], userId: member });
        const entry = { start: "2025-03-04T09:00:00Z", end: "2025-03-04T10:00:00Z", billable: true };
        // This recording comes from another workspace: a private project, and a user without a cost rate.
        const other = { ...stored, id: "c10000000000000000000003", name: "Fixture project", public: false, note: "", hourlyRate: { amount: 5000 },
            memberships: [{ ...stored.memberships[0], userId: member }] };
        local.state.projects.push(other);
        await call("owner", "PUT", "/projects/" + other.id, { name: other.name, isPublic: false, billable: true, clientId: client.id });
        const person = local.workspace.memberships.find(row => row.userId === member), { hourlyRate, costRate } = person;
        Object.assign(person, { hourlyRate: { amount: 5000 }, costRate: null });
        await play(["new-time-entry"], "member", "POST", "/time-entries", { start: "2026-12-17T17:00:00Z", end: "2026-12-17T17:30:00Z", billable: true,
            description: "", projectId: other.id, customFields: [{ customFieldId: local.state.customFields[5].id, sourceType: "WORKSPACE", value: "fixture value" }] });
        Object.assign(person, { hourlyRate, costRate });
        local.state.entries = [];
        local.state.projects = local.state.projects.filter(row => row.id !== other.id);
        await play(["billable-rate-updated"], "owner", "PUT", path + "/users/" + member + "/hourly-rate", { amount: 1234 });
        await play(["cost-rate-updated"], "owner", "PUT", path + "/users/" + member + "/cost-rate", { amount: 567 });
        const task = await play(["new-task"], "owner", "POST", path + "/tasks", { name: "zz-liverec-task", assigneeIds: [member] });
        const assign = () => { local.state.tasks = local.state.tasks.map(row => row.id === task.id ? { ...row, assigneeIds: [member] } : row); };
        assign();
        await play(["task-updated"], "owner", "PUT", path + "/tasks/" + task.id, { name: "zz-liverec-task2", assigneeIds: [member] });
        assign();
        const tag = await play(["new-tag"], "owner", "POST", "/tags", { name: "zz-liverec-tag" });
        await play(["tag-updated"], "owner", "PUT", "/tags/" + tag.id, { name: "zz-liverec-tag2" });
        const used = { projectId: project.id, tagIds: [tag.id] };
        const now = Math.floor(local.now() / 1000) * 1000, second = at => new Date(at).toISOString().replace(".000Z", "Z");
        const timer = await play(["new-timer-started"], "member", "POST", "/time-entries",
            { start: second(now - 63_000), description: "zz-liverec-timer", billable: false, taskId: task.id, ...used });
        await play(["timer-stopped"], "member", "PATCH", "/user/" + member + "/time-entries", { end: second(now) });
        assign();
        const { data: saved } = await call("member", "POST", "/time-entries", { ...entry, ...used, description: "zz-liverec-entry" });
        await play(["time-entry-updated"], "member", "PUT", "/time-entries/" + saved.id, { ...entry, ...used, end: "2025-03-04T10:30:00Z", description: "zz-liverec-entry2" });
        await play(["time-entry-deleted"], "member", "DELETE", "/time-entries/" + timer.id);
        await play(["tag-deleted"], "owner", "DELETE", "/tags/" + tag.id);
        await call("owner", "PUT", path, { ...body, billable: false, note: "rec2", archived: true });
        await play(["project-deleted", "task-deleted"], "owner", "DELETE", path);
        await call("owner", "PUT", "/clients/" + client.id, { name: "zz-liverec-client", archived: true });
        describe({ email: null, address: null, note: null });
        await play(["client-deleted"], "owner", "DELETE", "/clients/" + client.id);
    },
    async records({ play, call, users: { member }, local }) {
        const { data: client } = await call("owner", "POST", "/clients", { name: "zz-liverec-client" });
        const { data: project } = await call("owner", "POST", "/projects", { name: "zz-liverec-project", clientId: client.id, isPublic: true, billable: true });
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
        const group = await play(["user-group-created"], "owner", "POST", "/user-groups", { name: "zz-liverec-group" });
        const groups = "/user-groups/" + group.id;
        await play(["user-group-updated"], "owner", "PUT", groups, { name: "zz-liverec-group2" });
        // The twin holds no reply for a new member of a group.
        local.state.groups = local.state.groups.map(row => row.id === group.id ? { ...row, userIds: [member] } : row);
        await play(["user-group-deleted"], "owner", "DELETE", groups);
    },
    async people({ play, call, users: { admin, member }, local, run }) {
        // Who decided and who asked, so that a delivery that names another user is seen.
        const { status, userId } = single.get("time-off-request-approved").delivery.body;
        run.ids.set(status.changedByUserId, admin).set(userId, member);
        // The recorded workspace has three administrators.
        local.state.users.push({ ...structuredClone(local.state.users.find(({ id }) => id === admin)), id: "c10000000000000000000004", name: "Second admin" });
        const { data: project } = await call("owner", "POST", "/projects", { name: "zz-liverec-project", isPublic: true });
        await call("member", "POST", "/time-entries", { start: "2025-03-04T09:00:00Z", end: "2025-03-04T10:00:00Z", description: "zz-liverec-entry", projectId: project.id });
        const approval = await play(["new-approval-request"], "member", "POST", "/approval-requests", { period: "WEEKLY", periodStart: "2025-03-03T00:00:00Z" });
        await play(["approval-request-status-updated"], "admin", "PATCH", "/approval-requests/" + approval.id, { state: "APPROVED" });
        const { data: policy } = await call("owner", "POST", "/time-off/policies", { name: "zz-policy", approve: { requiresApproval: true }, everyoneIncludingNew: true });
        await play(["balance-updated"], "owner", "PATCH", "/time-off/balance/policy/" + policy.id, { userIds: [member], value: 5, note: "zz-liverec" });
        const requests = "/time-off/policies/" + policy.id + "/requests";
        const leave = (day, note) => ({ note: "zz-liverec " + note, timeOffPeriod: { period: { start: day + "T00:00:00Z", end: day + "T23:59:59Z" } } });
        const first = await play(["time-off-requested"], "member", "POST", requests, leave("2027-03-01", "TIME_OFF_REQUESTED"));
        await play(["time-off-request-approved"], "admin", "PATCH", requests + "/" + first.id, { status: "APPROVED" });
        const { data: second } = await call("member", "POST", requests, leave("2027-03-02", "req2"));
        await play(["time-off-request-rejected"], "admin", "PATCH", requests + "/" + second.id, { status: "REJECTED", note: "rec" });
        const { data: third } = await call("member", "POST", requests, leave("2027-03-03", "req3"));
        await play(["time-off-request-withdrawn"], "member", "DELETE", requests + "/" + third.id);
        await play(["user-deactivated-on-workspace"], "owner", "PUT", "/users/" + member, { status: "INACTIVE" });
        await play(["user-activated-on-workspace"], "owner", "PUT", "/users/" + member, { status: "ACTIVE" });
    },
};

for (const [domain, changes] of Object.entries(CHANGES)) {
    test("the twin delivers the recorded body of each event: " + domain, async () => {
        // The recordings that the changes name are the events that the twin subscribes to.
        const mine = new Set([...changes.toString().matchAll(/"([a-z]+(?:-[a-z]+)+)"/g)].map(([, name]) => name).filter(name => single.has(name)));
        const twin = workspace([...mine].map(name => single.get(name).delivery.event), { ...single.get("tag-updated").settings, forceProjects: false },
            { at: single.get("tag-updated").at, option: "Option 2" });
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
            // Another workspace: its records are not those of the other recordings.
            const own = trigger ? twin : { ...twin, run: { at: single.get(names[0]).at, ids: new Map() } };
            return (await play(own, name, { status: 200, only: true, deliveries: names.map(item => single.get(item).delivery) }, request, found)).data;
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
    assert.deepEqual(readdirSync(new URL("../../spec/evidence/webhook-log/", import.meta.url)).sort(), [...Object.keys(STEPS), "page"].map(name => name + ".json").sort());
    assert.equal(PAGE_CHANGES.length, PAGE.steps.length);
    assert.deepEqual(Object.keys(EXCEPTIONS).filter(name => !everything.has(name) && !name.split(", ").every(item => everything.has(item))), []);
});

const runs = [...Object.keys(STEPS).flatMap(topic => read("spec/evidence/webhook-log/" + topic + ".json").steps),
    ...PAGE.steps.map((step, index) => ({ ...step, action: PAGE_CHANGES[index]({})[0] }))];
/** The changes that only the recordings with one delivery show, with those recordings. */
const SINGLE = {
    "approvals.submit": ["new-approval-request"], "approvals.updateStatus": ["approval-request-status-updated"],
    "timeOff.submit": ["time-off-requested"], "timeOff.withdraw": ["time-off-request-withdrawn"], "balances.update": ["balance-updated"],
    "timeOff.changeTimeOffRequestStatus": ["time-off-request-approved", "time-off-request-rejected"],
    "workspaces.updateUserStatus": ["user-activated-on-workspace", "user-deactivated-on-workspace"],
};
const noUser = "A measurement would change a member, a role, a profile or an address of the test workspace.";
const noLeave = "A measurement would send a time-off request or change one in the test workspace.";
const byState = "The twin names the event by the state of the timer, as recorded for timeEntries.create, update and updateForUser.";
/** The recorded changes that the twin does not make, so that no event of them is in its table. */
const UNMADE = new Set(["invoices.updateStatus"]);
/** The changes, or one event of a change, that no recording shows. */
const UNMEASURED = {
    "memberProfiles.update": noUser, "users.updateUserCustomFieldValue": noUser, "workspaces.addUser": noUser, "workspaces.addLimitedUsers": noUser,
    "workspaces.joinUser": noUser, "workspaces.removeMember": noUser, "workspaces.changeUserEmail": noUser,
    "timeOff.submitForUser": noLeave, "timeOff.update": noLeave, "timeOff.start": "The event comes when the first day of an approved request begins. " + noLeave,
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
        if (UNMADE.has(change)) {
            assert.equal(ADDON_EMULATOR_EVENTS[change], undefined, change + " is made after all");
            continue;
        }
        for (const event of events) assert.ok(ADDON_EMULATOR_EVENTS[change]?.includes(event), change + " raised " + event);
        if (!events.size) assert.equal(ADDON_EMULATOR_EVENTS[change], undefined, change + " raised nothing");
    }
});

/** The events whose body the twin makes up, each with changes that raise it. */
const INVENTED = {
    LIMITED_USERS_ADDED_TO_WORKSPACE: ["workspaces.addLimitedUsers"],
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
    const events = ["TIME_ENTRY_SPLIT", "USERS_INVITED_TO_WORKSPACE", "USER_JOINED_WORKSPACE"];
    const local = emulateAddon({ rateLimit: false, manifest: { key: "example.clock", webhooks: events.map(event => ({ event, path: "/" })) },
        handler: async request => { seen.push(request.headers.get("clockify-webhook-event-type")); return new Response(null, { status: 200 }); } });
    const path = "/workspaces/" + local.workspaceId;
    const entry = { start: "2026-12-01T10:00:00Z", end: "2026-12-01T11:00:00Z", description: "Review" };
    const { id } = await (await local.fetch(path + "/time-entries", { method: "POST", body: JSON.stringify(entry) })).json();
    // A recording shows a split.
    await local.act("timeEntries.split", { timeEntryId: id });
    assert.deepEqual(local.unrecorded(), []);
    for (const email of ["one@example.com", "two@example.com"]) await local.act("workspaces.addUser", { emails: [email] });
    // No path of the manifest hears this event: nothing was sent.
    await local.act("workspaces.addLimitedUsers", { names: ["Kiosk"] });
    for (let time = 0; time < 2; time++) await local.fetch(path + "/tags?invented=1");
    assert.deepEqual(seen, ["TIME_ENTRY_SPLIT", "USERS_INVITED_TO_WORKSPACE", "USERS_INVITED_TO_WORKSPACE"]);
    const [request, delivery, ...rest] = local.unrecorded();
    assert.deepEqual(rest, []);
    assert.deepEqual([request.kind, request.operation, request.parameter], ["request", "tags.list", "query.invented"]);
    assert.deepEqual([delivery.kind, delivery.event, delivery.change], ["delivery", "USERS_INVITED_TO_WORKSPACE", "workspaces.addUser"]);
    assert.match(delivery.reason, /made up/);
    await local.close();
});

test("a task rate, which no recording shows, is named by unrecorded(), and so is the entry that it may change", async () => {
    const twin = workspace(["NEW_TIME_ENTRY", "BILLABLE_RATE_UPDATED"], { forceProjects: false }, { at: "2026-12-16T12:00:00Z" });
    const { local, call, take } = twin;
    const project = (await call("owner", "POST", "/projects", { name: "zz-project", isPublic: true, billable: true })).data.id;
    const task = (await call("owner", "POST", "/projects/" + project + "/tasks", { name: "zz-task" })).data.id;
    const entry = { start: "2026-12-01T10:00:00Z", end: "2026-12-01T11:00:00Z", description: "Review", billable: true, projectId: project };
    const created = async more => {
        take();
        assert.equal((await call("owner", "POST", "/time-entries", { ...entry, ...more })).status, 201);
        return take()[0].body.hourlyRate;
    };
    assert.equal(await created({ taskId: task }), 1200);
    assert.deepEqual(local.unrecorded(), []);
    assert.equal((await call("owner", "PUT", "/projects/" + project + "/tasks/" + task + "/hourly-rate", { amount: 4000 })).status, 200);
    assert.deepEqual(take(), []);
    await created({ taskId: task });
    await created({});
    assert.deepEqual(local.unrecorded().map(({ kind, event, change }) => [kind, event, change]), [
        ["delivery", "BILLABLE_RATE_UPDATED", "tasks.updateBillableRate"], ["delivery", "NEW_TIME_ENTRY", "timeEntries.create"]]);
    await local.close();
});

test("a caller that was bound before a member got a rate is delivered with that rate", async () => {
    const twin = workspace(["NEW_TIME_ENTRY"], { forceProjects: false }, { at: "2026-12-16T12:00:00Z" });
    const { local, call, users: { member }, take } = twin;
    local.workspace.memberships = local.workspace.memberships.map(row => row.userId === member ? { ...row, hourlyRate: { amount: 75 } } : row);
    const project = (await call("owner", "POST", "/projects", { name: "zz-project", isPublic: true, billable: true })).data.id;
    await call("member", "POST", "/time-entries", { start: "2026-12-01T10:00:00Z", end: "2026-12-01T11:00:00Z", description: "Review", billable: true, projectId: project });
    assert.equal(take()[0].body.hourlyRate, 75);
    await local.close();
});

test("a delivery lists only the active time-entry fields", async () => {
    const { local, call, take } = workspace(["TIME_ENTRY_UPDATED"], { forceProjects: false }, { at: "2026-12-16T12:00:00Z" });
    const { id } = (await call("owner", "POST", "/time-entries", { start: "2026-12-01T10:00:00Z", end: "2026-12-01T11:00:00Z", description: "Review" })).data;
    const [first, second, third] = local.state.customFields;
    local.state.customFields = [first, { ...second, status: "INACTIVE" }, { ...third, entityType: "USER" }];
    await local.act("timeEntries.split", { timeEntryId: id });
    assert.deepEqual(take()[0].body.customFieldValues.map(({ customFieldId }) => customFieldId), [first.id]);
    await local.close();
});
