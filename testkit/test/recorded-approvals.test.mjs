// Approval requests: the twin gets the requests of the live recordings again, from the same callers, and gives Clockify's whole replies.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator } from "../emulator.mjs";
import { comparable, recordedSession } from "./recorded-session.mjs";

const between = (first, last) => Array.from({ length: last - first + 1 }, (_, index) => first + index);

/**
 * Sends the rows of a recording in their order. The rows in `checked` have to give the recorded status and reply. The others only make the
 * records, so they have to succeed as recorded.
 */
async function replay(name, rows, checked, options) {
    const session = recordedSession(name, options), { state } = session.twin;
    state.approvals.splice(0);
    for (const index of rows) {
        const row = session.rows[index], what = [name, index, row.role, row.case].join(" "), { status, body } = await session.send(row);
        assert.equal(status, row.status, what + " " + JSON.stringify(body));
        for (const project of state.projects) project.color ??= "#03A9F4";
        if (checked.includes(index)) assert.deepEqual(comparable(body, row.response), comparable(row.response), what);
    }
    return session;
}

test("the list of approval requests has Clockify's items, filters, order, pages and refusals", async () => {
    // Rows 23 and 24 are pages with requests that the recorder left out.
    // The order by person of rows 38 and 39 follows IDs that the recorder replaced; the test below has it.
    const lists = [14, 16, 18, ...between(20, 22), ...between(25, 37), ...between(40, 43)];
    const { twin } = await replay("live-approval-requests", [...between(0, 8), ...between(10, 12), ...lists], lists);
    for (const query of ["", "?status=ZZ", "?types=ZZ", "?sort-column=ZZ", "?page-size=0"]) {
        await twin.fetch("/workspaces/" + twin.workspaceId + "/approval-requests" + query);
        assert.match(twin.requests.at(-1).source, /^spec\/evidence\/recordings\/live-approval-(requests|details)\.json#\/rows\/\d+$/, query);
    }
});

test("an item has its entries with the latest start first, whole amounts, and a sum that is not rounded", async () => {
    // Row 93: entries of five minutes at a rate of 50 have the amount 4, and the sum of the request is 366.6666666666667.
    await replay("live-approval-weeks", [4, ...between(70, 93)], [93]);
});

test("an item shows breaks, the source of a field's value, and expenses with a unit price or a receipt", async () => {
    // Rows 19 to 25: amounts of 2666.67 and 1333.33 are rounded, and the request for expenses has the latest day first.
    const lists = [...between(19, 21), ...between(23, 25)];
    await replay("live-approval-details", [...between(5, 18), 22, ...lists].sort((a, b) => a - b), lists);
});

test("an item shows null for the project and the task of an entry without a project", async () => {
    // live-settings-no-project.json: the workspace lets the member save an entry without a project. The lists of rows 17 to 23 are before the withdrawal, and those of rows 47 to 51 after it.
    const asked = [...between(16, 23), ...between(46, 51)];
    await replay("live-settings-no-project", [10, 11, 14, 15, ...asked], asked);
    const { twin } = await replay("live-settings-no-project", [10, 11, 14, 15, 16], [16]), { state, workspaceId } = twin;
    const listed = async () => {
        const reply = await twin.fetch("/workspaces/" + workspaceId + "/approval-requests"), [{ entries: [{ type, project }] }] = await reply.json();
        return [type, project, reply.headers.get("X-Clockify-Emulator-Evidence")];
    };
    assert.deepEqual(await listed(), ["REGULAR", null, null]);
    // Every recorded break of a request has a project, so what the item shows for this one is inferred.
    state.entries.find(({ projectId }) => !projectId).type = "BREAK";
    assert.deepEqual(await listed(), ["BREAK", null, "inferred"]);
});

test("the list takes several types, one part of an order and page -1, and refuses an unknown type before it checks the role", async () => {
    // live-approval-types.json: one pending request of each type. An empty `types` is like none, and leaves out the one for expenses.
    const lists = between(19, 31);
    await replay("live-approval-types", [...between(10, 18), ...lists], lists);
    const parameters = between(26, 35), { twin } = await replay("live-approval-details", [...between(5, 18), 22, ...parameters], parameters);
    await twin.asRole("member").fetch("/workspaces/" + twin.workspaceId + "/approval-requests?types=ZZ");
    assert.equal(twin.requests.at(-1).source, "spec/evidence/recordings/live-approval-details.json#/rows/33");
});

test("an approved item names the currency of a rate, and links its expenses", async () => {
    // live-approved-form.json row 4: an entry with a cost rate, and one without any rate beside an expense.
    const { twin, state, id } = seeded([11, 7, "2026-12-07", "05"], [12, 7, "2026-12-14", "05", "TIMESHEET_AND_EXPENSE"]), userId = id(7), { workspaceId } = twin;
    const [project] = state.projects, [category] = state.expenseCategories, { rows } = recordedSession("live-approved-form");
    Object.assign(category, { hasUnitPrice: false, priceInCents: 0, unit: "" });
    const entry = (last, day, rates) => ({ id: id(last), userId, workspaceId, projectId: project.id, billable: false, type: "REGULAR", tagIds: [], customFieldValues: [],
        timeInterval: { start: day + "T09:00:00Z", end: day + "T10:00:00Z" }, ...rates });
    state.entries.push(entry(21, "2026-12-08", { hourlyRate: { amount: 0, currency: "USD" }, costRate: { amount: 3000, currency: "USD" } }),
        entry(22, "2026-12-15", { hourlyRate: { amount: 0, currency: "USD" }, costRate: { amount: 0, currency: "USD" } }));
    state.expenses.splice(0, Infinity, { id: id(31), userId, workspaceId, date: "2026-12-15T00:00:00Z", projectId: project.id, taskId: null, categoryId: category.id, notes: "zz", quantity: 1,
        billable: true, fileId: null, total: 1250, locked: false });
    for (const row of state.approvals) row.status.state = "APPROVED";
    const response = await twin.fetch("/workspaces/" + workspaceId + "/approval-requests?status=APPROVED"), items = await response.json();
    assert.equal(response.status, 200, JSON.stringify(items));
    const [paid, costly] = items, [first, second] = rows[4].response, rates = ({ entries: [item] }) => [item.hourlyRate, item.costRate, item.approvalRequestId !== null];
    assert.deepEqual(rates(costly), [{ amount: 0, currency: "USD" }, { amount: 3000, currency: "USD" }, true]);
    assert.deepEqual(rates(paid), rates(second));
    const fields = ({ approvalStatus, detailedApprovalStatus, currency, currentApprovalLevel, fileUrl }) => ({ approvalStatus, detailedApprovalStatus, currency, currentApprovalLevel, fileUrl });
    assert.deepEqual(fields(paid.expenses[0]), fields(second.expenses[0]));
    assert.equal(paid.expenses[0].approvalRequestId, paid.approvalRequest.id);
    assert.deepEqual([costly.pendingTime, costly.approvedTime, Object.keys(paid), Object.keys(paid.entries[0]).toSorted(), Object.keys(paid.expenses[0]).toSorted()],
        [first.pendingTime, "PT1H", Object.keys(second), Object.keys(second.entries[0]).toSorted(), Object.keys(second.expenses[0]).toSorted()]);
});

test("a status change is checked in Clockify's order: the new state, the ID, the role, and then the state of the request", async () => {
    // Rows 106 to 117 have the wrong caller, state or ID, rows 118 to 125 a withdrawal, two rejections and what refuses after them.
    await replay("live-approval-requests", [...between(0, 8), ...between(10, 12), ...between(106, 125)], between(106, 125));
});

test("each role and credential gets Clockify's reply to a status change, and a withdrawn approval keeps the entries of its decision", async () => {
    // The pages of five rows counted requests that the recorder left out. Row 178 is an expense.
    const rows = between(0, 176).filter(row => ![11, 26, 41, 56, 71].includes(row));
    const { twin, rows: recorded, send } = await replay("addon-tokens-approvals", rows, rows.slice(5), { scopes: ["TIME_TRACKING_READ", "TIME_TRACKING_WRITE", "APPROVAL_READ", "APPROVAL_WRITE"] });
    // live-approval-again.json rows 1 and 7: the item keeps an entry that is gone, and does not get a new one of the same week.
    twin.state.entries.splice(0);
    const { body } = await send(recorded[23]);
    assert.deepEqual(comparable(body, recorded[23].response), comparable(recorded[23].response));
});

test("an approval week follows the person's own time zone and first day of the week, and not always holds the day that was sent", async () => {
    // The member has UTC and MONDAY, and the owner Europe/Belgrade and WEDNESDAY. The other rows make a project and entries.
    await replay("live-approval-weeks", between(4, 145), [...between(6, 11), ...between(34, 69), ...between(92, 133), ...between(136, 145)]);
    await replay("live-approval-week-edges", between(0, 42), [...between(0, 21), ...between(27, 42)]);
    // Two pending requests of the owner, and the week that the refusal of a resubmission names.
    await replay("live-approval-requests", [0, 1, 2, 3, 9, 13, 127], [9, 13, 127]);
    await replay("live-pending-changes", [109], [109]);
});

test("a person's week follows the first day of the member profile, and a week from Sunday answers 501", async () => {
    const { twin, state } = seeded(), { workspaceId, userId } = twin, days = { start: "2016-08-10T08:00:00Z", end: "2016-08-10T09:00:00Z" };
    const send = async (method, path, body) => {
        const response = await twin.fetch("/workspaces/" + workspaceId + path, { method, body: JSON.stringify(body) }), reply = await response.json();
        return response.ok ? reply.dateRange ?? response.status : [response.status, reply.parameter ?? reply.message];
    };
    const submit = date => send("POST", "/approval-requests", { periodStart: date + "T00:00:00Z", period: "WEEKLY" });
    const week = (from, to) => ({ start: "2016-08-" + from + "T00:00:00Z", end: "2016-08-" + to + "T23:59:59Z" });
    assert.equal(await send("POST", "/time-entries", { ...days, projectId: state.projects[0].id }), 201);
    assert.deepEqual(await submit("2016-08-08"), week("08", 14));
    state.approvals.splice(0);
    // The settings go on saying MONDAY. 8 August and Sunday, 7 August, ask for the week from 10 August (live-approval-week-edges.json row 33).
    assert.equal(await send("PATCH", "/member-profile/" + userId, { weekStart: "WEDNESDAY" }), 200);
    for (const date of ["2016-08-08", "2016-08-07"]) {
        assert.deepEqual(await submit(date), week(10, 16));
        state.approvals.splice(0);
    }
    assert.equal(await send("PATCH", "/member-profile/" + userId, { weekStart: "SUNDAY" }), 200);
    assert.deepEqual(await submit("2016-08-08"), [501, "seed.memberProfiles"]);
});

test("a submission gets Clockify's refusals, and the time and the expenses of a week are separate requests", async () => {
    // Rows 44 to 71 send each wrong value with each operation, and rows 87 to 104 each type. Row 73 needs the week of a Wednesday.
    const { twin } = await replay("live-approval-requests", [0, 1, 2, 3, ...between(44, 72), ...between(74, 104)], [...between(44, 71), ...between(87, 104)]);
    for (const [path, body, row] of [["", { period: "WEEKLY" }, 48], ["/TIMESHEET", { periodStart: "zz" }, 65], ["/ZZ", { periodStart: "2016-08-29T00:00:00Z" }, 91]]) {
        await twin.fetch("/workspaces/" + twin.workspaceId + "/approval-requests" + path, { method: "POST", body: JSON.stringify(body) });
        assert.equal(twin.requests.at(-1).source, "spec/evidence/recordings/live-approval-requests.json#/rows/" + row, path);
    }
});

test("a week is submitted again after its request was withdrawn, also after an approval", async () => {
    // live-submissions.json: both types of a week are submitted, withdrawn, submitted again and rejected without a note.
    const rows = [21, 22, 40, 41, 59, 60, 61, 62];
    await replay("live-submissions", [0, 1, 2, 3, ...rows], rows);
    // live-approval-again.json: the workspace had the withdrawn approval of row 1 before the first request.
    const session = recordedSession("live-approval-again"), { twin, rows: again } = session, [{ approvalRequest }] = again[1].response;
    twin.state.approvals.splice(0, Infinity, structuredClone(approvalRequest));
    for (const index of [2, 3, 4, 5, 8]) {
        const { status, body } = await session.send(again[index]);
        assert.equal(status, again[index].status, index + JSON.stringify(body));
        if (index > 3) assert.deepEqual(comparable(body), comparable(again[index].response), String(index));
    }
    assert.equal(twin.state.approvals.length, 2);
});

test("a second type joins or repeats the request of its week, and a rejected week is submitted again", async () => {
    // Row 36 submits a week without a type while it has one request for its time and one for its expenses. Rows 59 to 67 go the other way round,
    // and rows 70 to 88 submit a week after each rejection.
    const rows = [36, ...between(50, 55), ...between(59, 67), ...between(70, 88)];
    await replay("live-approval-details", [...between(5, 18), 22, 57, 58, 68, 69, ...rows].sort((a, b) => a - b), rows);
    // live-approval-types.json row 15: the week has an expense and no time.
    await replay("live-approval-types", [10, 11, 14, 15], [15]);
});

test("a second submission joins the pending request whoever made it, and a week with one kind of record is empty for the other type", async () => {
    // Rows 25 to 27: after a request for the time, the person's own submission for everything takes the expense in, and changes the type of the request.
    // Rows 45 to 62: a week with an expense and no time, and one the other way round. Rows 63 to 83: the member and the owner in turns.
    const { rows } = recordedSession("live-pending-changes"), requests = between(18, 83).filter(row => rows[row].request.path.includes("/approval-requests"));
    await replay("live-pending-changes", between(10, 83).filter(row => row !== 24), requests);
});

test("an item says where the value of a field comes from, and rounds a half amount up", async () => {
    // Rows 13 to 19: an entry without a value has the project's default, and one that sends the same value has its own. 1137.5 shows as 1138, 1228.5 as 1229.
    await replay("live-pending-changes", between(10, 21), [19, 21]);
});

test("a request holds what its week had at the submission, and a resubmission adds the later records", async () => {
    // Row 40 makes an entry in the submitted week, and row 45 resubmits the time. The entry stands last in row 46, although its start is the latest.
    // The reports of rows 44, 49 and 56 show it without a request, then submitted with the others at the time of the resubmission, and withdrawn.
    await replay("live-approval-details", [...between(5, 18), 22, ...between(36, 56)], between(36, 56));
});

test("a pending request follows the changes of its records, and Clockify withdraws it when its last expense is deleted", async () => {
    // Rows 34 to 44: the expense of row 40 is no part of the request, so row 42 deletes the last one that the request holds.
    const rows = between(36, 44), { twin: { state }, send, rows: recorded } = await replay("live-pending-changes", [10, 12, 34, 35, ...rows], rows);
    assert.deepEqual(state.approvals.map(({ status }) => status.state), ["WITHDRAWN_SUBMISSION"]);
    // The expense of row 40 is still there, so the week can be submitted again.
    assert.equal((await send(recorded[36])).status, 201);
    assert.deepEqual(state.approvals.map(({ status }) => status.state), ["WITHDRAWN_SUBMISSION", "PENDING"]);
});

test("the reply to an update of a time entry names the state of its approval request", async () => {
    // Rows 20, 28 and 32 update an entry while its request is pending, withdrawn and rejected. Row 33 reads it: null in all three fields.
    const rows = [20, 28, 32, 33];
    await replay("live-pending-changes", [10, 11, 13, 14, 18, 27, 29, 31, ...rows].sort((a, b) => a - b), rows);
});

test("the records of an item stand with the latest first, and those of one day by their IDs", async () => {
    // Row 28: one request with four entries and four expenses, two of them of one day.
    await replay("live-approval-order", [...between(10, 28)], [28]);
});

test("a resubmission finds only a pending request of its type, and gets Clockify's refusals", async () => {
    // Rows 128 to 130 follow two rejections and a withdrawal. Rows 146 and 147 name the caller, and not the person who made the request.
    await replay("live-approval-requests", [...between(0, 8), ...between(10, 12), 72, ...between(74, 88), 92, 93, ...between(97, 100), 118, 121, 122, ...between(128, 130), ...between(132, 155)],
        [...between(128, 130), ...between(133, 155)]);
});

test("a submission reads the period weekly, an empty one, null and none as WEEKLY, and the start as an instant with seconds and a zone", async () => {
    // Rows 10 to 29 name no type, 30 to 49 TIMESHEET and 50 to 69 EXPENSE. The week of the member has no records, and a form that Clockify reads gets that far.
    await replay("live-submission-forms", between(10, 69), between(10, 69));
    // The owner sends the same 60 bodies for the member and gets the same replies.
    const { twin } = await replay("live-person-submission-forms", between(10, 69), between(10, 69));
    // The first malformed start, the empty one and null, for each type: a refusal names the recording of its own operation.
    for (const row of [15, 19, 20, 35, 39, 40, 55, 59, 60]) assert.equal(twin.requests.at(row - 70).source, "spec/evidence/recordings/live-person-submission-forms.json#/rows/" + row);
});

test("a request keeps its order, takes later records behind it, and is withdrawn when its last record leaves the week", async () => {
    // Rows 10 to 26: four later entries and expenses that were not made in their order. Rows 27 to 41: an entry and an expense get another day of the week.
    // Rows 42 to 51: the only entry and the only expense go to another week. Rows 52 to 68: expenses leave and join a request for expenses.
    await replay("live-pending-records", between(10, 68), between(10, 68));
});

test("a second submission takes what its operation and its type say, and a resubmission finds no request for the other type", async () => {
    // Rows 69 to 76: everything after the expenses alone. Rows 77 to 94: one type after everything, with a new entry and a new expense, by the member and by
    // the owner. Rows 95 to 106: a resubmission of the other type. Rows 107 to 115: a type in the body.
    const rows = [...between(69, 110), 115];
    await replay("live-pending-records", [10, 11, ...rows], rows);
});

test("the list takes an empty status and column as none, and a submission and a resubmission check their values in Clockify's order", async () => {
    // Rows 116 to 122: starts with an offset. Rows 123 to 144: forms of the values, and two wrong ones together or for a caller without the right.
    // Row 128 has an unknown type and an unknown period, which Clockify checks in no fixed order.
    const rows = [...between(111, 114), ...between(116, 127), ...between(129, 144)];
    await replay("live-pending-records", [10, ...rows], rows);
});

test("the start of a submission names the week of its day in UTC", async () => {
    // A Saturday in UTC that is a Sunday in its own zone, and the reverse.
    await replay("live-submission-edges", between(10, 19), between(10, 19));
});

test("a wrong type gets one of the answers that Clockify gave to the same request", async () => {
    // The recordings repeat each request, and an unknown type gets one of two messages, or that of an unknown period beside it.
    for (const [name, first] of [["live-submission-edges", 20], ["live-type-in-body", 12], ["live-two-wrong-values", 12]]) {
        const { rows, send } = recordedSession(name), key = ({ role, request }) => JSON.stringify([role, request]), answers = Map.groupBy(rows.slice(first), key);
        for (const row of rows.slice(first)) {
            const { status, body } = await send(row), recorded = answers.get(key(row)).map(({ status: code, response }) => [code, response.code, response.message].join(" "));
            assert.ok(recorded.includes([status, body.code, body.message].join(" ")), [name, row.case, status, JSON.stringify(body)].join(" "));
        }
    }
    // The twin names the row that has the same type in the body. Row 25 has the other message for an unknown type, so row 53 stands for it.
    const { rows, send, twin } = recordedSession("live-type-in-body");
    for (const [index, cited = index] of [[14], [15], [16], [18], [21], [22], [23], [25, 53]]) {
        await send(rows[index]);
        assert.equal(twin.requests.at(-1).source, "spec/evidence/recordings/live-type-in-body.json#/rows/" + cited);
    }
});

test("a resubmission reads the start, the period and the type as Clockify does, and checks the role before the form of the start", async () => {
    // Rows 84 to 106 send each form for the caller's own week, where the right ones find no request. Rows 107 to 115 are for the week of the owner.
    await replay("live-pending-changes", between(84, 115), between(84, 115));
});

test("a request shows an entry from before the lock date as locked", async () => {
    // The entries of the week are older than the lock. One was written before the lock was set, so the entry itself does not say that it is locked.
    await replay("live-settings-lock", between(0, 218), [212, 213, 218]);
});

/** A twin without entries, and its pending requests: `[ID, person, first day, second of the last change, type]`. */
function seeded(...requests) {
    const twin = createClockifyEmulator({ plan: "ENTERPRISE", rateLimit: false, now: "2026-12-21T12:00:00Z" }), { state } = twin;
    const id = last => String(last).padStart(24, "0");
    state.entries.splice(0);
    state.approvals.splice(0, Infinity, ...requests.map(([last, person, day, second, type = "TIMESHEET"]) => ({ id: id(last), workspaceId: twin.workspaceId, type,
        dateRange: { start: day + "T00:00:00Z", end: new Date(Date.parse(day) + 604_799_000).toISOString().replace(".000Z", "Z") },
        owner: { userId: id(person), userName: "Person " + person, timeZone: "UTC", startOfWeek: "MONDAY" },
        status: { state: "PENDING", updatedBy: id(person), updatedByUserName: "Person " + person, updatedAt: "2026-12-21T10:00:" + second + "Z", note: "", currentApprovalLevel: 1 },
        creator: { userId: id(person), userName: "Person " + person, userEmail: "person@example.invalid" } })));
    const list = async (query = "", caller = twin) => {
        const response = await caller.fetch("/workspaces/" + twin.workspaceId + "/approval-requests" + query), reply = await response.json();
        return response.status === 200 ? reply.map(({ approvalRequest }) => Number(approvalRequest.id)) : [response.status, reply.parameter ?? reply.message];
    };
    return { twin, state, id, list };
}

test("the list sorts by a column or in a direction alone, and one person's requests by their weeks", async () => {
    // Rows 28 to 42: each column with each direction, and without one. The IDs of the people sort as Clockify's did: the administrator before the member.
    const { twin } = await replay("live-approval-order", between(10, 42), between(28, 42));
    assert.ok(twin.asRole("admin").userId < twin.asRole("member").userId);
});

test("the list sorts by each column, and equal rows keep the order of their IDs in both directions", async () => {
    // live-approval-requests.json rows 36 to 43. The first and the third request changed in the same second.
    const { list } = seeded([13, 7, "2026-12-07", "05.900"], [11, 9, "2026-12-14", "07"], [12, 8, "2026-12-14", "05.100"], [14, 8, "2026-11-30", "09"]);
    const sorted = (column, order) => list("?sort-column=" + column + "&sort-order=" + order);
    assert.deepEqual(await list(), [11, 12, 13, 14]);
    assert.deepEqual([await sorted("ID", "ASCENDING"), await sorted("ID", "DESCENDING")], [[11, 12, 13, 14], [14, 13, 12, 11]]);
    assert.deepEqual([await sorted("USER_ID", "ASCENDING"), await sorted("USER_ID", "DESCENDING")], [[13, 14, 12, 11], [11, 14, 12, 13]]);
    assert.deepEqual([await sorted("START", "ASCENDING"), await sorted("START", "DESCENDING")], [[14, 13, 11, 12], [11, 12, 13, 14]]);
    assert.deepEqual([await sorted("UPDATED_AT", "ASCENDING"), await sorted("UPDATED_AT", "DESCENDING")], [[12, 13, 11, 14], [14, 11, 12, 13]]);
    assert.deepEqual([await list("?page=2&page-size=3"), await list("?page=0&page-size=3")], [[14], [11, 12, 13]]);
});

test("without types the list leaves out the requests for expenses alone", async () => {
    // live-approval-requests.json row 105 lacks the pending requests of rows 88 and 99.
    const { list } = seeded([11, 7, "2026-12-07", "05", "TIMESHEET"], [12, 7, "2026-12-07", "05", "EXPENSE"], [13, 8, "2026-12-07", "05", "TIMESHEET_AND_EXPENSE"]);
    assert.deepEqual(await list(), [11, 13]);
    assert.deepEqual([await list("?types=TIMESHEET"), await list("?types=TIMESHEET_AND_EXPENSE")], [[11], [13]]);
    assert.deepEqual(await list("?types=EXPENSE"), [12]);
});

test("the list answers 501 with the parameter for each query that no recording shows", async () => {
    const { twin, list } = seeded([11, 7, "2026-12-07", "05"], [12, 8, "2026-12-07", "05"]);
    for (const [query, parameter] of [["types=TIMESHEET,ZZ", "query.types"], ["types=TIMESHEET&types=", "query.types"], ["sort-column=ID,START", "query.sort-column"],
        ["sort-column=ZZ&sort-order=ZZ", "query.sort-column"],
        ["page=-2", "query.page"], ["page-size=-1", "query.page-size"], ["status=ZZ&types=ZZ", "query.status"], ["user=1", "query.user"]]) {
        assert.deepEqual(await list("?" + query), [501, parameter], query);
    }
    twin.configure({ settings: { timeApprovalEnabled: false } });
    assert.deepEqual([await list(), await list("?status=ZZ")], [[403, "Access Denied"], [403, "Access Denied"]]);
});

test("an item reads a seeded value that equals the project's default as that default, and answers 501 for the expenses of a withdrawn approval", async () => {
    const { twin, state, id, list } = seeded([11, 7, "2026-12-07", "05", "TIMESHEET_AND_EXPENSE"]), userId = id(7), { workspaceId } = twin, [request] = state.approvals;
    const [project] = state.projects, [category] = state.expenseCategories, rates = amount => ({ hourlyRate: { amount, currency: "USD" }, costRate: { amount: 0, currency: "USD" } });
    const entry = (amount, more) => ({ id: id(21), userId, workspaceId, projectId: project.id, billable: true, type: "REGULAR", tagIds: [], customFieldValues: [], ...rates(amount),
        timeInterval: { start: "2026-12-08T09:00:00Z", end: "2026-12-08T09:15:00Z" }, ...more });
    const expense = (last, day) => ({ id: id(last), userId, workspaceId, date: day + "T00:00:00Z", projectId: project.id, categoryId: category.id, quantity: 1, total: 100, billable: true });
    const fill = (entries, expenses = []) => { state.entries.splice(0, Infinity, ...entries); state.expenses.splice(0, Infinity, ...expenses); };
    const field = { id: id(41), workspaceId, name: "Field", type: "TXT", entityType: "TIMEENTRY", status: "VISIBLE", projectDefaultValues: [{ projectId: project.id, value: "zz", status: "VISIBLE" }] };
    state.customFields.splice(0, Infinity, field);
    const sources = async value => {
        fill([entry(4000, { customFieldValues: [{ customFieldId: field.id, value }] })]);
        return (await (await twin.fetch("/workspaces/" + workspaceId + "/approval-requests")).json())[0].entries[0].customFieldValues.map(({ sourceType }) => sourceType);
    };
    assert.deepEqual([await sources("zz"), await sources("other"), await sources(null)], [["PROJECT"], ["TIMEENTRY"], ["WORKSPACE"]]);
    fill([], [expense(31, "2026-12-08")]);
    request.status.state = "WITHDRAWN_APPROVAL";
    assert.deepEqual(await list("?status=WITHDRAWN_APPROVAL"), [501, "seed.expenses"]);
});

test("a team manager sees the requests of the people that he manages, and not his own", async () => {
    const { twin, state, list } = seeded([11, 7, "2026-12-07", "05"], [12, 8, "2026-12-07", "05"], [13, 9, "2026-12-07", "05"]);
    const lead = twin.asRole("team_manager"), other = twin.asRole("project_manager"), person = state.users.find(({ id }) => id === lead.userId);
    // live-approval-requests.json row 18: his own pending request 16 is not in the list.
    state.approvals[0].owner.userId = lead.userId;
    person.roles = [{ role: "TEAM_MANAGER", entities: [{ id: state.approvals[1].owner.userId }] }];
    const manager = () => twin.asUser(lead.userId, { settings: twin.settings });
    assert.deepEqual(await list("", manager()), [12]);
    // Nobody but an administrator approves without the setting approvalRoles (role-access-matrix.json rows 1202 to 1209).
    assert.deepEqual(await list("", other), [403, "Access Denied"]);
    twin.settings.approvalSettings.approvalRoles = ["ADMIN", "PROJECT_MANAGER"];
    assert.deepEqual(await list("", manager()), [403, "Access Denied"]);
    assert.deepEqual(await list("", twin.asRole("project_manager")), [501, "settings.approvalSettings"]);
});

test("the twin answers 501 for a change of state that no recording shows", async () => {
    const { twin, state, id } = seeded([11, 7, "2026-12-07", "05"]), [row] = state.approvals;
    const change = async (from, body, caller = twin) => {
        row.status = { ...row.status, state: from };
        const response = await caller.fetch("/workspaces/" + twin.workspaceId + "/approval-requests/" + id(11), { method: "PATCH", body: JSON.stringify(body) });
        const reply = await response.json(), guessed = response.headers.get("X-Clockify-Emulator-Evidence") === "inferred";
        return response.status !== 200 ? [response.status, reply.parameter ?? reply.message] : guessed ? { guessed: reply.status.note } : reply.status.note;
    };
    for (const [from, to] of [["APPROVED", "APPROVED"], ["APPROVED", "REJECTED"], ["REJECTED", "APPROVED"], ["REJECTED", "WITHDRAWN_APPROVAL"],
        ["WITHDRAWN_SUBMISSION", "APPROVED"]]) {
        assert.deepEqual(await change(from, { state: to }), [501, "body.state"], from + " to " + to);
        // A measurement of a change from or to APPROVED would leave an approved request in the workspace.
        assert.equal(/ It cannot be measured: Clockify keeps an approved request for good/.test(twin.requests.at(-1).refusal.reason), from === "APPROVED" || to === "APPROVED", from + " to " + to);
    }
    // addon-tokens-approvals.json row 16 and reads-effect-e1-admin.json rows 109 and 119: the notes that Clockify keeps. live-submissions.json row 61: a rejection without one.
    assert.deepEqual([await change("PENDING", { state: "REJECTED", note: "No" }), await change("PENDING", { state: "REJECTED" })], ["No", null]);
    assert.deepEqual([await change("PENDING", { state: "APPROVED", note: "Yes" }), await change("APPROVED", { state: "WITHDRAWN_APPROVAL" })], ["", null]);
    // No recording has an empty note.
    assert.deepEqual([await change("PENDING", { state: "REJECTED", note: "" }), await change("PENDING", { state: "APPROVED", note: "" })], [{ guessed: "" }, { guessed: "" }]);
    // live-open-approved-week.json rows 60 and 61.
    assert.equal(await change("APPROVED", { state: "WITHDRAWN_APPROVAL", note: "Again" }), "Again");
    assert.deepEqual(await change("WITHDRAWN_APPROVAL", { state: "APPROVED" }), [400, "Can't update status from WITHDRAWN_APPROVAL to APPROVED."]);
    assert.deepEqual(await change("PENDING", { state: "REJECTED", note: 1 }), [501, "body.note"]);
    // role-access-matrix.json rows 581, 632, 1206 and 1209: a manager approves for the person, and withdraws the approval. No row rejects.
    const lead = twin.asRole("team_manager"), other = twin.asRole("project_manager"), manager = () => twin.asUser(lead.userId, { settings: twin.settings });
    state.users.find(user => user.id === lead.userId).roles = [{ role: "TEAM_MANAGER", entities: [{ id: row.owner.userId }] }];
    assert.deepEqual([await change("PENDING", { state: "APPROVED", note: "Yes" }, manager()), await change("APPROVED", { state: "WITHDRAWN_APPROVAL" }, manager())], ["", null]);
    assert.deepEqual(await change("PENDING", { state: "REJECTED" }, manager()), [501, "role"]);
    assert.deepEqual(await change("PENDING", { state: "APPROVED" }, other), [403, "Access Denied"]);
    twin.settings.approvalSettings.approvalRoles = ["ADMIN", "PROJECT_MANAGER"];
    assert.deepEqual(await change("PENDING", { state: "APPROVED" }, manager()), [403, "Access Denied"]);
    assert.deepEqual(await change("PENDING", { state: "APPROVED" }, twin.asRole("project_manager")), [501, "settings.approvalSettings"]);
});

test("the twin answers 501 for a submission that no recording shows", async () => {
    const { twin, state, id } = seeded(), base = "/workspaces/" + twin.workspaceId, day = "2026-12-08T09:00:00Z";
    const send = async (path, body, caller = twin) => {
        const response = await caller.fetch(base + "/approval-requests" + path, { method: "POST", body: JSON.stringify({ periodStart: "2026-12-07T00:00:00Z", ...body }) });
        const reply = await response.json();
        return response.status === 201 ? [reply.type, reply.status.state] : [response.status, reply.parameter ?? reply.message];
    };
    const entry = userId => ({ id: id(41), userId, workspaceId: twin.workspaceId, projectId: null, tagIds: [], timeInterval: { start: day, end: "2026-12-08T10:00:00Z" } });
    const expense = userId => ({ id: id(42), userId, workspaceId: twin.workspaceId, date: "2026-12-08T00:00:00Z", quantity: 1, total: 1 });
    for (const [body, parameter] of [[{ period: 7 }, "body.period"], [{ periodStart: 7 }, "body.periodStart"], [{ periodStart: "2026-12-07T00:00:00.1Z" }, "body.periodStart"], [{ periodStart: "", period: "ZZ" }, "body.periodStart"],
        [{ type: 7 }, "body.type"], [{ type: "timesheet", period: "ZZ" }, "body.type"]]) {
        assert.deepEqual(await send("", body), [501, parameter], JSON.stringify(body));
    }
    // A caller who may not submit for the person, with a wrong type: which refusal comes first is not recorded.
    assert.deepEqual(await send("/users/" + twin.userId, { type: "ZZ" }, twin.asRole("member")), [501, "body.type"]);
    state.entries.splice(0, Infinity, entry(twin.userId));
    state.expenses.splice(0, Infinity, expense(twin.userId));
    // Clockify takes null as the type in an empty week. No recording has it in a week with records.
    assert.deepEqual(await send("", { type: null }), [501, "body.type"]);
    assert.deepEqual(await send("", { period: "weekly", periodStart: "2026-12-09T12:00:00.000+01:00" }), ["TIMESHEET_AND_EXPENSE", "PENDING"]);
    assert.equal(state.approvals.pop().dateRange.start, "2026-12-07T00:00:00Z");
    const own = "/users/" + twin.userId, unknown = [501, "seed.approvals"];
    // With the caller's own ID in the path: a type in the body, and everything after a request for the expenses or for the time alone.
    assert.deepEqual(await send(own, { type: "EXPENSE" }), [501, "body.type"]);
    assert.deepEqual([await send("/EXPENSE"), await send(own)], [["EXPENSE", "PENDING"], unknown]);
    state.approvals.splice(0);
    assert.deepEqual([await send("/TIMESHEET"), await send(own)], [["TIMESHEET", "PENDING"], unknown]);
    state.approvals.splice(0);
    // One type after a request for everything, with the caller's own ID in the path.
    assert.deepEqual([await send(""), await send(own + "/TIMESHEET")], [["TIMESHEET_AND_EXPENSE", "PENDING"], unknown]);
    const [request] = state.approvals, reason = () => twin.requests.at(-1).refusal.reason;
    request.status = { ...request.status, state: "APPROVED" };
    for (const path of ["", "/TIMESHEET", own]) assert.deepEqual([await send(path), reason()], [unknown, "No recording submits a week that has an approved request."]);
    assert.equal(state.approvals.length, 1);
    // A request from before the person got another first day of the week.
    Object.assign(request, { status: { ...request.status, state: "PENDING" }, dateRange: { start: "2026-12-06T00:00:00Z", end: "2026-12-12T23:59:59Z" } });
    assert.deepEqual([await send(""), reason()], [unknown, "No recording submits a week that a request for another week overlaps."]);
    // The type for both in the path of the own submission, with a wrong value. A person whom the workspace does not have, alone and with a wrong value.
    assert.deepEqual(await send("/TIMESHEET_AND_EXPENSE", { period: "ZZ" }), [501, "path.type"]);
    assert.deepEqual([await send("/users/" + id(99)), await send("/users/" + id(99) + "/TIMESHEET", { period: "MONTHLY" }), await send("/users/" + id(99), { periodStart: "zz" })],
        [[400, "User doesn't belong to Workspace"], [501, "body.period"], [501, "body.periodStart"]]);
});

test("a request covers the month or the half month of its UTC date while the time has that approval period", async () => {
    // Row 37 is a request for a week from before the change, and rows 38 and 42 show that the change withdrew it. The rows before make the project and the entries.
    for (const name of ["live-approval-months", "live-approval-half-months"]) await replay(name, between(4, 96), between(37, 96));
});

test("time by the month beside expenses by the week, or both by the month, get every recorded answer", async () => {
    // The expenses of a week, an empty month, a second request and resubmissions; then each form of a request while both have the month.
    await replay("live-approval-months-more", between(10, 30), between(15, 30));
    await replay("live-approval-months-both", between(10, 32), between(15, 32));
});

test("what no recording shows of another approval period answers 501", async () => {
    const { twin, state } = seeded(), { workspaceId, userId } = twin, own = "/users/" + userId, unknown = [501, "settings.approvalSettings"], again = "/resubmit-entries-for-approval";
    const send = async (path, period = "MONTHLY", more = {}) => {
        const response = await twin.fetch("/workspaces/" + workspaceId + "/approval-requests" + path, { method: "POST", body: JSON.stringify({ periodStart: "2016-08-01T00:00:00Z", ...(period && { period }), ...more }) });
        const reply = await response.json();
        return response.ok ? [response.status, reply.type, reply.dateRange.end] : [response.status, reply.parameter ?? reply.message];
    };
    const work = async (day) => assert.equal((await twin.fetch("/workspaces/" + workspaceId + "/time-entries", { method: "POST", body: JSON.stringify({ start: day + "T08:00:00Z", end: day + "T09:00:00Z", projectId: state.projects[0].id }) })).status, 201);
    const periods = (time, expenses, approvalEnabled = true) => {
        twin.settings.approvalSettings.approvalPeriod = time;
        twin.settings.expenseApprovalSettings = { approvalEnabled, approvalPeriod: expenses, approvalRoles: ["ADMIN"] };
    };
    await work("2016-08-10");
    const changed = [400, "Approval period has changed, please update your app version."];
    periods("MONTHLY", "WEEKLY");
    assert.deepEqual([await send(""), await send("/TIMESHEET", ""), await send("/EXPENSE")], [changed, changed, changed]);
    // A third period, the own ID in the path, the type in the body, a type for another person's request, and the expenses of a week added to a request.
    for (const [path, period, more] of [["/TIMESHEET", "SEMI_MONTHLY"], [own], ["", "MONTHLY", { type: "TIMESHEET" }], [own + "/TIMESHEET"], [again, "WEEKLY", { type: "EXPENSE" }]]) {
        assert.deepEqual(await send(path, period, more), unknown, path + " " + period);
    }
    // A week without expenses.
    assert.deepEqual(await send("/EXPENSE", "WEEKLY"), [501, "body.periodStart"]);
    assert.deepEqual(await send("/TIMESHEET"), [201, "TIMESHEET", "2016-08-31T23:59:59Z"]);
    assert.deepEqual(await send("/TIMESHEET"), [400, "Period already submitted."]);
    await work("2016-08-11");
    assert.deepEqual(await send("/TIMESHEET"), [501, "seed.approvals"]);
    // Only the recording of the month has these.
    periods("SEMI_MONTHLY", "WEEKLY");
    assert.deepEqual([await send("/EXPENSE", "WEEKLY"), await send("/TIMESHEET", "SEMI_MONTHLY", { periodStart: "2016-07-01T00:00:00Z" })], [unknown, [501, "body.periodStart"]]);
    periods("MONTHLY", "MONTHLY");
    assert.deepEqual([await send(own), await send(again, "MONTHLY", { type: "TIMESHEET" })], [unknown, unknown]);
    assert.deepEqual([await send(""), await send("")], [[201, "TIMESHEET_AND_EXPENSE", "2016-08-31T23:59:59Z"], [501, "seed.approvals"]]);
    // The request without a type while one for the time and one for the expenses wait is recorded only by the week.
    const [request] = state.approvals.filter(({ status }) => status.state === "PENDING");
    request.type = "TIMESHEET";
    state.approvals.push({ ...request, id: "9".repeat(24), type: "EXPENSE" });
    assert.deepEqual(await send(""), [501, "seed.approvals"]);
    for (const [time, expenses, enabled] of [["WEEKLY", "MONTHLY"], ["SEMI_MONTHLY", "SEMI_MONTHLY"], ["MONTHLY", "WEEKLY", false], ["MONTHLY", "MONTHLY", false]]) {
        periods(time, expenses, enabled);
        assert.deepEqual(await send("/TIMESHEET", time), [501, "settings.expenseApprovalSettings"]);
    }
    assert.match(twin.requests.at(-1).refusal.reason, /could change what people have approved already/);
});

test("a second submission takes the new records that Clockify takes, or is refused as Clockify refuses it", async () => {
    // Everybody submits a week whose request waits: the member for himself, and the owner for the member. A list, and at the end the two reports, follow.
    // The replay knows the start of a recording to the second. In the reports of rows 41, 97 and 56 its clock is therefore one second behind.
    for (const [name, last, behind] of [["live-pending-one-type", 117, 41], ["live-submitted-again", 154, 97], ["live-submitted-unchanged", 123, 56]]) await replay(name, between(10, last), between(10, last).filter(index => index !== behind));
});

test("a second submission cites a row with the same call, the same type and the same answer, and else it is a 501", async () => {
    const { twin, state, id } = seeded(), base = "/workspaces/" + twin.workspaceId, member = twin.asRole("member"), everything = "TIMESHEET_AND_EXPENSE", both = ["entry", "expense"];
    const post = (caller, path, type) => caller.fetch(base + "/approval-requests" + path, { method: "POST", body: JSON.stringify({ periodStart: "2026-12-07T00:00:00Z", period: "WEEKLY", ...(type && { type }) }) });
    const add = (kind, n, userId) => kind === "entry" ?
        state.entries.push({ id: id(n), userId, workspaceId: twin.workspaceId, projectId: null, tagIds: [], timeInterval: { start: `2026-12-08T0${n % 10}:00:00Z`, end: `2026-12-08T0${n % 10}:30:00Z` } }) :
        state.expenses.push({ id: id(n), userId, workspaceId: twin.workspaceId, date: "2026-12-08T00:00:00Z", quantity: 1, total: 1 });
    const typeOfPath = path => /\/(TIMESHEET_AND_EXPENSE|TIMESHEET|EXPENSE)$/.exec(path)?.[1], unrecorded = {};
    const forms = [["", undefined], ["", "TIMESHEET"], ["", "EXPENSE"], ["/TIMESHEET", undefined], ["/EXPENSE", undefined], ["/" + everything, undefined]];
    for (const [who, caller, person, prefix] of [["own", member, member, ""], ["for the member", twin, member, "/users/" + member.userId], ["with the own ID", twin, twin, "/users/" + twin.userId]]) {
        for (const [path, inBody] of forms) for (const waiting of ["TIMESHEET", "EXPENSE", everything]) for (const added of [[], ["entry"], ["expense"], both]) {
            const type = inBody ?? typeOfPath(path) ?? everything, what = [who, inBody ? "body " + inBody : path || "no type", "after " + waiting].join(", ");
            // The other type alone makes a request of its own, and the path of the own submission takes no type for both.
            if (![type, waiting].includes(everything) && type !== waiting || !prefix && path.endsWith(everything)) continue;
            for (const table of [state.approvals, state.entries, state.expenses]) table.splice(0);
            both.forEach((kind, index) => [everything, ["TIMESHEET", "EXPENSE"][index]].includes(waiting) && add(kind, 41 + index, person.userId));
            assert.equal((await post(person, waiting === everything ? "" : "/" + waiting)).status, 201);
            added.forEach((kind, index) => add(kind, 43 + index, person.userId));
            const response = await post(caller, prefix + path, inBody), reply = await response.json(), { source } = twin.requests.at(-1);
            assert.equal(state.approvals.length, 1, what);
            if (response.status === 501) {
                (unrecorded[what] ??= []).push(added.join("+") || "nothing");
                continue;
            }
            const [file, index] = source.split("#/rows/"), row = JSON.parse(readFileSync(new URL("../../" + file, import.meta.url), "utf8")).rows[index], cited = row.request.path;
            assert.deepEqual([/\/users\//.test(cited), typeOfPath(cited), row.request.body.type, row.status, row.response.type ?? reply.type, row.response.message],
                [Boolean(prefix), typeOfPath(path), inBody, response.status, reply.type, reply.message], [what, added, source].join(" "));
        }
    }
    const open = Object.entries(unrecorded).map(([what, weeks]) => what + ": " + (weeks.length === 4 ? "any week" : weeks.join(", ")));
    // With the caller's own ID in the path, two calls are recorded, each sent twice with nothing new between them.
    assert.deepEqual(open.filter(line => line.startsWith("with the own ID") && !line.endsWith("any week")),
        ["with the own ID, no type, after TIMESHEET_AND_EXPENSE: entry, expense, entry+expense", "with the own ID, /TIMESHEET, after TIMESHEET: entry, expense, entry+expense"]);
    assert.deepEqual(open.filter(line => !line.startsWith("with the own ID")), ["own, body EXPENSE, after EXPENSE: entry, expense, entry+expense"]);
});

test("a request for one type takes records of the other one from a submission without a type, and then no recording decides about it", async () => {
    const { twin, state, id } = seeded(), base = "/workspaces/" + twin.workspaceId + "/approval-requests", member = twin.asRole("member"), { userId } = member, { workspaceId } = twin;
    const send = async (caller, method, path, body) => {
        const response = await caller.fetch(base + path, { method, body: JSON.stringify(body) }), reply = await response.json();
        return [response.status, reply.parameter ?? reply.type, reply.status?.state];
    };
    const week = { periodStart: "2026-12-07T00:00:00Z", period: "WEEKLY" };
    state.entries.push({ id: id(41), userId, workspaceId, projectId: null, tagIds: [], timeInterval: { start: "2026-12-08T09:00:00Z", end: "2026-12-08T10:00:00Z" } });
    state.expenses.push({ id: id(42), userId, workspaceId, date: "2026-12-08T00:00:00Z", quantity: 1, total: 1 });
    for (const type of ["TIMESHEET", "EXPENSE"]) {
        assert.deepEqual(await send(member, "POST", "/" + type, week), [201, type, "PENDING"]);
        assert.deepEqual(await send(twin, "POST", "/users/" + userId, week), [201, type, "PENDING"]);
        const path = "/" + state.approvals.at(-1).id;
        for (const decision of ["APPROVED", "REJECTED", "WITHDRAWN_APPROVAL"]) assert.deepEqual(await send(twin, "PATCH", path, { state: decision }), [501, "seed.approvals", undefined], type);
        assert.deepEqual(await send(member, "PATCH", path, { state: "WITHDRAWN_SUBMISSION" }), [200, type, "WITHDRAWN_SUBMISSION"]);
    }
});

test("the twin answers 501 for a resubmission that no recording shows", async () => {
    const { twin, state, id } = seeded([11, 7, "2026-12-07", "05"]), [row] = state.approvals, other = twin.asRole("member");
    row.owner.userId = twin.userId;
    const send = async (body, caller = twin, path = "") => {
        const response = await caller.fetch("/workspaces/" + twin.workspaceId + "/approval-requests" + path + "/resubmit-entries-for-approval",
            { method: "POST", body: JSON.stringify({ periodStart: "2026-12-07T00:00:00Z", type: "TIMESHEET", ...body }) }), reply = await response.json();
        return response.status === 200 ? reply.id : [response.status, reply.parameter ?? reply.message];
    };
    for (const [body, parameter] of [[{ type: 7 }, "body.type"], [{ type: "timesheet", periodStart: "zz" }, "body.type"], [{ period: "MONTHLY", periodStart: "zz" }, "body.period"],
        [{ period: 7 }, "body.period"], [{ periodStart: 7 }, "body.periodStart"], [{ periodStart: null, type: "ZZ" }, "body.periodStart"]]) {
        assert.deepEqual(await send(body), [501, parameter], JSON.stringify(body));
    }
    assert.equal(await send(), id(11));
    // For another person, only a week without a new expense is recorded after a request for the expenses.
    row.owner.userId = other.userId;
    row.type = "EXPENSE";
    assert.equal(await send({ type: "EXPENSE" }, twin, "/users/" + other.userId), id(11));
    state.expenses.push({ id: id(42), userId: other.userId, workspaceId: twin.workspaceId, date: "2026-12-08T00:00:00Z", quantity: 1, total: 1 });
    assert.deepEqual(await send({ type: "EXPENSE" }, twin, "/users/" + other.userId), [501, "seed.approvals"]);
    row.owner.userId = twin.userId;
    // An approved request, also one of the other type.
    row.type = "EXPENSE";
    row.status.state = "APPROVED";
    for (const type of ["EXPENSE", "TIMESHEET"]) assert.deepEqual(await send({ type }), [501, "seed.approvals"]);
    // Clockify's text of row 139 rules the third type out for another user. Whether the role comes before a wrong type is not recorded.
    assert.deepEqual(await send({ type: "TIMESHEET_AND_EXPENSE" }, twin, "/users/" + other.userId), [400, 'must match "TIMESHEET|EXPENSE"']);
    assert.deepEqual(await send({ type: "ZZ" }, other, "/users/" + twin.userId), [501, "body.type"]);
    // A person whom the workspace does not have, alone and with a wrong value.
    assert.deepEqual([await send({}, twin, "/users/" + id(99)), await send({ type: "ZZ" }, twin, "/users/" + id(99)), await send({ periodStart: "zz" }, twin, "/users/" + id(99))],
        [[400, "User doesn't belong to Workspace"], [501, "body.type"], [501, "body.periodStart"]]);
    twin.settings.approvalSettings.approvalPeriod = "MONTHLY";
    assert.deepEqual(await send(), [501, "settings.approvalSettings"]);
});

test("a submission takes the entries that have ended, and a running timer counts only for the week", async () => {
    const { state } = (await replay("live-running-in-request", between(10, 29), [12, 13, 15, 16, 17, ...between(19, 21), ...between(23, 25), ...between(27, 29)])).twin;
    assert.deepEqual([state.approvals.length, state.approvals[0].status.state], [1, "WITHDRAWN_SUBMISSION"]);
});

test("a record that is deleted or moved away leaves its request, a later one joins with the next submission, and with its last one a request is withdrawn", async () => {
    const checked = [13, 15, 16, 19, 20, 22, 24, 25, 28, 29, 31, 33, 34, 37, ...between(42, 51), 56, 58, 60, ...between(61, 65), 67, 68], fields = ["approvalStatus", "detailedApprovalStatus", "currentApprovalLevel"];
    const { rows, send } = await replay("live-moved-records", between(10, 56), checked), pick = body => fields.map(key => body[key]);
    // The two updates that move an entry, and what follows. Their replies show the state after the move.
    for (const index of between(57, 68)) {
        const row = rows[index], { status, body } = await send(row), what = row.case + " " + JSON.stringify(body);
        assert.equal(status, row.status, what);
        if ([57, 59].includes(index)) assert.deepEqual(pick(body), pick(row.response), what);
        if (checked.includes(index)) assert.deepEqual(comparable(body, row.response), comparable(row.response), what);
    }
});

test("the twin answers 501 for a write whose effect on an approval request no recording shows", async () => {
    const { twin, state, id, list } = seeded([11, 7, "2026-12-07", "05", "TIMESHEET_AND_EXPENSE"]), [request] = state.approvals, { workspaceId, userId } = twin, [project] = state.projects, [category] = state.expenseCategories;
    request.owner.userId = request.status.updatedBy = userId;
    const day = last => ({ start: "2026-12-" + last + "T09:00:00Z", end: "2026-12-" + last + "T10:00:00Z", projectId: project.id });
    const entry = (last, date) => ({ id: id(last), userId, workspaceId, projectId: project.id, taskId: null, description: "zz", billable: true, type: "REGULAR", tagIds: [], customFieldValues: [], isLocked: false,
        hourlyRate: { amount: 100, currency: "USD" }, costRate: { amount: 0, currency: "USD" }, timeInterval: { start: day(date).start, end: day(date).end } });
    state.customFields.splice(0);
    state.expenses.splice(0);
    state.entries.push(entry(22, "09"));
    const send = async (method, path, body) => {
        const response = await twin.fetch("/workspaces/" + workspaceId + path, { method, ...(body && { body: body instanceof globalThis.FormData ? body : JSON.stringify(body) }) });
        if (response.ok) return response.status;
        const reply = await response.json();
        return [response.status, reply.parameter ?? reply.message];
    };
    const unknown = [501, "seed.approvals"], expense = (date, more) => {
        const form = new globalThis.FormData();
        for (const [key, value] of Object.entries({ amount: 5, date: date + "T00:00:00Z", userId, categoryId: category.id, projectId: project.id, ...more })) form.set(key, String(value));
        return form;
    };
    // An expense of the request that another person gets.
    assert.deepEqual([await send("POST", "/expenses", expense("2026-12-09")), await send("POST", "/approval-requests", { periodStart: "2026-12-07T00:00:00Z" }), await list()], [201, 201, [11]]);
    assert.deepEqual(await send("PUT", "/expenses/" + state.expenses[0].id, expense("2026-12-09", { changeFields: "USER", userId: twin.asRole("member").userId })), unknown);
    // An approved week with an entry and an expense that were made after the submission.
    state.entries.push(entry(24, "07"));
    assert.deepEqual([await send("POST", "/expenses", expense("2026-12-10")), await send("PATCH", "/approval-requests/" + id(11), { state: "APPROVED" })], [201, 200]);
    const late = id(24), bill = state.expenses.at(-1).id, { timeInterval, description, billable } = state.entries[0];
    assert.deepEqual([await send("GET", "/time-entries/" + late), await send("DELETE", "/time-entries/" + late), await send("GET", "/expenses/" + bill), await send("DELETE", "/expenses/" + bill)], [200, unknown, 200, unknown]);
    assert.deepEqual([await send("POST", "/expenses", expense("2026-12-10")), await send("PUT", "/expenses/" + bill, expense("2026-12-10", { changeFields: "NOTES", notes: "zz" }))], [unknown, unknown]);
    // The owner's update of an approved entry is refused (role-access-matrix.json row 163).
    assert.deepEqual(await send("PUT", "/time-entries/" + id(22), { start: timeInterval.start, end: timeInterval.end, projectId: project.id, description, billable, tagIds: [] }), [403, "Can't edit approved time entry."]);
});

test("each change of a request of the seed replies with its type and its creator, as the list shows them", async () => {
    const { rows } = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/live-approval-requests.json", import.meta.url)));
    const keys = Object.keys(rows.find(row => row.method === "PATCH" && row.status === 200 && row.response.owner).response).toSorted();
    for (const [state, scenarios] of [["APPROVED"], ["REJECTED"], ["WITHDRAWN_SUBMISSION"], ["WITHDRAWN_APPROVAL", ["approved"]]]) {
        const twin = createClockifyEmulator({ rateLimit: false, scenarios }), path = "/workspaces/" + twin.workspaceId + "/approval-requests";
        const from = scenarios ? "APPROVED" : "PENDING", { id, owner } = twin.state.approvals.find(({ status }) => status.state === from);
        const list = async status => (await (await twin.fetch(path + "?status=" + status)).json()).map(item => item.approvalRequest).find(row => row.id === id);
        // Only the person takes a submission back.
        const caller = state === "WITHDRAWN_SUBMISSION" ? twin.asUser(owner.userId, { settings: twin.settings }) : twin;
        const { type, creator } = await list(from), response = await caller.fetch(path + "/" + id, { method: "PATCH", body: JSON.stringify({ state }) }), reply = await response.json();
        assert.equal(response.status, 200, state + " " + JSON.stringify(reply));
        assert.deepEqual([reply.type, reply.creator, reply.status.state], [type, creator, state]);
        assert.deepEqual(Object.keys(reply).toSorted(), keys, state);
    }
});

test("an expense whose day and whose instant lie in two weeks leaves a submission of expenses open", async () => {
    // 30 November and 7 December 2026 are Mondays. At midnight in UTC it is still Sunday in New York.
    const answers = async (timeZone, date, type = "EXPENSE") => {
        const twin = createClockifyEmulator({ rateLimit: false, timeZone }), path = "/workspaces/" + twin.workspaceId + "/approval-requests";
        const template = twin.state.expenses[0];
        twin.state.approvals.splice(0);
        twin.state.expenses.splice(0, Infinity, { ...template, userId: twin.userId, date });
        twin.state.entries.splice(0, Infinity, { ...twin.state.entries[0], userId: twin.userId, timeInterval: { start: "2026-12-01T15:00:00Z", end: "2026-12-01T16:00:00Z", duration: "PT1H" } });
        const response = await twin.fetch(path + "/" + type, { method: "POST", body: JSON.stringify({ periodStart: "2026-11-30T00:00:00Z", period: "WEEKLY" }) });
        const { reason } = await response.json();
        if (response.status === 501) assert.match(reason, /expense .* day/i);
        return response.status;
    };
    assert.equal(await answers("America/New_York", "2026-11-30T00:00:00Z"), 501);
    assert.equal(await answers("America/New_York", "2026-12-07T00:00:00Z"), 501);
    assert.equal(await answers("America/New_York", "2026-12-01T00:00:00Z"), 201);
    assert.equal(await answers("America/New_York", "2026-11-30T00:00:00Z", "TIMESHEET"), 201);
    for (const zone of ["UTC", "Europe/Belgrade"]) assert.equal(await answers(zone, "2026-11-30T00:00:00Z"), 201);
});

test("a start with milliseconds changes neither the whole seconds nor the zone offset of an entry", async () => {
    // Clockify cuts the duration of such an entry to whole seconds (live-update-part-of-a-second.json), and its detailed report keeps the offset
    // of the zone (live-same-second.json row 72).
    const twin = createClockifyEmulator({ rateLimit: false, timeZone: "America/New_York" }), root = "/workspaces/" + twin.workspaceId;
    const send = async (method, path, body) => {
        const reply = await twin.fetch(root + path, { method, ...(body && { body: JSON.stringify(body) }) }), data = await reply.json();
        assert.ok(reply.ok, JSON.stringify(data));
        return { data, evidence: reply.headers.get("X-Clockify-Emulator-Evidence") };
    };
    const end = "2026-12-08T17:49:00Z", { data: { id } } = await send("POST", "/time-entries", { description: "a", start: "2026-12-08T17:00:00Z", end });
    await send("PUT", "/time-entries/" + id, { description: "a", start: "2026-12-08T17:00:00.750Z", end });
    const [change] = (await send("GET", "/entities/created?type=TIME_ENTRY&start=2026-12-01T00:00:00Z&end=2026-12-17T00:00:00Z")).data;
    assert.equal(change.timeInterval.offsetStart, -18000);
    await send("POST", "/approval-requests", { periodStart: "2026-12-07T00:00:00Z", period: "WEEKLY" });
    const { data, evidence } = await send("GET", "/approval-requests?status=PENDING");
    const { entries, trackedTime, pendingTime } = data.find(item => item.entries.some(entry => entry.id === id));
    const { duration, offsetStart, offsetEnd } = entries.find(entry => entry.id === id).timeInterval;
    assert.deepEqual({ duration, offsetStart, offsetEnd }, { duration: "PT48M59S", offsetStart: -18000, offsetEnd: -18000 });
    // No recording has the sum of such entries.
    for (const total of [trackedTime, pendingTime]) assert.match(total, /^PT(\d+H)?(\d+M)?(\d+S)?$/);
    assert.equal(evidence, "inferred");
});
