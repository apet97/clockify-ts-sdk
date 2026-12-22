// What the reports say about approval requests. A time entry and an expense do not say it themselves: live-approved-records.json rows 8 to 11.
// recorded-reports.test.mjs compares the whole rows of the requests in live-submissions.json and live-approval-columns.json.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator } from "../index.mjs";

const id = (number) => number.toString(16).padStart(24, "0");
const workspaceId = id(1), person = id(2), project = id(100), category = id(101), decided = "2026-10-12T07:00:00Z";
const reports = { detailed: { detailedFilter: { page: 1, pageSize: 50 } }, summary: { summaryFilter: { groups: ["PROJECT"] } },
    weekly: { weeklyFilter: { group: "PROJECT", subgroup: "TIME" } }, "expenses/detailed": {} };
const request = (number, start, state, changes) => ({ id: id(number), workspaceId, type: "TIMESHEET_AND_EXPENSE", owner: { userId: person, userName: "Person 04" },
    dateRange: { start: start + "T00:00:00Z", end: new Date(Date.parse(start) + 7 * 86_400_000 - 1000).toISOString().replace(".000Z", "Z") },
    status: { state, updatedBy: person, updatedByUserName: "Person 04", updatedAt: decided, note: null, currentApprovalLevel: 1 }, ...changes });
const usd = (amount) => ({ amount, currency: "USD" });
const entry = (number, start, changes) => ({ id: id(number), userId: person, projectId: project, billable: true, type: "REGULAR", isLocked: false, hourlyRate: usd(1200), costRate: usd(0),
    timeInterval: { start: start + "T08:00:00Z", end: start + "T10:00:00Z" }, ...changes });
const expense = (number, date, changes) => ({ id: id(number), userId: person, date: date + "T00:00:00Z", projectId: project, categoryId: category, billable: true, quantity: 1, total: 500, locked: false, ...changes });

/** A twin whose owner has these entries, expenses and requests. */
function twin({ timeZone = "UTC", dateFormat = "DD/MM/YYYY", ...seed }) {
    const local = createClockifyEmulator({ userId: person, workspaceId, rateLimit: false, decisions: "model", now: "2026-12-16T12:00:00Z", seed: {
        users: [{ id: person, name: "Person 04", email: "person-04@example.invalid", status: "ACTIVE", settings: { timeZone, weekStart: "MONDAY", dateFormat },
            roles: [{ role: "WORKSPACE_OWN" }, { role: "WORKSPACE_ADMIN" }] }],
        projects: [{ id: project, name: "Support", public: true }], expenseCategories: [{ id: category, name: "Travel" }], ...seed } });
    const send = async (method, path, body) => {
        const reply = await local.fetch("/workspaces/" + workspaceId + path, { method, ...(body && { body: JSON.stringify(body) }) });
        return { status: reply.status, body: await reply.json() };
    };
    return { local, send, ask: (kind, body) => send("POST", "/reports/" + kind, { dateRangeStart: "2026-10-05T00:00:00.000Z", dateRangeEnd: "2026-10-11T23:59:59.999Z", timeZone: "UTC", ...reports[kind], ...body }) };
}
/** Seconds of time, or the amount of the expenses, that a report counts. */
const counted = { detailed: (body) => body.totals[0]?.totalTime ?? 0, summary: (body) => body.totals[0]?.totalTime ?? 0, weekly: (body) => body.totals[0]?.totalTime ?? 0,
    "expenses/detailed": (body) => body.totals.totalAmount ?? 0 };

