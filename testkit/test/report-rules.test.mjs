// The rules of the reports, one case for each: the recorded row behind every answer, what the twin refuses to guess, and the
// recorded bounds, pages and links that report-surface.test.mjs does not hold.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator } from "../emulator.mjs";

const read = (file) => JSON.parse(readFileSync(new URL("../../" + file, import.meta.url)));
const recording = (name) => read("spec/evidence/recordings/" + name + ".json").rows;
const hex = (number) => number.toString(16).padStart(24, "0");
const usd = (amount) => ({ amount, currency: "USD" });
const project = hex(1), category = hex(2), other = hex(3), local = createClockifyEmulator(), self = local.userId;
const week = { dateRangeStart: "2026-11-30T00:00:00.000Z", dateRangeEnd: "2026-12-06T23:59:59.999Z", timeZone: "UTC" };
const entry = (changes) => ({ id: hex(16), userId: self, description: "Work", projectId: project, taskId: null, tagIds: [], billable: true, type: "REGULAR", isLocked: false,
    hourlyRate: usd(7200), costRate: usd(0), timeInterval: { start: "2026-12-01T10:00:00Z", end: "2026-12-01T11:00:00Z", duration: "PT1H", timeZone: "UTC" }, ...changes });
const expense = (changes) => ({ id: hex(32), userId: self, date: "2026-12-01T00:00:00Z", projectId: project, categoryId: category, notes: "Taxi", billable: true, quantity: 1, total: 500, ...changes });
/** An approved whole day off, and a holiday of everyone, both on the day of the entry. */
const absence = (changes) => ({ id: hex(6), userId: self, status: { statusType: "APPROVED" }, timeOffPeriod: { period: { start: "2026-12-01T00:00:00Z", end: "2026-12-01T23:59:59Z" } }, ...changes });
const hoursOff = (start, end) => absence({ id: hex(7), timeUnit: "HOURS", timeOffPeriod: { period: { start, end } } });
const holiday = (changes) => ({ id: hex(8), name: "Holiday", everyoneIncludingNew: true, occursAnnually: false, datePeriod: { startDate: "2026-12-01", endDate: "2026-12-01" }, ...changes });
const clock = { timeZone: "UTC", weekStart: "MONDAY", dateFormat: "DD/MM/YYYY" };
const grants = { owner: ["WORKSPACE_OWN", "WORKSPACE_ADMIN"], admin: ["WORKSPACE_ADMIN"], team_manager: ["TEAM_MANAGER"], project_manager: ["PROJECT_MANAGER"], member: [],
    "team_manager+project_manager": ["TEAM_MANAGER", "PROJECT_MANAGER"] };

/** A twin whose caller has this role. `settings` changes the workspace, `seed` replaces tables. */
function twin({ role = "owner", settings = {}, decisions = "recorded", ...seed } = {}) {
    const people = [{ id: self, name: "Caller", email: "caller@example.invalid", status: "ACTIVE", settings: clock, roles: grants[role].map((name) => ({ role: name, entities: [] })) },
        { id: other, name: "Other", email: "other@example.invalid", status: "ACTIVE", settings: clock, roles: role === "owner" ? [] : grants.owner.map((name) => ({ role: name })) }];
    return createClockifyEmulator({ role, userId: self, decisions, rateLimit: false, settings: { ...local.settings, ...settings }, seed: {
        users: people, projects: [{ id: project, name: "Billing", public: true, clientId: null }], expenseCategories: [{ id: category, name: "Travel" }], ...seed } });
}
const filters = { detailed: { detailedFilter: { page: 1, pageSize: 50 } }, summary: { summaryFilter: { groups: ["PROJECT"] } },
    weekly: { weeklyFilter: { group: "USER", subgroup: "TIME" } }, attendance: { attendanceFilter: {} }, "expenses/detailed": {} };
const kinds = Object.keys(filters);
async function send(caller, method, path, body) {
    const response = await caller.fetch(path, { method, ...(body !== undefined && { body: JSON.stringify(body) }) }), text = await response.text();
    // An answer that rests on the rule for admins names its recorded row in httpSource.
    const { source, httpSource = source } = caller.requests?.at(-1) ?? {};
    return { status: response.status, body: text ? JSON.parse(text) : null, source: httpSource };
}
const ask = (caller, kind, changes) => send(caller, "POST", "/workspaces/" + caller.workspaceId + "/reports/" + kind,
    Array.isArray(changes) ? changes : { ...week, ...filters[kind], ...changes });
const share = (caller, verb = "", body, query = "") => send(caller, body ? (verb ? "PUT" : "POST") : "GET", "/workspaces/" + caller.workspaceId + "/shared-reports" + verb + query, body);

test("the first report of the default world answers: each of its entries has the rates of the workspace", async () => {
    const e = createClockifyEmulator(), range = { dateRangeStart: "2026-12-01T00:00:00Z", dateRangeEnd: "2026-12-31T23:59:59.999Z" };
    for (const [kind, filter] of [["detailed", { detailedFilter: { page: 1, pageSize: 50 } }], ["summary", { summaryFilter: { groups: ["PROJECT"] } }]]) {
        const response = await e.fetch(`/workspaces/${e.workspaceId}/reports/${kind}`, { method: "POST", body: JSON.stringify({ ...range, ...filter }) });
        assert.equal(response.status, 200, kind);
        const { totals: [total] } = await response.json();
        assert.deepEqual([total.entriesCount, total.totalTime, total.totalAmount], [2, 7200, 0], kind);
    }
});