test("an approved entry and an approved expense are in the reports as recorded, and their own records do not show the approval", async () => {
    const { rows } = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/live-approved-records.json", import.meta.url)));
    const days = ["2026-10-09", "2026-10-08", "2026-10-07", "2026-10-06", "2026-10-05"], numbers = rows[0].response.timeentries.map((row) => parseInt(row._id, 16));
    const { ask, send } = twin({ entries: numbers.map((number, index) => entry(number, days[index])), expenses: [expense(9, "2026-10-14")],
        approvals: [request(4, "2026-10-05", "APPROVED"), request(16, "2026-10-12", "APPROVED")] });
    // The recorder writes zeros for the digits of an approval time.
    const kept = (row, shown) => Object.fromEntries(Object.keys(shown).map((key) => [key, /^approval(Date|Time)$/.test(key) ? row[key].replace(/\d/g, "0") : row[key]]));
    for (const row of rows.slice(0, 8)) {
        const kind = row.path.split("/reports/")[1], list = kind === "detailed" ? "timeentries" : "expenses", { status, body } = await ask(kind, row.request.body);
        assert.equal(status, 200, row.case + ": " + body.message);
        assert.equal(body[list].length, row.response[list].length, row.case);
        assert.deepEqual(body[list].map((item, index) => kept(item, row.response[list][index])), row.response[list], row.case);
    }
    for (const index of [10, 11]) {
        const { path } = rows[index].request, { body } = await send("GET", path.replace("/workspaces/" + workspaceId, ""));
        assert.deepEqual(Object.fromEntries(Object.keys(rows[index].response).map((key) => [key, body[key]])), rows[index].response, rows[index].case);
    }
});

test("every report counts approved time and expenses with approvalState APPROVED, and the rest with UNAPPROVED", async () => {
    const seed = { entries: [entry(3, "2026-10-06")], expenses: [expense(9, "2026-10-06")] };
    for (const state of [undefined, "PENDING", "WITHDRAWN_SUBMISSION", "REJECTED", "APPROVED"]) {
        const { ask } = twin({ ...seed, approvals: state ? [request(4, "2026-10-05", state)] : [] });
        for (const [kind, count] of Object.entries(counted)) for (const approvalState of [undefined, "ALL", "APPROVED", "UNAPPROVED"]) {
            const { status, body } = await ask(kind, { approvalState }), label = [kind, state, approvalState].join(" ");
            const wanted = approvalState === "APPROVED" ? state === "APPROVED" : approvalState !== "UNAPPROVED" || state !== "APPROVED";
            assert.equal(status, 200, label + ": " + body.message);
            assert.equal(count(body), wanted ? (kind === "expenses/detailed" ? 500 : 7200) : 0, label);
        }
    }
});

test("a week that calls submit and approve is approved in the reports", async () => {
    const { local, ask, send } = twin({ expenses: [expense(9, "2026-10-06")] }), columns = async () => {
        const { body: { timeentries: [row] } } = await ask("detailed"), { body: { expenses: [cost] } } = await ask("expenses/detailed");
        return [row, cost].map((item) => [item.approvalStatus, item.approvalRequestId, item.currentApprovalLevel, item.approved_by, item.approvalDate, item.approvalTime, item.approvalSubmissionDate, item.approvalSubmissionTime]);
    };
    assert.equal((await send("POST", "/time-entries", { start: "2026-10-06T08:00:00Z", end: "2026-10-06T10:00:00Z", projectId: project, billable: true })).status, 201);
    const open = ["UNAPPROVED", null, null, "", null, null, undefined, undefined], instant = "2026-12-16T12:00:00Z";
    assert.deepEqual(await columns(), [open.with(3, undefined), open]);
    const { status, body: { id: made } } = await send("POST", "/approval-requests", { period: "WEEKLY", periodStart: "2026-10-05T00:00:00Z" });
    assert.equal(status, 201);
    assert.deepEqual(await columns(), [["UNAPPROVED", null, 1, "", null, null, "16/12/2026", "12:00:00"], ["UNAPPROVED", null, 1, "", null, null, instant, instant]]);
    assert.equal((await send("PATCH", "/approval-requests/" + made, { state: "APPROVED" })).status, 200);
    assert.deepEqual(await columns(), [["APPROVED", made, 1, "Person 04", "16/12/2026", "12:00:00", "16/12/2026", "12:00:00"], ["APPROVED", made, 1, "Person 04", "16/12/2026", instant, instant, instant]]);
    // An entry of another week is not in the request.
    assert.equal((await send("POST", "/time-entries", { start: "2026-10-13T08:00:00Z", end: "2026-10-13T10:00:00Z", projectId: project, billable: true })).status, 201);
    const { body } = await ask("detailed", { dateRangeEnd: "2026-10-18T23:59:59Z", approvalState: "UNAPPROVED" });
    assert.deepEqual(body.timeentries.map((row) => row.timeInterval.start), ["2026-10-13T08:00:00Z"]);
    await local.close();
});

test("a request holds the time or the expenses of its own type, and the last request of a week decides", async () => {
    const seed = { entries: [entry(3, "2026-10-06")], expenses: [expense(9, "2026-10-06")] }, statuses = async (approvals) => {
        const { ask } = twin({ ...seed, approvals }), [{ body: time }, { body: costs }] = [await ask("detailed"), await ask("expenses/detailed")];
        return [time.timeentries[0].approvalStatus, costs.expenses[0].approvalStatus];
    };
    // live-submissions.json rows 21, 22, 59 and 60: one request of each type for the same week, and new ones after both were withdrawn.
    assert.deepEqual(await statuses([request(4, "2026-10-05", "APPROVED", { type: "TIMESHEET" })]), ["APPROVED", "UNAPPROVED"]);
    assert.deepEqual(await statuses([request(4, "2026-10-05", "APPROVED", { type: "EXPENSE" })]), ["UNAPPROVED", "APPROVED"]);
    assert.deepEqual(await statuses([request(4, "2026-10-05", "WITHDRAWN_SUBMISSION"), request(5, "2026-10-05", "REJECTED")]), ["REJECTED", "REJECTED"]);
});

test("the dates of an approval are in the time zone and the formats of the report, and a decision keeps the time of the submission", async () => {
    // live-approval-columns.json rows 16 to 21 and 46 to 51: decided seven seconds after the submission, for a person in UTC and one in Belgrade.
    const { local, ask, send } = twin({ entries: [entry(3, "2026-10-06")] }), made = await send("POST", "/approval-requests", { period: "WEEKLY", periodStart: "2026-10-05T00:00:00Z" });
    await local.advance(7000);
    assert.equal((await send("PATCH", "/approval-requests/" + made.body.id, { state: "APPROVED" })).status, 200);
    const shown = async (changes) => {
        const { status, body } = await ask("detailed", changes), [row] = body.timeentries ?? [];
        assert.equal(status, 200, body.message);
        return [row.approvalSubmissionDate, row.approvalSubmissionTime, row.approvalDate, row.approvalTime];
    };
    assert.deepEqual(await shown(), ["16/12/2026", "12:00:00", "16/12/2026", "12:00:07"]);
    assert.deepEqual(await shown({ timeZone: "America/New_York" }), ["16/12/2026", "07:00:00", "16/12/2026", "07:00:07"]);
    assert.deepEqual(await shown({ dateFormat: "MM/DD/YYYY", timeFormat: "HOUR12" }), ["12/16/2026", "12:00:00 PM", "12/16/2026", "12:00:07 PM"]);
    await local.close();
    // The report of a person outside UTC, on both sides of midnight and noon.
    const other = twin({ timeZone: "Europe/Belgrade", entries: [entry(3, "2026-10-06")], expenses: [expense(9, "2026-10-06")], approvals: [request(4, "2026-10-05", "APPROVED", { status: { ...request(4, "2026-10-05", "APPROVED").status, updatedAt: "2026-10-12T23:05:00Z" } })] });
    for (const [timeZone, formats, date, time] of [["UTC", {}, "12/10/2026", "23:05:00"], ["Europe/Belgrade", {}, "13/10/2026", "01:05:00"], ["Etc/GMT-1", { timeFormat: "HOUR12" }, "13/10/2026", "12:05:00 AM"], ["UTC", { timeFormat: "HOUR12" }, "12/10/2026", "11:05:00 PM"]]) {
        const { body: { timeentries: [row] } } = await other.ask("detailed", { timeZone, ...formats });
        assert.deepEqual([row.approvalDate, row.approvalTime], [date, time], timeZone);
    }
    const { body: { expenses: [cost] } } = await other.ask("expenses/detailed", { timeZone: "Europe/Belgrade" });
    assert.deepEqual([cost.approvalDate, cost.approvalTime, cost.approvalSubmissionDate], ["13/10/2026", "2026-10-12T23:05:00Z", "2026-10-12T23:05:00Z"]);
    await other.local.close();
});