test("every answer about a report cites a recorded row of the same operation with the same status", async () => {
    const files = new Map(), seen = new Set(), routes = new Map(read("spec/surface/operation-parity.json").operations.map((op) => [op.method + " " + op.path, op.sdk]));
    const check = ({ status, source }, method, path, label) => {
        if (status === 501) return;
        const [file, row] = (source ?? "").split(/#\/?rows\//);
        assert.ok(row, label + " answers " + status + " with the source " + source);
        if (!files.has(file)) files.set(file, read(file));
        const shown = files.get(file).rows[Number(row)];
        assert.deepEqual([routes.get(shown.method + " " + shown.path), shown.status], [routes.get(method + " " + path), status], label + " cites " + source);
        seen.add(label.split(" ")[0] + " " + status);
    };
    const wrong = [{}, { amountShown: "HIDE_AMOUNT" }, { amountShown: "EARNED" }, { amountShown: "COST" }, { amountShown: "ALL" }, { billable: "maybe" }, { dateRangeStart: null }, { dateRangeStart: "2026/12/01" }, { timeZone: "Mars" },
        { dateRangeStart: "2027-01-01T00:00:00.000Z" }, { weekStart: "NEVER" }, { users: { ids: [self], contains: "CONTAINS", status: "GONE" } }, { detailedFilter: null, summaryFilter: null, weeklyFilter: null, attendanceFilter: null },
        { detailedFilter: { sortColumn: "USER_DATE" }, attendanceFilter: { sortColumn: "GROUP" } }, { attendanceFilter: { workFilters: [{ value: "x" }] }, detailedFilter: { pageSize: 1001 } }];
    for (const role of Object.keys(grants)) {
        for (const settings of [{}, { onlyAdminsSeeBillableRates: false }, { isCostRateActive: false }, { adminOnlyPages: ["REPORTS"] }, { overtimeCalculationPeriod: "WEEKLY" }]) {
            const caller = twin({ role, settings });
            for (const kind of kinds) for (const changes of wrong) {
                check(await ask(caller, kind, changes), "POST", "/workspaces/{workspaceId}/reports/" + kind, kind + " as " + role + " with " + JSON.stringify({ settings, changes }));
            }
        }
        const shared = "/workspaces/{workspaceId}/shared-reports", saved = { name: "Saved", type: "SUMMARY", isPublic: true, filter: { ...week, ...filters.summary, exportType: "JSON_V1" } };
        for (const userId of [self, other]) {
            const caller = twin({ role, sharedReports: [{ id: hex(48), workspaceId: local.workspaceId, name: "Kept", isPublic: true, type: "SUMMARY", userId, filter: saved.filter }] });
            const at = "/workspaces/" + caller.workspaceId + "/shared-reports", label = " as " + role + ", author " + (userId === self ? "self" : "other");
            for (const query of ["", "?pageSize=0", "?sharedReportsFilter=x", "?sharedReportsFilter=ALL_ADMIN"]) check(await send(caller, "GET", at + query), "GET", shared, "list" + label + query);
            for (const changes of [{}, { name: "" }, { name: "Kept" }, { type: "X" }, { type: "ATTENDANCE" }, { filter: null }]) check(await send(caller, "POST", at, { ...saved, ...changes }), "POST", shared, "create" + label + JSON.stringify(changes));
            for (const id of [hex(48), hex(49)]) {
                check(await send(caller, "GET", "/shared-reports/" + id + "?exportType=JSON"), "GET", "/shared-reports/{sharedReportId}", "view" + label);
                for (const name of ["Next", ""]) check(await send(caller, "PUT", at + "/" + id, { ...saved, name }), "PUT", shared + "/{sharedReportId}", "update" + label);
                check(await send(caller, "DELETE", at + "/" + id), "DELETE", shared + "/{sharedReportId}", "delete" + label);
            }
        }
    }
    for (const kind of ["detailed", "summary", "weekly"]) for (const status of [200, 400, 403]) assert.ok(seen.has(kind + " " + status), kind + " " + status);
    for (const answer of ["attendance 403", "attendance 200", "expenses/detailed 200", "list 200", "create 200", "create 403", "view 200", "update 200", "delete 204", "delete 403"]) assert.ok(seen.has(answer), answer);
});

const locked = [[{ isLocked: true }, /is locked, and the lock date/], ...[{ approvalRequestId: hex(5) }, { approvalStatus: "APPROVED" }, { approved: true }].map((state) => [state, /needs the approval request/])];
const settled = [[{ locked: true }, /is locked, and the lock date/], ...[{ invoiced: true }, { invoiceId: hex(5) }].map((state) => [state, /is marked as invoiced;/]), [{ approvalRequestId: hex(5) }, /needs the approval request/]];
const only = (ids, contains = "CONTAINS") => ({ ids, contains, status: "ALL" });
const weekly = { overtimeCalculationPeriod: "WEEKLY" };
/** What no recording shows: the seed, the kind of report, the change of the request, and the reason. */
const unanswered = [
    ...locked.flatMap(([state, reason]) => ["detailed", "summary", "weekly"].flatMap((kind) => [undefined, "APPROVED", "UNAPPROVED", "ALL"].map((approvalState) =>
        [{ entries: [entry(state)] }, kind, { approvalState }, reason]))),
    ...settled.flatMap(([state, reason]) => [{}, { approvalState: "APPROVED" }, { invoicingState: "INVOICED" }, { invoicingState: "UNINVOICED" }].map((changes) =>
        [{ expenses: [expense(state)] }, "expenses/detailed", changes, reason])),
    ...kinds.flatMap((kind) => ["garbage", "2026-13-01T00:00:00Z", "2026-02-30T00:00:00Z", "2026-12-01T25:00:00Z"].flatMap((bound) => ["dateRangeStart", "dateRangeEnd"].map((key) =>
        [{}, kind, { [key]: bound }, new RegExp(key + " is not an instant")]))),
    ...kinds.flatMap((kind) => ["dateRangeStart", "dateRangeEnd"].map((key) => [{}, kind, { [key]: true }, new RegExp("No recording sends " + key + " as true or false")])),
    ...kinds.map((kind) => [{}, kind, [], /with a list as its body/]),
    ...["False", 0, 2, []].flatMap((billable) => [[{ entries: [entry()] }, "detailed", { billable }, /No recording sends (the text "False" for billable|billable as a (number|list))/],
        [{ expenses: [expense()] }, "expenses/detailed", { billable }, /billable as true or false/]]),
    ...["archived", "withoutDescription", "rounding"].map((key) => [{ entries: [entry()] }, "detailed", { [key]: 1 }, new RegExp("No recording sends " + key + " as a number")]),
    [{ entries: [entry()] }, "detailed", { description: 5 }, /description as text/],
    ...[0, -1, 1.5].flatMap((value) => ["page", "pageSize"].flatMap((key) => [[{}, "attendance", { attendanceFilter: { [key]: value } }, /page and pageSize of 1 or more/],
        [{}, "expenses/detailed", { [key]: value }, /page and pageSize of 1 or more/]])),
    [{}, "attendance", { attendanceFilter: { groups: "USER" } }, /as lists/],
    [{}, "attendance", { attendanceFilter: { workFilters: {} } }, /as lists/],
    [{}, "attendance", { attendanceFilter: { startFilters: [null] } }, /as lists/],
    ...["projects", "clients", "tasks", "users", "userGroups", "tags"].flatMap((name) => [undefined, "CONTAINS_ONLY"].map((contains) =>
        [{ entries: [entry()] }, "detailed", { [name]: { ids: [], contains } }, /empty list of ids/])),
    [{ expenses: [expense()] }, "expenses/detailed", { categories: { ids: [] } }, /empty list of ids/],
    [{ entries: [entry()] }, "detailed", { tags: { ...only([]), containedInTimeentry: "DOES_NOT_CONTAIN" } }, /empty list of tags/],
    [{ entries: [entry({ hourlyRate: null })] }, "weekly", { amountShown: "HIDE_AMOUNT" }, /needs an integer hourlyRate/],
    [{ entries: [entry({ costRate: null })] }, "weekly", { amountShown: "COST" }, /needs an integer costRate/],
    [{ entries: [entry({ costRate: null })] }, "detailed", { amountShown: "EARNED" }, /hourlyRate and costRate/],
    [{ role: "project_manager", settings: { onlyAdminsSeeAllTimeEntries: true }, expenses: [expense()] }, "expenses/detailed", {}, /only admins see all time entries/],
    [{ timeOffRequests: [hoursOff("2026-12-01T22:00:00Z", "2026-12-02T06:00:00Z")] }, "attendance", {}, /hours off over midnight, or on a day without work/],
    [{ timeOffRequests: [hoursOff("2026-12-05T08:00:00Z", "2026-12-05T10:00:00Z")] }, "attendance", {}, /hours off over midnight, or on a day without work/],
    [{ timeOffRequests: [absence({ timeUnit: "DAYS", timeOffPeriod: { period: { start: "2026-12-01T08:00:00Z", end: "2026-12-01T17:00:00Z" } } })] }, "attendance", {}, /runs from 00:00:00 to 23:59:59/],
    [{ timeOffRequests: [absence({ timeOffPeriod: undefined })] }, "attendance", {}, /needs timeOffPeriod\.period/],
    [{ timeOffRequests: [absence(), absence({ id: hex(9) })] }, "attendance", {}, /more than one whole day off on a day/],
    [{ timeOffRequests: [absence({ timeOffPeriod: { halfDay: true, period: { start: "2026-12-01T00:00:00Z", end: "2026-12-01T23:59:59Z" } } })], holidays: [holiday()] }, "attendance", {},
        /a holiday with half a day or hours off/],
    [{ holidays: [holiday({ occursAnnually: true, datePeriod: { startDate: "2027-12-01", endDate: "2027-12-01" } })] }, "attendance", {}, /yearly holiday before its first year/],
    [{ holidays: [holiday({ occursAnnually: true, datePeriod: { startDate: "2024-02-29", endDate: "2024-02-29" } })] }, "attendance",
        { dateRangeStart: "2026-02-23T00:00:00.000Z", dateRangeEnd: "2026-03-01T23:59:59.999Z" }, /29 February in a year without it/],
    [{ holidays: [holiday({ datePeriod: undefined })] }, "attendance", {}, /Holiday 0{23}8 needs a datePeriod/],
    [{ entries: [entry({ type: "TIME_OFF" })] }, "attendance", {}, /type TIME_OFF is recorded in attendance on a day with approved time off/],
    [{ settings: { overtimeCalculationPeriod: "MONTHLY" } }, "attendance", {}, /overtime by the day and by the week/],
    [{ settings: weekly }, "attendance", { attendanceFilter: { groups: ["USER", "WEEK", "DATE"] } }, /one or two different ones of USER, WEEK, DATE/],
    [{ settings: weekly }, "attendance", { attendanceFilter: { hasTimeOff: true } }, /sorts or filters grouped attendance/],
    [{ settings: weekly }, "attendance", { attendanceFilter: { sortColumn: "WORK" } }, /sorts or filters grouped attendance/],
    [{ settings: weekly, users: [{ id: self, name: "Caller", status: "ACTIVE", settings: { ...clock, dateFormat: "MM/DD/YYYY" }, roles: grants.owner.map((role) => ({ role })) }] }, "attendance", {}, /date format DD\/MM\/YYYY/],
    [{ role: "project_manager", settings: weekly, decisions: "model" }, "attendance", {}, /project manager's attendance report with settings\.overtimeCalculationPeriod/],
    // The limits of live-other-types.json rows 142 to 283: a number for a format or a locale, and "false" for a flag of an attendance report.
    ...["dateFormat", "timeFormat", "userLocale"].flatMap((key) => {
        const unnamed = new RegExp("name of a day, a week or a month with a number for " + key), entries = [entry()];
        return [...["summary", "weekly", "attendance"].map((kind) => [{ entries }, kind, { [key]: "MM/DD/YYYY" }, new RegExp("report field " + key + " with this value")]),
            ...["DATE", "WEEK", "MONTH"].map((group) => [{ entries }, "summary", { summaryFilter: { groups: ["PROJECT", group] }, [key]: 5 }, unnamed]),
            [{ entries }, "attendance", { attendanceFilter: { groups: ["DATE"] }, [key]: 5 }, unnamed], [{ entries, settings: weekly }, "attendance", { [key]: 5 }, unnamed]];
    }),
    [{ expenses: [expense()] }, "expenses/detailed", { userLocale: 5 }, /with a number for userLocale holds no expense/],
    ...["dateFormat", "timeFormat"].flatMap((key) => [5, "5"].map((value) => [{}, "expenses/detailed", { [key]: value }, new RegExp("report field " + key + " with this value")])),
    ...[{ entries: [entry({ projectId: null })] }, { entries: [entry()], projects: [{ id: project, name: "Billing", public: true, clientId: null, archived: true }] }].flatMap((seed) =>
        ["false", false].map((archived) => [seed, "attendance", { archived }, /archived false counts an entry without a project or of an archived one/])),
    [{ entries: [entry()] }, "attendance", { archived: true }, /filters an attendance report by archived/],
    [{ entries: [entry()] }, "attendance", { tags: { ids: [hex(7)], contains: "CONTAINS", status: "ALL", containedInTimeentry: "BANANA" } }, /containedInTimeentry is CONTAINS/],
    ...[{ attendanceFilter: { groups: ["USER"] } }, { users: only([other]) }, { userGroups: only([hex(7)]) }].map((changes) => [{ role: "project_manager" }, "attendance", changes, /project manager's attendance/]),
];
test("the refusal of the first attendance group names a group of the request before the other one", async () => {
    // Every recorded row with this text.
    for (const [name, ...rows] of [["report-surface-attendance-expenses-shared", 110], ["report-surface-edges", 132], ["live-attendance-groups", 17, 19, 20], ["live-settings-overtime", 29, 31]]) {
        const caller = twin({ settings: name === "live-settings-overtime" ? weekly : {} });
        for (const row of rows) {
            const { request, response } = recording(name)[row], { groups } = request.body.attendanceFilter;
            const { status, body } = await ask(caller, "attendance", { attendanceFilter: { groups } });
            assert.deepEqual([status, body.code, body.message], [400, response.code, response.message], name + " row " + row);
        }
    }
});

// live-settings-lock.json rows 219 to 222: only the start of a record counts, also for a record that the seed calls locked.
test("a record that starts before the lock date is locked in the detailed report and in the expense report", async () => {
    const settings = { lockTimeEntries: "2026-12-02T00:00:00Z" }, at = (start, end) => ({ timeInterval: { start, end, duration: "PT1H", timeZone: "UTC" } });
    const caller = twin({ settings, entries: [entry({ id: hex(61), isLocked: true, ...at("2026-12-01T23:30:00Z", "2026-12-02T00:30:00Z") }), entry({ id: hex(62), ...at("2026-12-02T00:00:00Z", "2026-12-02T01:00:00Z") })],
        expenses: [expense({ id: hex(63), date: "2026-12-01T00:00:00Z", locked: true }), expense({ id: hex(64), date: "2026-12-02T00:00:00Z" })] });
    const rows = (reply, key) => Object.fromEntries((reply.body[key] ?? assert.fail(reply.body.message)).map((row) => [row._id, row.isLocked]));
    assert.deepEqual(rows(await ask(caller, "detailed", {}), "timeentries"), { [hex(61)]: true, [hex(62)]: false });
    assert.deepEqual(rows(await ask(caller, "expenses/detailed", {}), "expenses"), { [hex(63)]: true, [hex(64)]: false });
    for (const [kind, seed] of [["detailed", { entries: [entry()] }], ["expenses/detailed", { expenses: [expense()] }]]) {
        const { status, body } = await ask(twin({ settings: { automaticLock: { changeDay: "MONDAY" } }, ...seed }), kind, {});
        assert.equal(status, 501);
        assert.match(body.message, /locks records automatically, and its settings hold no lock date/);
    }
});

test("a report that no recording covers answers 501 and names what is missing", async () => {
    for (const [seed, kind, changes, reason] of unanswered) {
        const label = kind + " " + JSON.stringify([changes, seed]), { status, body } = await ask(twin(seed), kind, changes);
        assert.deepEqual([status, body.code], [501, "emulator_unknown"], label);
        assert.match(body.message, reason, label);
    }
});

test("the settings that refuse a report refuse it for the recorded roles only", async () => {
    for (const amountShown of ["COST", "PROFIT", "EARNED"]) for (const kind of ["detailed", "summary"]) {
        // capabilities-sweep-cost-rates-off-20261214011217437.json rows 105 and 109.
        assert.equal((await ask(twin({ settings: { isCostRateActive: false } }), kind, { amountShown })).status, amountShown === "EARNED" ? 200 : 400);
    }
    for (const role of ["owner", "admin", "team_manager", "project_manager", "member"]) {
        // capabilities-sweep-member-reports-off-20261214040456452.json row 75.
        assert.equal((await ask(twin({ role, settings: { adminOnlyPages: ["REPORTS"] } }), "attendance")).status, role === "member" ? 403 : 200, role);
    }
});

test("a weekly report takes the ends around midnight that Clockify takes, and abstains between them and the refused ones", async () => {
    const midnight = (date, changes) => entry({ ...changes, timeInterval: { start: date + "T00:00:00Z", end: date + "T01:00:00Z", duration: "PT1H", timeZone: "UTC" } });
    const caller = twin({ entries: [entry(), midnight("2026-12-07", { id: hex(17) })] }), until = (dateRangeEnd) => ask(caller, "weekly", { dateRangeEnd });
    // live-report-ranges.json rows 8, 9 and 12, and the two ends of the calendar week.
    const dates = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"];
    for (const end of ["2026-12-06T23:59:00Z", "2026-12-06T23:59:59Z", "2026-12-06T23:59:59.999Z"]) {
        const { status, body } = await until(end);
        assert.deepEqual([status, body.totals?.[0].totalTime, body.totalsByDay?.map((cell) => cell.date)], [200, 3600, dates], end);
    }
    // Rows 10, 11, 13 and 14, and the 29 days of repeats-admin-reads.json.
    for (const end of ["2026-12-06T00:00:00Z", "2026-12-07T12:00:00Z", "2026-12-13T23:59:59.999Z", "2026-12-29T00:00:00Z"]) {
        assert.deepEqual(await until(end).then(({ status, body }) => [status, body.code, body.message]), [400, 501, "Please select date range of exactly 7 days for weekly report"], end);
    }
    for (const end of ["2026-12-06T00:00:01Z", "2026-12-06T23:58:59Z", "2026-12-07T00:00:02Z", "2026-12-07T11:59:59Z"]) {
        const { status, body } = await until(end);
        assert.equal(status, 501, end);
        assert.match(body.message, /23:59:00 of its seventh day to 00:00:01/);
    }
    // live-attendance-more.json row 61: the end is inclusive, and an entry at midnight of the eighth day adds that day to totalsByDay and to no group.
    const empty = twin({ entries: [entry()] });
    for (const end of ["2026-12-07T00:00:00Z", "2026-12-07T00:00:01Z"]) {
        const { totals: [{ totalTime }], totalsByDay, groupOne: [group] } = (await until(end)).body;
        assert.deepEqual([totalTime, totalsByDay.map((cell) => cell.date), totalsByDay.at(-1).duration], [7200, [...dates, "2026-12-07"], 3600], end);
        assert.deepEqual([group.duration, ...[group, ...group.children].map((item) => item.days.length)], [7200, 7, 7], end);
        assert.deepEqual((await ask(empty, "weekly", { dateRangeEnd: end })).body.totalsByDay.map((cell) => cell.date), dates, end);
    }
});

test("a weekly report without amounts still shows the owner what each day earned, and needs no cost rate for it", async () => {
    // capabilities-sweep-reference-reports-20261214002911512.json row 111.
    for (const costRate of [usd(4800), null]) for (const amountShown of ["HIDE_AMOUNT", "EARNED"]) {
        const { status, body } = await ask(twin({ entries: [entry({ costRate })] }), "weekly", { amountShown });
        assert.equal(status, 200, body.message);
        assert.deepEqual(body.totalsByDay[1], { date: "2026-12-01", duration: 3600, amount: 7200, amountByCurrency: [{ currency: "USD", amount: 7200 }] });
    }
});

test("a weekly group without a project has no name, colour or client", async () => {
    const [, , { response }] = recording("reads-uncalled-admin"), wanted = response.groupOne.find((group) => group._id === null);
    const caller = twin({ entries: [entry(), entry({ id: hex(17), projectId: null })] });
    const { body: { groupOne } } = await ask(caller, "weekly", { weeklyFilter: { group: "PROJECT", subgroup: "TIME" } });
    assert.deepEqual(Object.keys(groupOne.find((group) => group._id === null)).sort(), Object.keys(wanted).sort());
    const { body: { groupOne: [person] } } = await ask(caller, "weekly");
    assert.deepEqual(person.children.map((group) => [group._id, group.name]), [[project, "Billing"], [null, undefined]]);
});

/** The settings of the workspace whose links are recorded, with the overtime period that all but one of them show. */
const recordedCopy = { ...recording("live-settings-overtime")[51].response.workspaceSettings, overtimeCalculationPeriod: "DAILY" };
/** Whether the twin marks this answer as inferred. */
const inferred = async (caller, method, path, body) => (await caller.fetch(path, { method, ...(body && { body: JSON.stringify(body) }) })).headers.get("X-Clockify-Emulator-Evidence") === "inferred";

test("a detailed row lists the custom field values of its own entry, whatever fields the workspace has", async () => {
    // Row 70 has entries with nine values and entries with seven, which are older than two of the fields.
    const { timeentries } = recording("report-surface-attendance-expenses-shared")[70].response, [nine, seven] = [9, 7].map((count) => timeentries.find(({ customFields }) => customFields.length === count).customFields);
    const customFields = nine.map(({ customFieldId }, index) => ({ id: customFieldId, name: "Field " + index, type: "TXT", entityType: "TIMEENTRY", status: "VISIBLE", workspaceDefaultValue: "Later" }));
    const ofPeople = { ...customFields[0], id: hex(81), entityType: "USER" };
    const caller = twin({ customFields: [...customFields, ofPeople], entries: [entry({ customFieldValues: nine }), entry({ id: hex(17), customFieldValues: seven })] });
    const { body } = await ask(caller, "detailed");
    assert.deepEqual(new Map(body.timeentries.map((row) => [row._id, row.customFields])), new Map([[hex(16), nine], [hex(17), seven]]));
    assert.equal(await inferred(caller, "POST", "/workspaces/" + caller.workspaceId + "/reports/detailed", { ...week, ...filters.detailed }), false);

    // An entry without a value has no list. That is recorded in a workspace without a custom field, and inferred for one that has some.
    const [bare] = read("spec/evidence/cassettes/elevation/capabilities-sweep-baseline-20261213213822215.json").rows[86].response.timeentries;
    for (const fields of [[], customFields]) {
        const empty = twin({ customFields: fields, entries: [entry()] }), { body: { timeentries: [row] } } = await ask(empty, "detailed");
        assert.deepEqual(["customFields" in row, "userCustomFields" in row], ["customFields" in bare, "userCustomFields" in bare]);
        assert.equal(await inferred(empty, "POST", "/workspaces/" + empty.workspaceId + "/reports/detailed", { ...week, ...filters.detailed }), fields.length > 0);
    }
});

test("a report row shows the default that a field of people has, and nobody has recorded a person's own value there", async () => {
    // live-user-field-values.json rows 24, 25 and 38 to 45, which recorded-reports.test.mjs compares, and reads-uncalled-admin.json rows 4 and 5.
    const shift = { id: hex(81), name: "Shift", type: "TXT", entityType: "USER", status: "VISIBLE", workspaceDefaultValue: null }, own = (value) => [{ id: self, customFieldId: shift.id, value }];
    for (const [field, memberProfiles, shown] of [[{}, [], null], [{ workspaceDefaultValue: "Day" }, [], "Day"], [{ workspaceDefaultValue: "Day", status: "INACTIVE" }, [], "Day"], [{}, own(null), null],
        [{}, own("Night"), "seed.memberProfiles"], [{ workspaceDefaultValue: "Day" }, own("Night"), "seed.memberProfiles"], [{ workspaceDefaultValue: "Day" }, own(null), "seed.memberProfiles"],
        [{ type: "NUMBER", workspaceDefaultValue: 8 }, [], "seed.customFields"], [{ type: "NUMBER" }, [], null]]) {
        const caller = twin({ customFields: [{ ...shift, ...field }], memberProfiles, entries: [entry()], expenses: [expense()] }), refused = shown?.startsWith("seed.");
        for (const kind of ["detailed", "expenses/detailed"]) {
            const { status, body } = await ask(caller, kind);
            assert.deepEqual(refused ? [status, body.parameter] : [status, (body.timeentries ?? body.expenses)[0].userCustomFields], refused ? [501, shown] : [200, [{ customFieldId: shift.id, value: shown }]], kind);
            // Only a row needs the value: a report of somebody else, without one, has an answer.
            assert.equal((await ask(caller, kind, { users: { ids: [other], contains: "CONTAINS", status: "ALL" } })).status, 200, kind);
        }
        for (const kind of ["summary", "weekly"]) assert.equal((await ask(caller, kind)).status, 200, kind);
    }
});

test("a detailed report selects people by one text field of theirs, whose default counts as a value", async () => {
    // live-user-field-values.json rows 27 to 30.
    const shift = { id: hex(81), name: "Shift", type: "TXT", entityType: "USER", status: "VISIBLE", workspaceDefaultValue: "Day" }, filter = { id: shift.id, type: "TXT" };
    const found = async (item, { field = {}, kind = "detailed", ...seed } = {}) => {
        const { status, body } = await ask(twin({ customFields: [{ ...shift, ...field }], entries: [entry()], ...seed }), kind, { userCustomFields: item && [].concat(item) });
        return status === 200 ? body.timeentries.length : [status, body.parameter];
    };
    for (const [item, count] of [[null, 1], [{ ...filter, value: "Day" }, 1], [{ ...filter, value: "Night" }, 0], [{ ...filter, isEmpty: true }, 0], [{ ...filter, isEmpty: false }, 1]]) assert.equal(await found(item), count, JSON.stringify(item));
    const day = { ...filter, value: "Day" }, refused = [501, "body.userCustomFields"];
    for (const item of [[day, day], { id: shift.id, value: "Day" }, { ...filter, type: "NUMBER", value: 8 }, { ...filter, value: 8 }, { ...day, isEmpty: true }, filter, { ...day, id: hex(82) }, { ...day, numberCondition: "EQUAL" }]) {
        assert.deepEqual(await found(item), refused, JSON.stringify(item));
    }
    for (const field of [{ status: "INVISIBLE" }, { status: "INACTIVE" }, { entityType: "TIMEENTRY" }, { type: "LINK" }, { workspaceDefaultValue: null }]) assert.deepEqual(await found(day, { field }), refused, JSON.stringify(field));
    assert.deepEqual(await found(day, { memberProfiles: [{ id: other, customFieldId: shift.id, value: "Night" }] }), [501, "seed.memberProfiles"]);
    for (const kind of ["summary", "weekly"]) assert.deepEqual(await found(day, { kind }), refused, kind);
});

test("a shared report keeps the people of its filter in Clockify's order of a set, and its link shows their entries only", async () => {
    // live-user-field-values.json row 15, whose order recorded-reports.test.mjs compares. The order of the request does not count.
    const filter = { ...week, exportType: "JSON", detailedFilter: { page: 1, pageSize: 50 } }, of = (ids) => ({ contains: "CONTAINS", ids, status: "ALL" });
    const caller = twin({ entries: [entry(), entry({ id: hex(17), userId: other })] }), kept = [];
    for (const [index, ids] of [[self, other], [other, self]].entries()) {
        const { status, body } = await share(caller, "", { name: "People " + index, type: "DETAILED", filter: { ...filter, users: of(ids) } });
        assert.equal(status, 200, JSON.stringify(body));
        kept.push(body.filter.users);
    }
    assert.deepEqual(kept[0], kept[1]);
    assert.deepEqual({ ...kept[0], ids: kept[0].ids.toSorted() }, of([self, other].toSorted()));
    const own = await share(caller, "", { name: "Own", type: "DETAILED", filter: { ...filter, users: of([other]) } }), { body } = await send(caller, "GET", "/shared-reports/" + own.body.id);
    assert.deepEqual([body.timeentries.map(({ userId }) => userId), body.filters.filter.users], [[other], of([other])]);
    // Only the three keys together are recorded.
    for (const [key, short] of [["users", { ids: [other] }], ["users", { ids: [other], contains: "CONTAINS" }], ["users", of([8])], ["projects", { ids: [project], status: "ALL" }]]) {
        const { status, body: { parameter } } = await share(caller, "", { name: "Short", type: "DETAILED", filter: { ...filter, [key]: short } });
        assert.deepEqual([status, parameter], [501, "body.filter." + key]);
    }
    // No recording has two projects: their order is that of the people.
    for (const [key, ids, evidence] of [["users", [self, other], null], ["projects", [project], null], ["projects", [project, hex(5)], "inferred"]]) {
        const reply = await caller.fetch("/workspaces/" + caller.workspaceId + "/shared-reports", { method: "POST", body: JSON.stringify({ name: "Filter by " + ids.length + " " + key, type: "DETAILED", filter: { ...filter, [key]: of(ids) } }) });
        assert.deepEqual([reply.status, reply.headers.get("X-Clockify-Emulator-Evidence")], [200, evidence], key + " " + ids.length);
    }
});

test("only administrators see the column BILLABLE of the expense report while only they change it", async () => {
    // live-settings-billable-expense.json row 22 is the owner's report and row 24 the member's. recorded-reports.test.mjs compares both.
    const columns = async (role) => (await ask(twin({ role, settings: { onlyAdminsCanChangeBillableStatus: true }, expenses: [expense()] }), "expenses/detailed")).body;
    for (const [role, row] of [["owner", 22], ["member", 24]]) {
        assert.deepEqual((await columns(role)).exportFields.toSorted(), recording("live-settings-billable-expense")[row].response.exportFields.toSorted(), role);
    }
    for (const role of ["team_manager", "project_manager"]) assert.equal((await columns(role)).parameter, "settings.onlyAdminsCanChangeBillableStatus", role);
});

test("a weekly report reads the date of each entry once", async (t) => {
    const entries = Array.from({ length: 60 }, (_, index) => entry({ id: hex(100 + index) })), caller = twin({ entries });
    const { DateTimeFormat } = Intl;
    let made = 0;
    t.after(() => { Intl.DateTimeFormat = DateTimeFormat; });
    Intl.DateTimeFormat = function counted(...options) {
        made++;
        return new DateTimeFormat(...options);
    };
    assert.equal((await ask(caller, "weekly")).body.totals[0].entriesCount, 60);
    assert.ok(made < 2 * entries.length, made + " time zone readings for " + entries.length + " entries");
});

test("a group of a summary names no project, client or task that its latest entry lacks", async () => {
    // live-settings-no-project.json rows 40 to 42: an entry with a project that has no client, and a later one without a project.
    const task = hex(5), later = { start: "2026-12-02T10:00:00Z", end: "2026-12-02T11:00:00Z", duration: "PT1H", timeZone: "UTC" };
    const caller = twin({ tasks: [{ id: task, name: "Review", projectId: project, status: "ACTIVE" }], entries: [entry({ taskId: task }), entry({ id: hex(17), projectId: null, timeInterval: later })] });
    const keys = ["_id", "name", "nameLowerCase", "clientName", "projectName", "projectColor", "color"], grey = "#C6D2D9";
    const shown = (group) => ({ ...Object.fromEntries(keys.filter((key) => key in group).map((key) => [key, group[key]])), ...(group.children && { children: group.children.map(shown) }) });
    const groups = async (...names) => (await ask(caller, "summary", { summaryFilter: { groups: names } })).body.groupOne.map(shown);
    const [billing, none] = await groups("PROJECT"), { color } = billing;
    assert.deepEqual([billing, none], [{ _id: project, name: "Billing", nameLowerCase: "billing", clientName: "", color }, { _id: null, nameLowerCase: "", color: grey }]);
    assert.deepEqual(await groups("CLIENT", "PROJECT"), [{ _id: "", color: grey, children: [{ ...billing, clientName: null }, { ...none, clientName: null }] }]);
    const [withTask, withoutTask] = await groups("PROJECT", "TASK"), [review] = withTask.children;
    assert.deepEqual([withTask, withoutTask], [{ ...billing, children: [{ _id: task, name: "Review", nameLowerCase: "review", projectName: "Billing", projectColor: color, clientName: "", color: review.color }] },
        { ...none, children: [none] }]);
});

test("the group without a client has an empty name when all its entries have a project", async () => {
    const at = (day, hour) => ({ start: `2026-12-0${day}T0${hour}:00:00Z`, end: `2026-12-0${day}T0${hour + 1}:00:00Z`, duration: "PT1H", timeZone: "UTC" }), client = hex(9), own = hex(4);
    const summary = async (entries, filter) => {
        const caller = twin({ clients: [{ id: client, name: "Acme" }], projects: [{ id: project, name: "Billing", public: true, clientId: null }, { id: own, name: "Site", public: true, clientId: client }], entries });
        const response = await caller.fetch("/workspaces/" + caller.workspaceId + "/reports/summary", { method: "POST", body: JSON.stringify({ ...week, ...filter }) });
        assert.equal(response.status, 200);
        return { groups: (await response.json()).groupOne, evidence: response.headers.get("X-Clockify-Emulator-Evidence") };
    };
    const shown = (groups) => groups.map(({ _id, name, nameLowerCase, color, children }) => _id ? "with a client" : { _id, name, nameLowerCase, color, children: children?.map((child) => child.clientName) });
    for (const row of [15, 16, 19, 20]) {
        const { request: { body: { summaryFilter, sortOrder } }, response } = recording("live-group-without-client")[row];
        const { groups, evidence } = await summary([entry(), entry({ id: hex(17), projectId: own, timeInterval: at(1, 8) })], { summaryFilter, sortOrder });
        assert.deepEqual([shown(groups), evidence], [shown(response.groupOne), null], "row " + row);
    }
    // live-settings-no-project.json row 41 has the later entry without a project. The other order is not recorded.
    for (const [timeInterval, evidence] of [[at(2, 8), null], [at(1, 8), "inferred"]]) {
        assert.equal((await summary([entry(), entry({ id: hex(17), projectId: null, timeInterval })], { summaryFilter: { groups: ["CLIENT", "PROJECT"] } })).evidence, evidence, timeInterval.start);
    }
});

test("a report counts the full seconds of an entry with a part of a second, and its row writes the part without the zeros at its end", async () => {
    const rows = recording("live-same-second");
    const reportOf = async (kind, timeInterval, body, rate = 1200) => {
        const caller = twin({ entries: [entry({ timeInterval, hourlyRate: usd(rate) })] });
        const response = await caller.fetch("/workspaces/" + caller.workspaceId + "/reports/" + kind, { method: "POST", body: JSON.stringify(body) });
        assert.equal(response.status, 200, kind);
        return { reply: await response.json(), evidence: response.headers.get("X-Clockify-Emulator-Evidence") };
    };
    const shown = ({ totals: [{ totalTime, totalAmount }], timeentries: [{ timeInterval, amount, earnedAmount }] }) => ({ totalTime, totalAmount, timeInterval, amount, earnedAmount });
    // Each recorded report has one entry, which the row before it reads. Only the report shows the rate of a member's entry.
    const reports = rows.flatMap(({ path, request, response }, index) => path.endsWith("/reports/detailed") ? [[index, rows[index - 1].response.timeInterval, { ...request.body, users: undefined }, response]] : []);
    assert.equal(reports.filter(([, , , { timeentries: [row] }]) => /\.\d+Z$/.test(row.timeInterval.start)).length, 7);
    for (const [index, stored, body, recorded] of reports) {
        const { reply, evidence } = await reportOf("detailed", stored, body, recorded.timeentries[0].earnedRate);
        assert.deepEqual([shown(reply), evidence], [shown(recorded), null], "row " + index);
    }
    // No recording shows such an entry in another time zone or in another report.
    const [, stored, body] = reports.find(([index]) => index === 92), monday = { dateRangeStart: "2015-12-21T00:00:00.000Z", dateRangeEnd: "2015-12-27T23:59:59.999Z", timeZone: "UTC" };
    const { reply: { timeentries: [{ timeInterval: { start, end } }] }, evidence } = await reportOf("detailed", stored, { ...body, timeZone: "Europe/Belgrade" });
    assert.deepEqual([start, end, evidence], ["2015-12-21T09:00:00.75+01:00", "2015-12-21T09:59:59.75+01:00", "inferred"]);
    for (const kind of ["summary", "weekly", "attendance"]) {
        const { reply: { totals }, evidence: mark } = await reportOf(kind, stored, { ...monday, ...filters[kind] });
        assert.deepEqual([kind === "attendance" ? totals.totalDuration : totals[0].totalTime, mark], [3599, "inferred"], kind);
    }
});

test("a detailed report gives its first page for a page of 0 or -1, and all its entries for a page size of 0", async () => {
    const rows = recording("reports"), ids = ({ timeentries }) => timeentries.map((row) => row._id);
    const seeded = rows[33].response.timeentries.map(({ _id: id, timeInterval: { start, end } }) => entry({ id, timeInterval: { start, end, timeZone: "UTC" } }));
    for (const index of [33, 35, 36, 37, 38, 39, 40, 43, 44]) {
        const { request: { body: { dateRangeStart, dateRangeEnd, detailedFilter } }, response } = rows[index];
        const { status, body } = await ask(twin({ entries: seeded }), "detailed", { dateRangeStart, dateRangeEnd, detailedFilter });
        assert.equal(status, 200, body.message);
        assert.deepEqual([ids(body), body.totals[0].entriesCount], [ids(response), 8], "row " + index);
    }
    // The recorded report has 8 entries, so it does not show how many a page size of 0 gives of a longer one.
    const many = Array.from({ length: 51 }, (_, index) => entry({ id: hex(100 + index) }));
    for (const [detailedFilter, entries] of [[{ pageSize: 0 }, many], [{ page: 2, pageSize: 0 }, seeded], [{ pageSize: -1 }, seeded], [{ page: -2 }, seeded], [{ page: 0.5 }, seeded]]) {
        const { status, body } = await ask(twin({ entries }), "detailed", { detailedFilter });
        assert.deepEqual([status, body.code], [501, "emulator_unknown"], JSON.stringify(detailedFilter));
    }
    assert.equal((await ask(twin({ entries: many.slice(1) }), "detailed", { detailedFilter: { pageSize: 0 } })).body.timeentries.length, 50);
});

test("an empty list of amounts shows no amounts, as HIDE_AMOUNT does", async () => {
    // live-null-fields.json rows 153, 185 and 218.
    const caller = twin({ entries: [entry()] }), none = { totalBillableTime: 0, amounts: [], totalAmount: 0, totalAmountByCurrency: {} };
    for (const kind of ["detailed", "summary", "weekly"]) {
        const { status, body } = await ask(caller, kind, { amounts: [] });
        assert.equal(status, 200, body.message);
        assert.deepEqual(Object.fromEntries(Object.keys(none).map((key) => [key, body.totals[0][key]])), none, kind);
        assert.deepEqual(body, (await ask(caller, kind, { amountShown: "HIDE_AMOUNT" })).body, kind);
    }
    const { groupOne: [person], totalsByDay } = (await ask(caller, "weekly", { amounts: [] })).body;
    assert.deepEqual([person.amounts, person.amount, totalsByDay[1].amount], [[], 7200, 7200]);
    const refused = await ask(twin({ role: "member", settings: { onlyAdminsSeeBillableRates: true }, entries: [entry()] }), "summary", { amounts: [] });
    assert.equal(refused.status, 501);
    assert.match(refused.body.message, /empty list of amounts/);
});

test("a description of spaces and an empty list of custom fields filter nothing", async () => {
    // live-empty-texts.json rows 185 and 186, live-null-fields.json rows 154, 155, 186, 187, 219, 220 and 249.
    const caller = twin({ entries: [entry(), entry({ id: hex(17), description: "" })] }), blank = { description: "  " };
    for (const [kind, ...list] of [["detailed", blank, { customFields: [] }, { userCustomFields: [] }], ["summary", blank, { customFields: [] }, { userCustomFields: [] }],
        ["weekly", { customFields: [] }, { userCustomFields: [] }], ["attendance", { customFields: [] }]]) for (const changes of list) {
        const { status, body } = await ask(caller, kind, changes), label = kind + " " + JSON.stringify(changes);
        assert.equal(status, 200, label + " " + body.message);
        assert.deepEqual(body, (await ask(caller, kind)).body, label);
    }
    for (const [kind, changes] of [["detailed", { description: "work " }], ["summary", { description: " work" }], ["expenses/detailed", { note: " " }]]) {
        const { status, body } = await ask(caller, kind, changes);
        assert.equal(status, 501, kind);
        assert.match(body.message, /starts or ends with a space/);
    }
});

test("an entry that an invoice holds keeps that invoice in the report after it is marked as invoiced once more", async () => {
    // live-invoiced-cases.json rows 40 to 43.
    const caller = twin({ entries: [entry({ invoiced: true })], invoices: [{ id: hex(9), number: "INV-1", items: [{ timeEntryIds: [hex(16)] }] }] });
    const { status, body } = await ask(caller, "detailed");
    assert.equal(status, 200, body.message);
    assert.deepEqual(body.timeentries[0].invoicingInfo, { invoiceId: hex(9), invoiceNumber: "INV-1", manuallyInvoiced: false });
});

test("an entry that starts exactly on a bound is in the report", async () => {
    const rows = recording("reports"), made = rows.slice(5, 14).map(({ response }) => response), rate = new Map(rows.slice(1, 3).map(({ response }) => [response.id, response]));
    const caller = twin({ projects: [...rate.values()].map(({ id, clientId }) => ({ id, name: id, public: true, clientId: clientId || null })), clients: [{ id: rows[0].response.id, name: "Client" }],
        entries: made.map((row) => entry({ ...row, userId: self, tagIds: [], hourlyRate: rate.get(row.projectId).hourlyRate, costRate: rate.get(row.projectId).costRate ?? usd(0) })) });
    for (const row of rows.slice(26, 29)) {
        const { body: { totals: [total], groupOne } } = await ask(caller, "summary", row.request.body), [wanted] = row.response.totals;
        assert.deepEqual(["totalTime", "totalBillableTime", "entriesCount"].map((key) => total[key]), ["totalTime", "totalBillableTime", "entriesCount"].map((key) => wanted[key]), row.case);
        assert.deepEqual(groupOne.map((group) => [group._id, group.duration]), row.response.groupOne.map((group) => [group._id, group.duration]), row.case);
    }
});

test("a saved filter starts its week on Monday beside a member profile with another day, and an author with another day in the settings gets no answer", async () => {
    const saved = { name: "Saved", type: "SUMMARY", isPublic: true, filter: { ...week, ...filters.summary } };
    const author = twin({ memberProfiles: [{ id: self, weekStart: "WEDNESDAY" }] }), { status, body } = await share(author, "", saved);
    assert.deepEqual([status, body.filter?.weekStart, body.filter?.timeZone], [200, "MONDAY", clock.timeZone]);
    author.state.users.find(({ id }) => id === self).settings = { ...clock, weekStart: "WEDNESDAY" };
    const second = await share(author, "", { ...saved, name: "Second" });
    assert.deepEqual([second.status, /another first day of the week than MONDAY/.test(second.body.message)], [501, true]);
});

test("the link of a detailed shared report gives the recorded rows and pages", async () => {
    const { response } = recording("reads-uncalled-member")[5], { timeentries: shown, totals: [total] } = response, sum = (part) => shown.reduce((all, row) => all + part(row), 0);
    const zones = new Map([[0, "UTC"], [3600, "Europe/Belgrade"]]), idOf = (index) => hex(0xf00000 - index), records = (rows) => [...new Map(rows.map((row) => [row.id, row])).values()];
    const people = records(shown.map(({ userId }) => ({ id: userId, name: "redacted", email: "redacted", status: "ACTIVE", settings: clock, roles: [] })));
    const work = shown.map((row, index) => entry({ id: idOf(index), userId: row.userId, description: row.description, projectId: row.projectId, taskId: row.taskId, tagIds: row.tags?.map((tag) => tag._id) ?? row.tagIds,
        billable: row.billable, type: row.type, hourlyRate: usd(row.earnedRate), costRate: usd(row.costRate),
        timeInterval: { start: row.timeInterval.start, end: row.timeInterval.end, timeZone: zones.get(row.timeInterval.offStart) } }));
    // The recording shows the first 50 rows and the totals of all. Three older entries carry what the others add, and the rest are empty.
    const billable = total.totalBillableTime - sum((row) => row.billable ? row.timeInterval.duration : 0), idle = total.totalTime - total.totalBillableTime - sum((row) => row.billable ? 0 : row.timeInterval.duration);
    const carried = [[3600, total.totalAmount - sum((row) => row.amount), true], [billable - 3600, 0, true], [idle, 0, false]], from = Date.parse("2026-01-02T00:00:00Z"), stamp = (at) => new Date(at).toISOString().replace(".000Z", "Z");
    for (let index = shown.length; index < total.entriesCount; index++) {
        const [seconds, rate, paid] = carried[index - shown.length] ?? [0, 0, false];
        work.push(entry({ id: idOf(index), description: "Older", projectId: null, billable: paid, hourlyRate: usd(rate), timeInterval: { start: stamp(from), end: stamp(from + seconds * 1000), timeZone: "UTC" } }));
    }
    const author = twin({ entries: work, users: [{ id: self, name: "Author", email: "author@example.invalid", status: "ACTIVE", settings: clock, roles: grants.owner.map((role) => ({ role })) },
        { id: other, name: "Reader", email: "reader@example.invalid", status: "ACTIVE", settings: clock, roles: [] }, ...people], projects: records(shown.filter((row) => row.projectId).map((row) => ({ id: row.projectId, name: row.projectName, color: row.projectColor, clientId: row.clientId || null, public: true }))),
    clients: records(shown.filter((row) => row.clientId).map((row) => ({ id: row.clientId, name: row.clientName }))), tasks: records(shown.filter((row) => row.taskId).map((row) => ({ id: row.taskId, name: row.taskName, projectId: row.projectId, status: "ACTIVE" }))),
    tags: records(shown.flatMap((row) => row.tags ?? []).map((tag) => ({ id: tag._id, name: tag.name }))) });
    const { entries } = author.state;
    // The twin's own sample entries come first.
    entries.splice(0, entries.length - work.length);
    const { body: saved } = await share(author, "", { name: "Year", type: "DETAILED", isPublic: true, filter: { dateRangeStart: "2026-01-01T00:00:00.000Z", dateRangeEnd: "2026-12-31T23:59:59.999Z", timeZone: "UTC",
        exportType: "JSON_V1", detailedFilter: { page: 1, pageSize: 50 } } });
    const reader = author.asUser(other, { settings: author.settings }), open = (query) => send(reader, "GET", "/shared-reports/" + saved.id + "?" + new URLSearchParams(query));
    const { status, body } = await open(recording("reads-uncalled-member")[5].request.query);
    assert.equal(status, 200, body.message);
    assert.deepEqual(body.totals, [total]);
    // The twin has no custom fields here, the recorded zone names are redacted, and seven recorded rows show the fields of a withdrawn approval.
    const plainRow = ({ _id, customFields, userCustomFields, approved_by, approvalSubmissionDate, approvalSubmissionTime, currentApprovalLevel, timeInterval: { timeZone, ...timeInterval }, ...row }) => ({ ...row, timeInterval });
    assert.deepEqual(body.timeentries.map(plainRow), shown.map(plainRow));
    assert.deepEqual(body.timeentries.map((row) => row._id), shown.map((_, index) => idOf(index)));
    const all = new Set([930, 927]);
    for (const row of [...recording("reads-uncalled-paging-admin"), ...recording("reads-r13-member-paging")].filter((item) => item.path === "/shared-reports/{sharedReportId}")) {
        const { query } = row.request, { timeentries } = (await open(query)).body, skipped = (Number(query.page ?? 1) - 1) * Number(query.pageSize ?? 50);
        assert.equal(timeentries.length, all.has(row.response.count) ? total.entriesCount : row.response.count, JSON.stringify(query));
        assert.equal(timeentries[0]?._id, row.response.count ? idOf(skipped) : undefined, JSON.stringify(query));
    }
});

test("the link of a detailed shared report lists the custom fields of the time entries, like the recorded one", async () => {
    // The list of the fields one hour before the recorded link. One field has the default of a project there, and in the link it has none.
    const fields = recording("reads-worker-r1-admin")[34].response.map((field) => ({ ...field, workspaceId: local.workspaceId })), { response } = recording("reads-uncalled-admin")[4];
    const ofPeople = { ...fields[0], id: hex(81), entityType: "USER" };
    const open = (customFields) => send(twin({ entries: [entry()], customFields, sharedReports: [{ id: hex(48), name: "Kept", type: "DETAILED", isPublic: true, userId: self, filter: { ...week, ...filters.detailed } }] }),
        "GET", "/shared-reports/" + hex(48) + "?exportType=JSON");
    const { status, body } = await open([...fields, ofPeople]), ids = (rows) => rows.map(({ id }) => id), definition = ({ id, ...field }) => field;
    assert.equal(status, 200, body.message);
    assert.deepEqual(body.customFields.map(definition), response.customFields.map(definition));
    assert.deepEqual(ids(body.customFields), ids(fields));
    assert.deepEqual([body.filters.exportVisibleCustomFieldIds.toSorted(), body.filters.exportVisibleUserCustomFieldIds], [ids(fields).toSorted(), []]);
    // An inactive field is only among the IDs of the filters (live-inactive-field-link.json rows 15 and 19).
    const inactive = await open([...fields, { ...fields[0], id: hex(82), status: "INACTIVE" }]);
    assert.deepEqual([ids(inactive.body.customFields), inactive.body.filters.exportVisibleCustomFieldIds.toSorted()], [ids(fields), [...ids(fields), hex(82)].toSorted()]);
});

test("a report, a saved report and an opened link each take their own forms of a time", async () => {
    // live-more-time-forms.json rows 100 to 155 for the reports, 156 to 169 for a new shared report, 179 to 185 for its link.
    const forms = { "T08:00:00.000Z": [200, 200], "T08:00:00": [200, 400], "T10:00:00+02:00": [400, 200], "T10:00:00.000+02:00": [400, 200], "T10:00:00+0200": [400, 400], "T08:00Z": [400, 400], "": [400, 400] };
    const invalid = "Invalid date! dateRangeStart and dateRangeEnd must be present; dateRangeStart and dateRangeEnd must be in ISO date format [1996-03-15T23:59:59.999Z]", day = "2026-12-01";
    const entries = ["07:30", "08:00", "10:30"].map((clock, index) => entry({ id: hex(20 + index), timeInterval: { start: day + "T" + clock + ":00Z", end: day + "T" + clock.slice(0, 4) + "5:00Z", duration: "PT5M", timeZone: "UTC" } }));
    const caller = twin({ entries }), range = { dateRangeStart: day + "T00:00:00.000Z", dateRangeEnd: day + "T23:59:59.999Z" };
    const link = (await share(caller, "", { name: "Link", type: "SUMMARY", isPublic: true, filter: { ...range, ...filters.summary } })).body.id;
    const count = ({ status, body }) => status === 200 ? body.totals[0].entriesCount : [status, body.code, body.message];
    for (const [form, [report, opened]] of Object.entries(forms)) {
        const dateRangeStart = day + form, wanted = (status) => status === 200 ? 2 : [400, 501, invalid];
        for (const kind of ["detailed", "summary"]) assert.deepEqual(count(await ask(caller, kind, { ...range, dateRangeStart })), wanted(report), kind + " " + form);
        const saved = await share(caller, "", { name: "Saved " + form, type: "SUMMARY", filter: { ...range, dateRangeStart, ...filters.summary } });
        assert.deepEqual(saved.status === 200 ? saved.body.filter.dateRangeStart : [saved.status, saved.body.code, saved.body.message], report === 200 ? dateRangeStart.replace(/Z?$/, "Z") : [400, 501, invalid], "saved " + form);
        const query = new URLSearchParams({ exportType: "JSON", ...range, dateRangeStart });
        assert.deepEqual(count(await send(caller, "GET", "/shared-reports/" + link + "?" + query)), wanted(opened), "link " + form);
    }
    for (const [key, value] of [["dateRangeEnd", day + "T23:59:59+02:00"], ["dateRangeEnd", "2026-02-30T00:00:00Z"], ["dateRangeStart", "2026-02-30T00:00:00Z"], ["dateRangeStart", "garbage"]]) {
        const { status, body } = await send(caller, "GET", "/shared-reports/" + link + "?" + new URLSearchParams({ exportType: "JSON", ...range, [key]: value }));
        assert.deepEqual([status, body.parameter], [501, "query." + key], value);
    }
});

test("a report refuses each recorded wrong form of a date, and another text gets a 501, also with model decisions", async () => {
    const mark = "X-Clockify-Emulator-Evidence", message = "Invalid date! dateRangeStart and dateRangeEnd must be present; dateRangeStart and dateRangeEnd must be in ISO date format [1996-03-15T23:59:59.999Z]";
    for (const decisions of ["recorded", "model"]) {
        const caller = twin({ decisions }), post = async (path, sent) => {
            const response = await caller.fetch("/workspaces/" + caller.workspaceId + path, { method: "POST", body: JSON.stringify(sent) });
            return { status: response.status, body: await response.json(), mark: response.headers.get(mark) };
        };
        const report = (kind, changes) => post("/reports/" + kind, { ...week, ...filters[kind], ...changes }), refusal = { status: 400, body: { code: 501, message } };
        for (const kind of kinds) for (const key of ["dateRangeStart", "dateRangeEnd"]) {
            const label = decisions + " " + kind + " " + key + " ";
            // live-more-time-forms.json rows 101 to 155 have these forms, but none as the end of a weekly or an attendance report. No recording has the next ones.
            const shown = key === "dateRangeStart" || !["weekly", "attendance"].includes(kind) ? null : "inferred";
            for (const bound of ["2026-12-01", "2026-12-01T08:00Z", "2026-12-01T10:00:00+02:00"]) assert.deepEqual(await report(kind, { [key]: bound }), { ...refusal, mark: shown }, label + bound);
            for (const bound of ["2026-12-01 10:00", "2026/12/01", "Dec 1 2026", "garbage", "", "2026-02-30T00:00:00Z", "2026-12-01t08:00:00z"]) {
                const { status, body } = await report(kind, { [key]: bound });
                assert.deepEqual([status, body.code, body.parameter], [501, "emulator_unknown", "body." + key], label + bound);
            }
        }
        // Nothing shows a week that ends at noon of its seventh day.
        const noon = await report("weekly", { dateRangeEnd: "2026-12-06T12:00:00.000Z" });
        assert.deepEqual([noon.status, noon.body.parameter], [501, "body.dateRangeEnd"], decisions);
        const { status } = await post("/shared-reports", { name: "Saved", type: "SUMMARY", filter: { ...week, ...filters.summary, dateRangeStart: "2026/12/01" } });
        assert.deepEqual([status, caller.state.sharedReports], [501, []], decisions);
    }
});

test("a link with locked dates refuses a range that Clockify can read, and what it says to another is not recorded", async () => {
    // live-shared-reports.json row 61. A link without the lock reads an offset and refuses a time without a zone (live-more-time-forms.json rows 179 to 185).
    const caller = twin(), day = "2026-12-01", range = { dateRangeStart: day + "T00:00:00.000Z", dateRangeEnd: day + "T23:59:59.999Z" };
    const { id } = (await share(caller, "", { name: "Locked", type: "SUMMARY", isPublic: true, fixedDate: true, filter: { ...range, ...filters.summary } })).body;
    const open = (query) => send(caller, "GET", "/shared-reports/" + id + "?" + new URLSearchParams({ exportType: "JSON", ...query }));
    assert.equal((await open({})).status, 200);
    for (const dateRangeStart of [range.dateRangeStart, day + "T10:00:00+02:00"]) {
        const { status, body } = await open({ ...range, dateRangeStart });
        assert.deepEqual([status, body.code, body.message], [400, 501, "Can't edit range when dates are locked."], dateRangeStart);
    }
    for (const [query, parameter, reason] of [[{ ...range, dateRangeStart: day + "T08:00:00" }, "query.dateRangeStart", /which refusal comes first/], [{ ...range, dateRangeStart: "garbage" }, "query.dateRangeStart", /this form of a time/],
        [{ ...range, dateRangeEnd: day + "T23:59:59" }, "query.dateRangeEnd", /end of a range in UTC/], [{ dateRangeStart: range.dateRangeStart }, "query.dateRangeStart", /one bound of a range/]]) {
        const { status, body } = await open(query);
        assert.deepEqual([status, body.parameter], [501, parameter], JSON.stringify(query));
        assert.match(body.message, reason);
    }
});

test("a shared report takes a name of two characters, and its update refuses an empty name and no name in different words", async () => {
    // live-empty-texts.json rows 175 to 180, live-null-fields.json row 276.
    const caller = twin(), saved = { name: "  ", type: "SUMMARY", isPublic: false, filter: { ...week, ...filters.summary } };
    const first = await share(caller, "", saved), { body: { id } } = await share(caller, "", { ...saved, name: "Second" });
    assert.deepEqual([first.status, first.body.name], [200, "  "]);
    const missing = "updateSharedReportV1.arg0.name: Name can't be empty.", update = (name) => share(caller, "/" + id, { ...saved, name });
    for (const [name, code, message] of [["", 400, "updateSharedReportV1.arg0.name: Name must contains more than 2 characters"], [null, 400, missing], [undefined, 400, missing],
        ["  ", 501, "Report with name    already exists."]]) {
        const { status, body } = await update(name);
        assert.deepEqual([status, body], [400, { code, message }], JSON.stringify(name));
    }
    const { status, body } = await share(caller, "", { ...saved, name: "Third", type: null });
    assert.equal(status, 400);
    assert.match(body.message, /^saveSharedReportV1\.arg0\.type: You entered invalid value for field : 'type'/);
    for (const reply of [update("A"), share(caller, "", { ...saved, name: "A" })]) assert.equal((await reply).status, 501);
});

test("a new shared report with a broken body is refused for the owner and an admin, and gets a 501 for the roles below", async () => {
    // The owner: live-shared-reports.json rows 20 to 24, and live-empty-texts.json row 175 for the empty name. For the admin only an empty body is recorded
    // (reads-effect-e3-admin.json rows 90 to 94), so the 400 for the other bodies is inferred from the owner's.
    const saved = { name: "Broken", type: "SUMMARY", filter: { ...week, ...filters.summary } };
    for (const role of Object.keys(grants)) for (const decisions of ["recorded", "model"]) {
        for (const body of [{ ...saved, filter: null }, { ...saved, name: "" }, { ...saved, type: null }, { ...saved, type: "MONTHLY" }, { ...saved, filter: filters.summary }]) {
            const { status, body: reply } = await share(twin({ role, decisions }), "", body), known = ["owner", "admin"].includes(role);
            assert.deepEqual([status, reply.parameter], known ? [400, undefined] : [501, "body"], role + " " + decisions + " " + JSON.stringify(body));
        }
        // The generated table of empty bodies answers {} for each role, but not for two roles together.
        assert.equal((await share(twin({ role, decisions }), "", {})).status, role.includes("+") ? 501 : 400, role + " " + decisions);
    }
});

test("a link with an empty exportType has a chart of its days, and gets a 501 for what no link in that form shows", async () => {
    // live-small-gaps.json rows 24 to 26 stand in recorded-reports.test.mjs.
    const lasting = (id, day, hours, changes) => entry({ id: hex(id), timeInterval: { start: day + "T08:00:00Z", end: day + "T" + (10 + hours) + ":00:00Z", duration: "PT" + (2 + hours) + "H", timeZone: "UTC" }, ...changes });
    const open = async (entries, { type = "SUMMARY", filter = filters.summary, ...seed } = {}) => {
        const caller = twin({ entries, settings: recordedCopy, ...seed }), { body: { id } } = await share(caller, "", { name: "Link", type, isPublic: true, filter: { ...week, ...filter } });
        const [plain, response] = [await caller.fetch("/shared-reports/" + id), await caller.fetch("/shared-reports/" + id + "?exportType=")], mark = "X-Clockify-Emulator-Evidence";
        assert.deepEqual([plain.status, plain.headers.get(mark)], [200, null]);
        return { status: response.status, body: await response.json(), mark: response.headers.get(mark) };
    };
    const days = ({ status, body, mark }) => [status, mark, body.chart?.map(({ _id, totalTime }) => _id + " " + totalTime)];
    assert.deepEqual(days(await open([lasting(16, "2026-12-01", 0), lasting(17, "2026-12-02", 1)])), [200, null, ["2026-12-02 10800", "2026-12-01 7200"]]);
    // Both recorded charts would also fit an order by time.
    assert.deepEqual(days(await open([lasting(16, "2026-12-01", 1), lasting(17, "2026-12-02", 0)])), [200, "inferred", ["2026-12-02 7200", "2026-12-01 10800"]]);
    const one = [lasting(16, "2026-12-01", 0)], billing = { id: project, name: "Billing", public: true, clientId: null };
    for (const [entries, options] of [[[...one, lasting(17, "2026-12-01", 1, { projectId: hex(4) })], { projects: [billing, { ...billing, id: hex(4), name: "Other" }] }], [[lasting(16, "2026-12-01", 0, { projectId: null })]],
        [one, { projects: [{ ...billing, timeEstimate: { estimate: "PT5H", type: "MANUAL", active: true, resetOption: null, includeNonBillable: true } }] }], [one, { filter: { ...filters.summary, amountShown: "HIDE_AMOUNT" } }],
        [one, { filter: { summaryFilter: { groups: ["USER"] } } }], [one, { type: "DETAILED", filter: filters.detailed }], [[]]]) {
        const { status, body } = await open(entries, options);
        assert.deepEqual([status, body.parameter], [501, "query.exportType"], JSON.stringify(options) + body.message);
    }
});

test("a shared report that no recording covers is not saved, listed or opened", async () => {
    const saved = { name: "Saved", type: "SUMMARY", isPublic: false, filter: { ...week, ...filters.summary } }, kept = { id: hex(48), name: "Kept", type: "SUMMARY", isPublic: true, filter: { ...saved.filter, ...week } };
    const missing = async (reply, reason) => {
        const { status, body } = await reply;
        assert.equal(status, 501, JSON.stringify(body));
        assert.match(body.message, reason);
    };
    const owner = twin();
    for (const [type, filter] of [["SUMMARY", filters.summary], ["DETAILED", filters.detailed], ["WEEKLY", filters.weekly], ["EXPENSE_DETAILED", {}]]) {
        await missing(share(owner, "", { ...saved, type, filter: { ...week, ...filter, dateRangeStart: "2026-02-30T00:00:00Z" } }), /dateRangeStart is not an instant/);
    }
    assert.deepEqual(owner.state.sharedReports, []);
    // A twin that asks the model saves no part of a filter that it would leave out later.
    for (const decisions of ["recorded", "model"]) for (const [filter, reason] of [[{ ...saved.filter, customFields: [] }, /stores customFields/],
        [{ ...saved.filter, projects: { ids: [project] } }, /projects only as a list of ids together with contains and status/], [{ ...filters.summary, dateRangeStart: week.dateRangeStart }, /one bound|shows this filter/]]) {
        const caller = twin({ decisions });
        await missing(share(caller, "", { ...saved, filter }), reason);
        assert.deepEqual(caller.state.sharedReports, []);
    }
    const open = (caller, query = "?exportType=JSON") => send(caller, "GET", "/shared-reports/" + kept.id + query), closed = { ...kept, isPublic: false, userId: other };
    // Without the group nobody knows who its members are. With it, only they open the report (live-group-shared-report.json rows 15 to 28).
    const forGroup = { ...closed, visibleToUserGroups: [hex(9)] }, group = (...userIds) => ({ id: hex(9), name: "Readers", userIds });
    for (const decisions of ["recorded", "model"]) {
        await missing(open(twin({ decisions, sharedReports: [forGroup] })), /whose members the twin does not know/);
        await missing(share(twin({ decisions, sharedReports: [forGroup] })), /needs each user group/);
        for (const [groups, status] of [[[group(self)], 200], [[group(other)], 403]]) assert.equal((await open(twin({ role: "member", decisions, groups, sharedReports: [forGroup] }))).status, status, decisions);
    }
    await missing(open(twin({ sharedReports: [{ ...kept, userId: other }] })), /reports of an administrator/);
    const own = twin({ sharedReports: [{ ...kept, userId: self }] });
    for (const [query, reason] of [["?exportType=PDF", /only as JSON/], ["?dateRangeStart=" + week.dateRangeStart, /one bound/], ["?sortColumn=USER", /order of a DETAILED report/]]) await missing(open(own, query), reason);
    // The copy of the workspace in a link has other names for these settings, and every recorded link shows them in one state.
    for (const settings of [{ kioskEnabled: true }, { onlyAdminsSeePublicProjectsEntries: true }, { trackTimeDownToSecond: false }, { lockTimeEntries: "2026-12-02T00:00:00Z" },
        { round: { round: "Round up to", minutes: "5" } }]) {
        await missing(open(twin({ settings, sharedReports: [{ ...kept, userId: self }] })), new RegExp("this value of " + Object.keys(settings)[0]));
    }
    // The other settings of the copy follow the workspace. The recorded links show each of them in one state, apart from the overtime period.
    for (const [settings, marked] of [[recordedCopy, false], [{ ...recordedCopy, overtimeCalculationPeriod: "WEEKLY" }, false], [{ ...recordedCopy, overtimeCalculationPeriod: "MONTHLY" }, true],
        [{ ...recordedCopy, decimalFormat: true }, true],
        [{ ...recordedCopy, breakSettings: { breaksEnabled: false } }, true], [{ ...recordedCopy, workingDays: ["MONDAY"] }, true]]) {
        assert.equal(await inferred(twin({ settings, sharedReports: [{ ...kept, userId: self }] }), "GET", "/shared-reports/" + kept.id + "?exportType=JSON"), marked, JSON.stringify(settings));
    }
    // The recorded project managers list a workspace without reports of others, and open public ones (reads-uncalled-project-manager.json rows 6 and 7).
    assert.equal((await open(twin({ role: "project_manager", sharedReports: [{ ...kept, userId: other }] }))).status, 200);
    await missing(open(twin({ role: "project_manager", sharedReports: [closed] })), /project manager who opens a private/);
    await missing(share(twin({ role: "project_manager", sharedReports: [{ ...kept, userId: other }] })), /project manager's list/);
    await missing(share(twin({ role: "project_manager" }), "", undefined, "?sharedReportsFilter=ALL_ADMIN"), /project manager's list/);
    assert.equal((await share(twin({ role: "project_manager", sharedReports: [{ ...kept, isPublic: false, userId: self }] }))).body.count, 1);
});

test("a report that starts at a midnight that the clock change skips starts with the first instant of that day", async () => {
    // Santiago and Havana skip 00:00 to 01:00 on these Sundays, the Azores at 00:00 on the last Sunday of March; Cairo and Belgrade are the controls.
    for (const [timeZone, day, last, before, first, late] of [
        ["America/Santiago", "2026-09-06", "2026-09-12", "2026-09-06T03:30:00Z", "2026-09-06T04:00:00Z", "2026-09-12T13:00:00Z"],
        ["America/Havana", "2026-03-08", "2026-03-14", "2026-03-08T04:30:00Z", "2026-03-08T05:00:00Z", "2026-03-14T13:00:00Z"],
        ["Atlantic/Azores", "2026-03-29", "2026-04-04", "2026-03-29T00:30:00Z", "2026-03-29T01:00:00Z", "2026-04-04T13:00:00Z"],
        ["Africa/Cairo", "2026-04-24", "2026-04-30", "2026-04-23T21:30:00Z", "2026-04-23T22:00:00Z", "2026-04-30T13:00:00Z"],
        ["Europe/Belgrade", "2026-03-29", "2026-04-04", "2026-03-28T22:30:00Z", "2026-03-28T23:00:00Z", "2026-04-04T13:00:00Z"],
    ]) {
        const at = (start, seconds) => ({ start, end: new Date(Date.parse(start) + seconds * 1000).toISOString().replace(".000", ""), duration: "PT" + seconds + "S", timeZone });
        const caller = twin({ entries: [before, first, late].map((start, index) => entry({ id: hex(64 + index), timeInterval: at(start, 600) })) });
        const range = (end) => ({ dateRangeStart: day + "T00:00:00.000Z", dateRangeEnd: end + "T23:59:59.999Z", timeZone });
        const { body: { timeentries: rows } } = await ask(caller, "detailed", range(day));
        assert.deepEqual(rows.map((row) => row._id), [hex(65)], timeZone);
        const { body: { groupOne: [person], totalsByDay } } = await ask(caller, "weekly", range(last));
        assert.equal(person.duration, 1200, timeZone);
        assert.equal(person.days.length, 7);
        assert.deepEqual(person.days.map(({ duration }) => duration), [600, 0, 0, 0, 0, 0, 600], timeZone);
        assert.equal(totalsByDay.length <= 7, true, timeZone);
        // No recording has a bound at a time that the zone skips.
        const reply = await caller.fetch("/workspaces/" + caller.workspaceId + "/reports/detailed", { method: "POST", body: JSON.stringify({ ...filters.detailed, ...range(day) }) });
        assert.equal(reply.headers.get("X-Clockify-Emulator-Evidence"), timeZone === "Europe/Belgrade" ? null : "inferred", timeZone);
    }
});

test("a report that ends at a time that the clock change skips ends with the last instant of that day", async () => {
    // Nuuk goes from 23:00 to 00:00 on this Saturday, so its last second is 22:59:59.
    const timeZone = "America/Nuuk", at = (start) => ({ start, end: start.replace(":30:", ":40:"), duration: "PT600S", timeZone });
    const caller = twin({ entries: ["2026-03-29T00:30:00Z", "2026-03-29T01:30:00Z"].map((start, index) => entry({ id: hex(64 + index), timeInterval: at(start) })) });
    const range = (start) => ({ dateRangeStart: start + "T00:00:00.000Z", dateRangeEnd: "2026-03-28T23:59:59.999Z", timeZone });
    const { body: { timeentries: rows } } = await ask(caller, "detailed", range("2026-03-28"));
    assert.deepEqual(rows.map((row) => row._id), [hex(64)]);
    const { body: { groupOne: [person], totalsByDay } } = await ask(caller, "weekly", range("2026-03-22"));
    assert.equal(person.duration, 600);
    assert.equal(totalsByDay.length, 7);
});

test("a link refuses a range that ends before it starts, and a weekly link one that is not a week", async () => {
    // Measured 2026-12-23 with a WEEKLY and a SUMMARY link; for a DETAILED one the refusal is inferred.
    const caller = twin(), backwards = "Invalid date range. dateRangeStart must be before dateRangeEnd.", noWeek = "Please select date range of exactly 7 days for weekly report";
    const mark = "X-Clockify-Emulator-Evidence", to = (day) => day + "T23:59:59.999Z", from = (day) => day + "T00:00:00.000Z";
    for (const [type, filter] of [["WEEKLY", filters.weekly], ["SUMMARY", filters.summary], ["DETAILED", filters.detailed]]) {
        const { id } = (await share(caller, "", { name: "Link " + type, type, isPublic: true, filter: { ...week, ...filter } })).body;
        const open = async (start, end) => {
            const reply = await caller.fetch("/shared-reports/" + id + "?" + new URLSearchParams({ exportType: "JSON", dateRangeStart: from(start), dateRangeEnd: to(end) }));
            const { code, message } = await reply.json();
            return { status: reply.status, code, message, inferred: reply.headers.get(mark) === "inferred" };
        };
        const swapped = await open("2026-12-31", "2026-12-01");
        assert.deepEqual(swapped, { status: 400, code: 501, message: backwards, inferred: type === "DETAILED" }, type);
        assert.equal((await open("2026-12-07", "2026-12-13")).status, 200, type);
        for (const range of [["2026-12-01", "2026-12-31"], ["2026-12-03", "2026-12-03"]]) {
            const reply = await open(...range);
            if (type === "WEEKLY") assert.deepEqual(reply, { status: 400, code: 501, message: noWeek, inferred: false });
            else assert.equal(reply.status, 200, type);
        }
    }
});

test("a detailed report without a recorded order gets a 501 that names the field, for one entry and for two", async () => {
    for (const entries of [[entry()], [entry(), entry({ id: hex(17) })]]) {
        const { status, body } = await ask(twin({ entries }), "detailed", { detailedFilter: { sortColumn: null } });
        assert.deepEqual([status, body.parameter], [501, "body.detailedFilter.sortColumn"]);
        assert.match(body.message, /No recording/);
    }
});