test("a record made after the submission or the decision is not in the request", async () => {
    const add = (start) => ({ start: start + "T08:00:00Z", end: start + "T10:00:00Z", projectId: project, billable: true });
    const statuses = async (ask) => (await ask("detailed")).body.timeentries.map((row) => [row.timeInterval.start.slice(8, 10), row.approvalStatus, row.currentApprovalLevel, Object.hasOwn(row, "approvalSubmissionDate")]);
    // live-approval-columns.json row 54: new entries in a week whose approval was withdrawn, and in a week that was rejected (addon-tokens-approvals.json row 149).
    for (const state of ["WITHDRAWN_APPROVAL", "REJECTED"]) {
        const { local, ask, send } = twin({ approvals: [request(4, "2026-10-05", state)] });
        assert.equal((await send("POST", "/time-entries", add("2026-10-06"))).status, 201);
        assert.deepEqual(await statuses(ask), [["06", "UNAPPROVED", null, false]], state);
        await local.close();
    }
    // live-approval-details.json rows 44 and 49: a resubmission for the time takes the record in, and all of them show its time.
    const period = { period: "WEEKLY", periodStart: "2026-10-05T00:00:00Z" }, { local, ask, send } = twin({ entries: [entry(3, "2026-10-06")] });
    const made = await send("POST", "/approval-requests", period), times = async () => (await ask("detailed")).body.timeentries.map((row) => row.approvalSubmissionTime);
    await local.advance(5000);
    assert.equal((await send("POST", "/time-entries", add("2026-10-07"))).status, 201);
    assert.deepEqual(await statuses(ask), [["07", "UNAPPROVED", null, false], ["06", "UNAPPROVED", 1, true]]);
    assert.deepEqual(await times(), [undefined, "12:00:00"]);
    assert.equal((await send("POST", "/approval-requests/resubmit-entries-for-approval", { ...period, type: "TIMESHEET" })).status, 200);
    assert.deepEqual(await statuses(ask), [["07", "UNAPPROVED", 1, true], ["06", "UNAPPROVED", 1, true]]);
    assert.deepEqual(await times(), ["12:00:05", "12:00:05"]);
    // Nobody can measure whether an approval takes in a record that no submission held: an approved request stays in the workspace for good.
    assert.equal((await send("POST", "/time-entries", add("2026-10-08"))).status, 201);
    assert.equal((await send("PATCH", "/approval-requests/" + made.body.id, { state: "APPROVED" })).status, 200);
    for (const kind of ["detailed", "summary", "weekly"]) {
        const { status, body } = await ask(kind);
        assert.equal(status, 501, kind);
        assert.match(body.message, /made after the submission/);
    }
    await local.close();
    // The clock of a twin stands still: the call comes in the second of the seeded submission.
    const pending = request(4, "2026-10-05", "PENDING"), seeded = twin({ entries: [entry(3, "2026-10-06")], approvals: [{ ...pending, status: { ...pending.status, updatedAt: "2026-12-16T12:00:00Z" } }] });
    assert.equal((await seeded.ask("detailed")).status, 200);
    assert.equal((await seeded.send("POST", "/time-entries", add("2026-10-07"))).status, 201);
    assert.deepEqual(await statuses(seeded.ask), [["07", "UNAPPROVED", null, false], ["06", "UNAPPROVED", 1, true]]);
    await seeded.local.close();
});

test("a resubmission for the time alone says nothing about the expenses of a request for everything", async () => {
    const period = { period: "WEEKLY", periodStart: "2026-10-05T00:00:00Z" }, seed = { entries: [entry(3, "2026-10-06")], expenses: [expense(9, "2026-10-06")] };
    const again = (send) => send("POST", "/approval-requests/resubmit-entries-for-approval", { ...period, type: "TIMESHEET" });
    // The only report after such a resubmission shows time entries: live-approval-details.json row 49.
    const { local, ask, send } = twin(seed);
    assert.equal((await send("POST", "/approval-requests", period)).status, 201);
    assert.equal((await ask("expenses/detailed")).body.expenses[0].approvalStatus, "UNAPPROVED");
    assert.equal((await again(send)).status, 200);
    assert.equal((await ask("detailed")).status, 200);
    const { status, body } = await ask("expenses/detailed");
    assert.equal(status, 501);
    assert.match(body.message, /resubmitted for its time alone/);
    await local.close();
    // Expenses with a request of their own are not concerned.
    const own = twin({ ...seed, approvals: ["TIMESHEET", "EXPENSE"].map((type, index) => request(4 + index, "2026-10-05", "PENDING", { type })) });
    assert.equal((await again(own.send)).status, 200);
    assert.equal((await own.ask("expenses/detailed")).body.expenses[0].approvalStatus, "UNAPPROVED");
    await own.local.close();
});

test("an approval that no recording shows is a reason and not a row", async () => {
    const entries = [entry(3, "2026-10-06")], expenses = [expense(9, "2026-10-06")], week = "2026-10-05", { status } = request(4, week, "APPROVED");
    const cases = [
        ["detailed", { entries, approvals: [request(4, week, "WITHDRAWN_APPROVAL")] }, {}, /before the approval was withdrawn/],
        ["expenses/detailed", { expenses, approvals: [request(4, week, "WITHDRAWN_APPROVAL")] }, {}, /before the approval was withdrawn/],
        ["detailed", { entries, approvals: [request(4, week, "APPROVED", { status: { state: "APPROVED" } })] }, {}, /updatedAt and status.updatedByUserName/],
        ["detailed", { entries, approvals: [request(4, week, "APPROVED", { status: { ...status, currentApprovalLevel: 2 } })] }, {}, /level 1/],
        ["detailed", { entries }, { dateFormat: "YYYY-MM-DD" }, /report field dateFormat/],
        ["expenses/detailed", { expenses }, { dateFormat: "MM/DD/YYYY" }, /report field dateFormat/],
        ["detailed", { entries, dateFormat: "YYYY-MM-DD", approvals: [request(4, week, "PENDING")] }, {}, /for a caller with dateFormat DD\/MM\/YYYY/],
        ...["detailed", "summary", "weekly"].flatMap((kind) => ["ALL", "APPROVED", "UNAPPROVED"].map((approvalState) =>
            [kind, { entries: [entry(3, "2026-10-06", { approved: true })] }, { approvalState }, /needs the approval request/])),
        ["expenses/detailed", { expenses: [expense(9, "2026-10-06", { approvalRequestId: id(4) })] }, {}, /needs the approval request/],
    ];
    for (const [kind, seed, changes, reason] of cases) {
        const { status: code, body } = await twin(seed).ask(kind, changes), label = kind + " " + JSON.stringify([seed, changes]);
        assert.deepEqual([code, body.code], [501, "emulator_unknown"], label);
        assert.match(body.message, reason, label);
    }
    // The sums need no column, and a format in the request replaces the one of the caller.
    const total = await twin({ entries, approvals: [request(4, week, "WITHDRAWN_APPROVAL")] }).ask("summary", { approvalState: "UNAPPROVED" });
    assert.equal(total.body.totals[0].totalTime, 7200);
    const { body } = await twin({ entries, dateFormat: "YYYY-MM-DD", approvals: [request(4, week, "PENDING")] }).ask("detailed", { dateFormat: "DD/MM/YYYY" });
    assert.equal(body.timeentries[0].approvalSubmissionDate, "12/10/2026");
});
