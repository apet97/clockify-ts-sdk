#!/usr/bin/env node
// Answers questions that no recording answered on 2026-12-23. It records like whole-reply-probe.mjs, at most 40 requests a second.
//
//   node scripts/live/open-questions-probe.mjs <topic> --out <recording.json>
//
// The topic `approved-week` approves one week of the member and withdraws it: that request stays in the list of withdrawn approvals.
// The topic `person-rate` changes the billing rate of one person for some seconds, under the settings lock. It stops first when
// that person has an entry from today on, because a rate without `since` counts from the last midnight in UTC.
import { mkdirSync, rmdirSync } from "node:fs";
import { isDeepStrictEqual, parseArgs } from "node:util";

import { roleKeys } from "../sealed/live-walk.mjs";
import { DEVELOPER_WORKSPACE } from "./developer-recording.mjs";
import { claimsOf } from "./addon-token-probe.mjs";
import { installation } from "./addon-user-token-probe.mjs";
import { HOURS, LOCK, PAGE, emptyRange, noNotices, noTimers, nowPlus, oneOf, pause, reportOf, span } from "./whole-reply-helpers.mjs";
import { record, sender } from "./whole-reply-probe.mjs";

const DAY = 24 * HOURS * 1000, INSTALLATION = "installation token";
const page = { page: 1, pageSize: 50 };

/** Two taxes on one invoice, with the zero fields that it shows; an invoice in another currency than the time; rounding asked for by the report alone. */
async function money({ call, make, quiet, name, users }) {
    await emptyRange(quiet, "2012-03-05", 7, [users.owner, users.member]);
    const client = await make("client", "owner", "client", { name: name("client") });
    const project = await make("project", "owner", "project", { name: name("project"), clientId: client.id, isPublic: true, billable: true, hourlyRate: { amount: 5000 } });
    const work = (label, start, seconds) => make("entry", "owner", "entry." + label, { ...span(start, seconds), projectId: project.id, description: name(label), billable: true });
    await work("hour", "2012-03-06T08:00:00Z", HOURS);
    await work("22-minutes", "2012-03-07T08:00:00Z", 22 * 60);
    await work("23-minutes", "2012-03-07T10:00:00Z", 23 * 60);
    const kinds = { summary: { summaryFilter: { groups: ["PROJECT", "TIMEENTRY"] } }, detailed: { detailedFilter: page }, weekly: { weeklyFilter: { group: "PROJECT", subgroup: "TIME" } } };
    for (const [kind, filter] of Object.entries(kinds)) for (const [label, rounding] of [["absent", undefined], ["false", false], ["true", true]]) {
        await call("owner", "rounding." + kind + "." + label, "POST", "/reports/" + kind, { body: { ...reportOf("2012-03-05", 7), projects: oneOf(project.id), rounding, ...filter }, all: true });
    }

    const header = (label, currency = "USD") => ({ clientId: client.id, currency, number: name(label), issuedDate: "2012-03-31T00:00:00Z", dueDate: "2012-04-30T00:00:00Z" });
    const taxed = await make("invoice", "owner", "tax.invoice", header("tax")), at = "/invoices/" + taxed.id;
    for (const applyTaxes of ["TAX1", "TAX2", "TAX1TAX2", "NONE"]) await call("owner", "tax.line." + applyTaxes, "POST", at + "/items", { body: { description: name(applyTaxes), itemType: "Service", quantity: 100, unitPrice: 10_000, applyTaxes } });
    for (const [label, more] of [["both", { visibleZeroFields: ["TAX", "TAX_2"] }], ["first", { visibleZeroFields: ["TAX"] }], ["none", { visibleZeroFields: [] }], ["zero-percent", { visibleZeroFields: ["TAX", "TAX_2"], taxPercent: 0, tax2Percent: 0 }]]) {
        await call("owner", "tax.zero-fields." + label, "PUT", at, { body: { ...header("tax"), taxPercent: 10, tax2Percent: 3, ...more } });
        await call("owner", "tax.zero-fields." + label + ".read", "GET", at);
    }

    // One invoice after the other: a deletion releases the time that it held.
    const time = { from: "2012-03-06T00:00:00Z", to: "2012-03-06T23:59:59Z", importExpenses: false, roundTimeEntryDuration: false, projectFilter: oneOf(project.id), timeEntryGroupType: "SINGLE_ITEM" };
    for (const currency of ["USD", "EUR", "JPY", "KWD"]) {
        const invoice = await make("invoice", "owner", "currency." + currency, header(currency, currency)), path = "/invoices/" + invoice.id;
        await call("owner", "currency." + currency + ".import", "POST", path + "/items/import", { body: time });
        await call("owner", "currency." + currency + ".line", "POST", path + "/items", { body: { description: name("line"), itemType: "Service", quantity: 100, unitPrice: 5000, applyTaxes: "NONE" } });
        await call("owner", "currency." + currency + ".read", "GET", path);
        await call("owner", "currency." + currency + ".delete", "DELETE", path);
    }
}

/** What an update does to the taxes of each line, for each choice of the zero fields on a new invoice, and then to a line that is added later; and rounding of one entry of 20 minutes. */
async function taxLines({ call, make, quiet, name, users }) {
    await emptyRange(quiet, "2012-03-12", 7, [users.owner, users.member]);
    const client = await make("client", "owner", "client", { name: name("client") });
    const header = (label) => ({ clientId: client.id, currency: "USD", number: name(label), issuedDate: "2012-03-31T00:00:00Z", dueDate: "2012-04-30T00:00:00Z" });
    for (const [label, visibleZeroFields] of [["both", ["TAX", "TAX_2"]], ["first", ["TAX"]], ["second", ["TAX_2"]], ["empty", []], ["absent", undefined]]) {
        const invoice = await make("invoice", "owner", label + ".invoice", header(label)), at = "/invoices/" + invoice.id;
        const line = (step, applyTaxes) => call("owner", label + "." + step + "." + applyTaxes, "POST", at + "/items", { body: { description: name(applyTaxes), itemType: "Service", quantity: 100, unitPrice: 10_000, applyTaxes } });
        for (const applyTaxes of ["TAX1", "TAX2", "TAX1TAX2", "NONE"]) await line("line", applyTaxes);
        const body = { ...header(label), taxPercent: 10, tax2Percent: 3, visibleZeroFields };
        await call("owner", label + ".update", "PUT", at, { body });
        await line("later-line", "NONE");
        await line("later-line", "TAX1");
        await call("owner", label + ".same-update-again", "PUT", at, { body });
        await call("owner", label + ".update-without-zero-fields", "PUT", at, { body: { ...body, visibleZeroFields: undefined, note: name("note") } });
        await call("owner", label + ".read", "GET", at);
    }
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true, hourlyRate: { amount: 6000 } });
    await make("entry", "owner", "entry", { ...span("2012-03-14T08:00:00Z", 20 * 60), projectId: project.id, description: name("20-minutes"), billable: true });
    const kinds = { summary: { summaryFilter: { groups: ["PROJECT"] } }, detailed: { detailedFilter: page }, weekly: { weeklyFilter: { group: "PROJECT", subgroup: "TIME" } } };
    for (const [kind, filter] of Object.entries(kinds)) for (const rounding of [false, true]) await call("owner", "rounding." + kind + "." + rounding, "POST", "/reports/" + kind, { body: { ...reportOf("2012-03-12", 7), projects: oneOf(project.id), rounding, ...filter }, all: true });
}

/** The import of an installation token around midnight in the zone of the owner, as whom it acts, and the same with the owner's API key. */
async function importMidnight({ call, make, quiet, name, users }) {
    await emptyRange(quiet, "2012-10-01", 4, [users.owner, users.member]);
    const client = await make("client", "owner", "client", { name: name("client") }), project = await make("project", "owner", "project", { name: name("project"), clientId: client.id, isPublic: true, billable: true, hourlyRate: { amount: 5000 } });
    // 22:30 UTC is 00:30 on the next day in Belgrade.
    for (const [label, start] of [["before-midnight", "2012-10-01T21:30:00Z"], ["after-midnight", "2012-10-01T22:30:00Z"], ["next-evening", "2012-10-02T22:30:00Z"]]) await make("entry", "owner", "entry." + label, { ...span(start, 900), projectId: project.id, description: name(label), billable: true });
    for (const credential of ["API key", INSTALLATION]) for (const [label, from, to] of [["whole-days", "2012-10-02T00:00:00Z", "2012-10-03T00:00:00Z"], ["one-day", "2012-10-02T00:00:00Z", "2012-10-02T23:59:59Z"]]) {
        const invoice = await make("invoice", "owner", label + ".invoice", { clientId: client.id, currency: "USD", number: name(label + credential.length), issuedDate: "2012-10-31T00:00:00Z", dueDate: "2012-11-30T00:00:00Z" });
        await call("owner", label + ".import", "POST", "/invoices/" + invoice.id + "/items/import", { credential, body: { from, to, importExpenses: false, roundTimeEntryDuration: false, projectFilter: oneOf(project.id), timeEntryGroupType: "DETAILED", timeEntryFieldsForDetailedGroup: ["DESCRIPTION"] } });
        await call("owner", label + ".delete", "DELETE", "/invoices/" + invoice.id);
    }
}

/** A project rate that starts in the future, and estimates that Clockify cannot read. Nobody tracks time on these projects. */
async function projectInput({ call, make, claim, name }) {
    const since = nowPlus(10 * DAY), shape = (label) => ({ name: name(label), isPublic: true, billable: true });
    const project = await make("project", "owner", "project", shape("project")), path = "/projects/" + project.id;
    for (const kind of ["hourlyRate", "costRate"]) {
        await call("owner", "future." + kind + ".update", "PUT", path, { body: { ...shape("project"), [kind]: { amount: 5000, since } } });
        await call("owner", "future." + kind + ".update.read", "GET", path);
        const { data } = await call("owner", "future." + kind + ".create", "POST", "/projects", { body: { ...shape("new-" + kind), [kind]: { amount: 5000, since } } });
        if (data?.id) {
            claim("project", data.id);
            await call("owner", "future." + kind + ".create.read", "GET", "/projects/" + data.id);
        }
    }
    const estimates = { "time.PT8H": { timeEstimate: { active: true, type: "MANUAL", estimate: "PT8H" } }, "time.8h": { timeEstimate: { active: true, type: "MANUAL", estimate: "8h" } }, "time.08:00": { timeEstimate: { active: true, type: "MANUAL", estimate: "08:00" } },
        "budget.abc": { budgetEstimate: { active: true, type: "MANUAL", estimate: "abc" } }, "budget.text-number": { budgetEstimate: { active: true, type: "MANUAL", estimate: "100000" } } };
    for (const [label, body] of Object.entries(estimates)) {
        await call("owner", "estimate." + label, "PATCH", path + "/estimate", { body });
        await call("owner", "estimate." + label + ".read", "GET", path);
    }
}

/** An active estimate that an update sends without its amount, as a caller does who cannot see it. The project has no time, so no alert can come. */
async function estimateWithoutAmount({ call, make, name }) {
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true }), path = "/projects/" + project.id;
    const change = async (label, body) => {
        await call("owner", label, "PATCH", path + "/estimate", { body });
        await call("owner", label + ".read", "GET", path);
    };
    const time = { estimate: "PT0S", type: "AUTO", active: false, includeNonBillable: true }, budget = { type: "MANUAL", active: true, includeExpenses: false, resetOption: "MONTHLY" };
    for (const [label, more] of [["left-out", {}], ["null", { estimate: null }]]) {
        await change("budget.full", { budgetEstimate: { estimate: 100_000, type: "MANUAL", active: true } });
        await change("budget.amount-" + label, { timeEstimate: time, budgetEstimate: { ...budget, ...more } });
    }
    for (const [label, more] of [["left-out", {}], ["null", { estimate: null }]]) {
        await change("time.full", { timeEstimate: { estimate: "PT10H", type: "MANUAL", active: true } });
        await change("time.amount-" + label, { timeEstimate: { type: "MANUAL", active: true, resetOption: "MONTHLY", ...more } });
    }
}

/** An expense without `billable`, and the day on which an expense before midnight in UTC counts. */
async function expenseDays({ call, make, quiet, name, users }) {
    await emptyRange(quiet, "2098-03-10", 14, [users.owner, users.member]);
    const category = await make("category", "owner", "category", { name: name("category") }), projects = {};
    for (const billable of [true, false]) projects[billable] = await make("project", "owner", "project.billable-" + billable, { name: name("billable-" + billable), isPublic: true, billable });
    const spent = (role, label, date, more) => ({ amount: 10, date, notes: name(label), userId: users[role], categoryId: category.id, projectId: projects.true.id, ...more });
    for (const role of ["owner", "member"]) for (const billable of [true, false]) {
        const label = "no-flag.project-billable-" + billable, { id } = await make("expense", role, label, spent(role, label, "2098-03-11T00:00:00Z", { projectId: projects[billable].id }));
        await call(role, label + ".read", "GET", "/expenses/" + id);
    }
    // 23:30 UTC is 00:30 on the next day in the zone of the owner.
    for (const role of ["owner", "member"]) await make("expense", role, "late", spent(role, "late", "2098-03-18T23:30:00Z", { billable: true }));
    for (const timeZone of ["Europe/Belgrade", "UTC"]) for (const day of ["2098-03-18", "2098-03-19"]) {
        await call("owner", "report." + timeZone + "." + day.slice(8), "POST", "/reports/expenses/detailed", { body: { ...reportOf(day, 1, oneOf(users.owner, users.member)), timeZone, ...page }, all: true });
    }
    const mine = name("");
    for (const role of ["owner", "member"]) await call(role, "list", "GET", "/expenses", { query: { ...PAGE, "user-id": users[role] }, all: true, keep: ({ expenses, dailyTotals, weeklyTotals }) => ({
        expenses: { expenses: expenses.expenses.filter(({ notes }) => notes?.startsWith(mine)) }, dailyTotals: dailyTotals?.filter(({ date }) => date?.startsWith("2098-03")), weeklyTotals: weeklyTotals?.filter(({ date }) => date?.startsWith("2098-03")) }) });
}

/** The end of a timer on a project that was archived meanwhile, an archived tag in an update, a break in a total, and archived projects in the list. */
async function entriesAndProjects({ call, make, claim, quiet, name, users }) {
    await noTimers(quiet, users);
    await emptyRange(quiet, "2012-04-02", 7, [users.owner, users.member]);
    const shape = (label) => ({ name: name(label), isPublic: true, billable: true }), project = await make("project", "owner", "project", shape("open"));
    for (const [label, by] of [["by-owner", "owner"], ["by-member", "member"]]) {
        const closing = await make("project", "owner", label + ".project", shape(label)), tail = "/user/" + users.member + "/time-entries";
        const { data: timer } = await call("member", label + ".start", "POST", "/time-entries", { body: { start: "2012-04-03T08:00:00Z", projectId: closing.id, description: name(label), billable: true } });
        claim("entry", timer.id);
        await call("owner", label + ".archive", "PUT", "/projects/" + closing.id, { body: { ...shape(label), archived: true } });
        await call(by, label + ".stop", "PATCH", tail, { body: { end: "2012-04-03T09:00:00Z" } });
        await call("owner", label + ".read", "GET", "/time-entries/" + timer.id);
        if (label === "by-owner") for (const [text, query] of Object.entries({ "no-archived": {}, "archived-false": { archived: "false" }, "archived-true": { archived: "true" } })) await call("owner", "projects." + text, "GET", "/projects", { query: { ...PAGE, name: name(""), ...query } });
        await call("owner", label + ".delete", "DELETE", "/time-entries/" + timer.id);
    }

    const tag = await make("tag", "owner", "tag", { name: name("tag") }), body = { ...span("2012-04-04T08:00:00Z", HOURS), projectId: project.id, description: name("tagged"), tagIds: [tag.id], billable: true };
    const tagged = await make("entry", "member", "tag.entry", body);
    await call("owner", "tag.archive", "PUT", "/tags/" + tag.id, { body: { name: tag.name, archived: true } });
    await call("member", "tag.update", "PUT", "/time-entries/" + tagged.id, { body: { ...body, description: name("tagged-again") } });
    await call("member", "tag.read", "GET", "/time-entries/" + tagged.id);

    await make("entry", "owner", "break.work", { ...span("2012-04-05T08:00:00Z", HOURS), projectId: project.id, description: name("work"), billable: true });
    await make("entry", "owner", "break.pause", { ...span("2012-04-05T09:00:00Z", HOURS / 2), projectId: project.id, description: name("pause"), type: "BREAK" });
    await call("owner", "break.summary-from-2000", "POST", "/reports/summary", { body: { dateRangeStart: "2000-01-01T00:00:00.000Z", dateRangeEnd: nowPlus(0), projects: oneOf(project.id), summaryFilter: { groups: ["PROJECT", "TIMEENTRY"] } }, all: true });
}

/** Which filters an attendance report applies. The owner has one hour and the member two, and each of them has every value of its own. */
async function attendanceFilters({ call, make, quiet, undo, name, users }) {
    await emptyRange(quiet, "2012-04-16", 7, [users.owner, users.member]);
    const { data: fields } = await quiet("owner", "GET", "/custom-fields"), field = fields.find(({ type, entityType, status }) => type === "TXT" && entityType === "TIMEENTRY" && status === "VISIBLE");
    const own = {};
    for (const role of ["owner", "member"]) {
        const client = await make("client", "owner", role + ".client", { name: name(role + "-client") }), project = await make("project", "owner", role + ".project", { name: name(role + "-project"), clientId: client.id, isPublic: true, billable: true });
        const task = await make("task", "owner", role + ".task", { name: name(role + "-task") }, { tail: "/projects/" + project.id + "/tasks" }), tag = await make("tag", "owner", role + ".tag", { name: name(role + "-tag") });
        const entry = await make("entry", role, role + ".entry", { ...span("2012-04-17T08:00:00Z", role === "owner" ? HOURS : 2 * HOURS), projectId: project.id, taskId: task.id, tagIds: [tag.id], description: name(role + "-work"), billable: true, customFields: [{ customFieldId: field.id, sourceType: "WORKSPACE", value: name(role + "-value") }] });
        own[role] = { client, project, task, tag, entry };
    }
    const mark = (invoiced) => ({ body: { timeEntryIds: [own.owner.entry.id], invoiced } });
    undo.push(() => quiet("owner", "PATCH", "/time-entries/invoiced", mark(false)));
    await call("owner", "mark", "PATCH", "/time-entries/invoiced", mark(true));
    const filters = { none: {}, users: { users: oneOf(users.owner) }, projects: { projects: oneOf(own.owner.project.id) }, clients: { clients: oneOf(own.owner.client.id) }, tasks: { tasks: oneOf(own.owner.task.id) }, tags: { tags: { ...oneOf(own.owner.tag.id), containedInTimeentry: "CONTAINS" } },
        description: { description: name("owner-work") }, withoutDescription: { withoutDescription: true }, customFields: { customFields: [{ id: field.id, type: "TXT", value: name("owner-value"), isEmpty: false, numberCondition: "EQUAL" }] },
        "approvalState.APPROVED": { approvalState: "APPROVED" }, "approvalState.UNAPPROVED": { approvalState: "UNAPPROVED" }, "invoicingState.INVOICED": { invoicingState: "INVOICED" }, "invoicingState.UNINVOICED": { invoicingState: "UNINVOICED" } };
    // The detailed report shows that each value is right.
    for (const [kind, filter] of [["attendance", { attendanceFilter: page }], ["detailed", { detailedFilter: page }]]) for (const [label, more] of Object.entries(filters)) {
        await call("owner", kind + "." + label, "POST", "/reports/" + kind, { body: { ...reportOf("2012-04-17", 1, oneOf(users.owner, users.member)), ...more, ...filter }, all: true });
    }
}

/** The people, the entries and the days of a report, without a name. */
function sizes(data) {
    const rows = data.timeentries ?? data.entities ?? data.groupOne ?? data.expenses ?? data.reports ?? [], total = [data.totals].flat()[0];
    return { rows: rows.length, totals: total && { entriesCount: total.entriesCount, totalTime: total.totalTime ?? total.totalDuration, expensesCount: total.expensesCount } };
}

/** The first and the last day that a report covers, from its answer. */
function covered(data) {
    const days = [...JSON.stringify(data).matchAll(/"(?:date|start|dateAsInstant)":"(\d{4}-\d\d-\d\d)/g)].map(([, day]) => day).sort();
    return { ...sizes(data), firstDay: days[0], lastDay: days.at(-1), filters: data.filters && { dateRangeStart: data.filters.dateRangeStart, dateRangeEnd: data.filters.dateRangeEnd } };
}

/** The number of records in a CSV text. A field in quotes can hold a line break. */
const records = (text) => (text.replace(/"(?:[^"]|"")*"/g, "x").trim().match(/\n/g) ?? []).length + 1;

/** Reports over what the workspace already had: a preset beside dates, the page without a page size, and the CSV of a shared report. Only sizes and days are kept. */
async function existingReports({ call, make, name }) {
    const old = { dateRangeStart: "2019-04-15T00:00:00.000Z", dateRangeEnd: "2019-04-21T23:59:59.999Z", timeZone: "UTC" };
    const kinds = { detailed: { detailedFilter: page }, summary: { summaryFilter: { groups: ["DATE"] } }, weekly: { weeklyFilter: { group: "USER", subgroup: "TIME" } }, attendance: { attendanceFilter: page }, "expenses/detailed": page };
    for (const [kind, filter] of Object.entries(kinds)) for (const [label, dateRangeType] of [["no-preset", undefined], ["last-week", "LAST_WEEK"], ["this-year", "THIS_YEAR"], ["absolute", "ABSOLUTE"]]) {
        await call("owner", "preset." + kind + "." + label, "POST", "/reports/" + kind, { body: { ...old, dateRangeType, ...filter }, all: true, keep: covered });
    }
    const wide = { dateRangeStart: "2010-01-01T00:00:00.000Z", dateRangeEnd: "2099-12-31T23:59:59.999Z", timeZone: "UTC" };
    for (const [label, tail, body] of [["detailed.no-filter", "/reports/detailed", {}], ["detailed.empty-filter", "/reports/detailed", { detailedFilter: {} }], ["detailed.200", "/reports/detailed", { detailedFilter: { page: 1, pageSize: 200 } }], ["expenses.no-page", "/reports/expenses/detailed", {}], ["expenses.200", "/reports/expenses/detailed", { page: 1, pageSize: 200 }]]) {
        await call("owner", "page-size." + label, "POST", tail, { body: { ...wide, ...body }, all: true, keep: sizes });
    }
    const shared = await make("sharedReport", "owner", "shared.create", { name: name("shared"), type: "DETAILED", isPublic: false, filter: { ...wide, exportType: "JSON", amountShown: "HIDE_AMOUNT", detailedFilter: page } });
    for (const [label, query] of Object.entries({ json: {}, csv: { exportType: "CSV" }, "csv.page-2": { exportType: "CSV", page: "2" }, "csv.page-size-200": { exportType: "CSV", pageSize: "200" } })) {
        const { bytes, headers, row } = await call("owner", "shared." + label, "GET", "/shared-reports/" + shared.id, { query, outside: true, all: true, keep: (data) => data.notJson ? null : { ...sizes(data), amountShown: data.filters?.amountShown } });
        if (label !== "json") row.csv = { contentType: headers.get("content-type"), linesWithHeader: records(bytes.toString("utf8")) };
    }
}

/** Whether a preset replaces the dates of an expense report: one expense in the dates, and one in the year of the preset. */
async function expensePresets({ call, make, quiet, name, users }) {
    const last = new Date().getUTCFullYear() - 1, days = { dates: "2012-04-24", preset: last + "-02-11" };
    for (const day of Object.values(days)) await emptyRange(quiet, day, 1, [users.owner]);
    const category = await make("category", "owner", "category", { name: name("category") }), project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true });
    for (const [label, day] of Object.entries(days)) await make("expense", "owner", "expense." + label, { amount: 10, date: day + "T00:00:00Z", notes: name(label), userId: users.owner, categoryId: category.id, projectId: project.id, billable: true });
    for (const dateRangeType of [undefined, "ABSOLUTE", "LAST_YEAR"]) await call("owner", "preset." + (dateRangeType ?? "none"), "POST", "/reports/expenses/detailed", { body: { ...reportOf(days.dates, 1), projects: oneOf(project.id), dateRangeType, ...page }, all: true });
}

/** What a shared report keeps of its filter when it hides the amounts. */
async function sharedFilter({ call, make, name }) {
    const client = await make("client", "owner", "client", { name: name("client") }), project = await make("project", "owner", "project", { name: name("project"), clientId: client.id, isPublic: true, billable: true });
    const task = await make("task", "owner", "task", { name: name("task") }, { tail: "/projects/" + project.id + "/tasks" }), tag = await make("tag", "owner", "tag", { name: name("tag") });
    const filter = { ...reportOf("2012-04-16", 7), amountShown: "HIDE_AMOUNT", clients: oneOf(client.id), tasks: oneOf(task.id), tags: { ...oneOf(tag.id), containedInTimeentry: "CONTAINS" }, billable: true };
    for (const [type, more] of Object.entries({ SUMMARY: { summaryFilter: { groups: ["PROJECT"] } }, DETAILED: { detailedFilter: page } })) {
        const { id } = await make("sharedReport", "owner", type, { name: name(type), type, isPublic: false, filter: { ...filter, ...more } });
        await call("owner", type + ".open", "GET", "/shared-reports/" + id, { query: { exportType: "JSON" }, outside: true, all: true });
    }
}

/** Work that is published twice, and work on a project that was archived after it was planned. The deliveries come from Clockify's own log. */
async function plannedWork({ call, make, claim, quiet, name, users, roster }) {
    noNotices(roster);
    const all = "/scheduling/assignments/all", recurring = "/scheduling/assignments/recurring", window = { start: "2098-03-03T00:00:00Z", end: "2098-03-09T00:00:00Z" };
    if ((await quiet("owner", "GET", all, { query: { ...PAGE, start: "2098-02-01T00:00:00Z", end: "2098-06-01T00:00:00Z" } })).data.length) throw new Error("the period holds assignments already");
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true });
    const hook = await make("webhook", "owner", "webhook", { name: name("hook").slice(0, 30), url: "https://example.invalid/zz-live", webhookEvent: "ASSIGNMENT_PUBLISHED", triggerSourceType: "WORKSPACE_ID", triggerSource: [DEVELOPER_WORKSPACE] });
    const planned = [];
    const draft = async (label, day) => {
        const made = await make("assignment", "owner", "draft." + label, { start: day + "T08:00:00Z", end: day + "T16:00:00Z", hoursPerDay: 2, userId: users.owner, projectId: project.id });
        planned.push(made.id);
        return made;
    };
    const publish = async (label) => {
        await call("owner", "publish." + label, "PUT", "/scheduling/assignments/publish", { body: { ...window, notifyUsers: false, userFilter: oneOf(users.owner) } });
        await pause(8_000);
        const { data, row } = await call("owner", "publish." + label + ".log", "POST", "/webhooks/" + hook.id + "/logs", { query: { size: "50" }, body: {}, all: true });
        // The body of a delivery is a text, which the recording redacts. These are the assignments that each one names, the newest first.
        row.delivered = data.map(({ requestBody }) => [...new Set([...requestBody.matchAll(/"([0-9a-f]{24})"/g)].map(([, id]) => id).filter((id) => planned.includes(id)))]);
    };
    const first = await draft("first", "2098-03-04");
    await publish("first");
    await draft("second", "2098-03-05");
    await draft("third", "2098-03-06");
    await publish("second");
    await publish("nothing-new");

    await call("owner", "archive", "PUT", "/projects/" + project.id, { body: { name: project.name, isPublic: true, archived: true } });
    const { data: copy } = await call("owner", "archived.copy", "POST", "/scheduling/assignments/" + first.id + "/copy", { body: { userId: users.owner } });
    for (const { id } of [copy].flat().filter((item) => item?.id)) claim("assignment", id);
    await call("owner", "archived.series", "PUT", "/scheduling/assignments/series/" + first.id, { body: { repeat: true, weeks: 2 } });
}

/** Two requests for the same hours off, and hours over the end of summer time in the zone of the owner. No request is approved. */
async function sameHoursOff({ call, make, claim, name, users, roster }) {
    noNotices(roster);
    const policy = await make("policy", "owner", "policy", { name: name("hours"), timeUnit: "HOURS", allowHalfDay: false, allowNegativeBalance: true, approve: { requiresApproval: true, specificMembers: false, teamManagers: false, userIds: [] }, everyoneIncludingNew: false, users: oneOf(users.owner, users.member) });
    const ask = async (role, label, start, end) => {
        const { data } = await call(role, label, "POST", "/time-off/policies/" + policy.id + "/requests", { body: { note: name(label), timeOffPeriod: { period: { start, end } } } });
        if (data?.id) claim("request", data.id, undefined, { policyId: policy.id });
    };
    for (const [label, start, end] of [["first", "09", "11"], ["same", "09", "11"], ["same-start", "09", "12"], ["overlap", "10", "13"], ["next", "13", "14"]]) await ask("member", label, "2098-03-12T" + start + ":00:00Z", "2098-03-12T" + end + ":00:00Z");
    // Summer time in Belgrade ends on Sunday, 2097-10-27 at 01:00 UTC. The Friday before it is the control.
    await ask("owner", "summer-time.before", "2097-10-25T07:00:00Z", "2097-10-25T10:00:00Z");
    await ask("owner", "summer-time.over-the-end", "2097-10-26T23:30:00Z", "2097-10-27T02:30:00Z");
}

/** One approved week of the member: which rates of a project reach its entry, who may delete it, and what follows after the approval. */
async function approvedWeek({ call, make, claim, quiet, undo, name, users, roster }) {
    noNotices(roster);
    const base = "/approval-requests", monday = "2012-05-07T00:00:00Z", since = "2012-05-01T00:00:00Z";
    await emptyRange(quiet, "2012-05-01", 28, [users.member]);
    const shape = { name: name("project"), isPublic: true, billable: true }, project = await make("project", "owner", "project", shape), path = "/projects/" + project.id;
    await call("owner", "project.add-member", "POST", path + "/memberships", { body: { userIds: [users.member], remove: false } });
    const work = (label, start) => make("entry", "member", "entry." + label, { ...span(start, HOURS), projectId: project.id, description: name(label), billable: true });
    const entries = { approved: await work("approved", "2012-05-08T08:00:00Z"), open: await work("open", "2012-05-15T08:00:00Z") };
    let request, state;
    const decide = async (role, label, next, note) => {
        const answer = await call(role, label, "PATCH", base + "/" + request, { body: { state: next, note } });
        if (answer.data?.status?.state) state = answer.data.status.state;
        return answer;
    };
    undo.push(async () => {
        if (/^(?:PENDING|APPROVED)$/.test(state)) await decide("owner", "at-the-end.withdraw", state === "PENDING" ? "WITHDRAWN_SUBMISSION" : "WITHDRAWN_APPROVAL", name("end"));
        if (request && !/^WITHDRAWN/.test(state)) throw new Error("the approval request is still " + state);
    });
    const submitted = await call("member", "submit", "POST", base, { body: { period: "WEEKLY", periodStart: monday } });
    request = submitted.data?.id;
    state = submitted.data?.status?.state;
    if (state !== "PENDING" || submitted.data.owner?.userId !== users.member) throw new Error("the week was not submitted");
    claim("approval", request);
    if ((await decide("owner", "approve", "APPROVED", name("approve"))).data?.status?.state !== "APPROVED") throw new Error("the week was not approved");

    const both = async (label) => { for (const [each, { id }] of Object.entries(entries)) await call("owner", label + "." + each, "GET", "/time-entries/" + id); };
    await both("no-rate");
    let amount = 4000;
    for (const [label, includeApproved] of [["absent", undefined], ["false", false], ["true", true]]) {
        for (const kind of ["hourly", "cost"]) {
            await call("owner", "project." + kind + "." + label, "PUT", path, { body: { ...shape, [kind + "Rate"]: { amount: ++amount, since, includeApproved } } });
            await both("project." + kind + "." + label);
        }
    }
    for (const [label, includeApproved] of [["absent", undefined], ["false", false], ["true", true]]) {
        for (const kind of ["hourly", "cost"]) {
            await call("owner", "member." + kind + "." + label, "PUT", path + "/users/" + users.member + "/" + kind + "-rate", { body: { amount: ++amount, since, includeApproved } });
            await both("member." + kind + "." + label);
        }
    }

    await call("member", "delete.by-member", "DELETE", "/time-entries/" + entries.approved.id);
    await call("owner", "delete.by-owner", "DELETE", "/time-entries/" + entries.approved.id);
    await call("owner", "delete.read", "GET", "/time-entries/" + entries.approved.id);
    const { data: late } = await call("member", "later.entry", "POST", "/time-entries", { body: { ...span("2012-05-09T08:00:00Z", HOURS), projectId: project.id, description: name("later"), billable: true } });
    if (late?.id) claim("entry", late.id);
    await call("member", "later.resubmit", "POST", base + "/resubmit-entries-for-approval", { body: { period: "WEEKLY", periodStart: monday, type: "TIMESHEET" } });
    await call("owner", "later.request", "GET", base, { query: { ...PAGE, status: "APPROVED", start: monday, end: "2012-05-13T23:59:59Z" } });
    await decide("owner", "withdraw", "WITHDRAWN_APPROVAL", name("withdraw"));
    await decide("owner", "approve-after-withdrawal", "APPROVED", name("again"));
    await call("owner", "after-withdrawal.request", "GET", base, { query: { ...PAGE, status: "APPROVED", start: monday, end: "2012-05-13T23:59:59Z" } });
}

/** The billing rate of a person in the workspace, with and without `since`: which entries of the run take it. The first rate comes back at the end. */
function personRate(personId) {
    return async ({ call, make, claim, quiet, name }) => {
        const tail = "/users/" + personId + "/hourly-rate", today = new Date().toISOString().slice(0, 10) + "T00:00:00Z", rateOf = async () => {
            const { data } = await quiet("owner", "GET", "");
            return data.memberships.find(({ userId }) => userId === personId).hourlyRate;
        };
        const theirs = async () => (await quiet("owner", "GET", "/user/" + personId + "/time-entries", { query: PAGE })).data.map(({ id, timeInterval, hourlyRate, costRate }) => ({ id, timeInterval, hourlyRate, costRate })).sort((a, b) => a.id.localeCompare(b.id));
        const before = await theirs(), first = await rateOf();
        if (before.length >= 200 || before.some(({ timeInterval: { start, end } }) => !end || start >= today)) throw new Error("the person has time from today on: a new rate could change it");
        if (typeof first?.amount !== "number") throw new Error("the person has no rate that could come back");
        await emptyRange(quiet, "2012-06-04", 7, [personId]);
        await emptyRange(quiet, "2098-04-07", 7, [personId]);
        const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true }), entries = {};
        for (const [label, start] of [["old", "2012-06-05T08:00:00Z"], ["later", "2098-04-08T08:00:00Z"]]) {
            const { data } = await call("owner", "entry." + label, "POST", "/user/" + personId + "/time-entries", { body: { ...span(start, HOURS), projectId: project.id, description: name(label), billable: true } });
            claim("entry", data.id);
            entries[label] = data.id;
        }
        const both = async (label) => { for (const [each, id] of Object.entries(entries)) await call("owner", label + "." + each, "GET", "/time-entries/" + id); };
        await both("before");
        mkdirSync(LOCK);
        try {
            for (const [label, body] of [["no-since", { amount: 4321 }], ["since-today", { amount: 4322, since: today }], ["since-now", { amount: 4323, since: nowPlus(-60_000) }], ["since-the-future", { amount: 4324, since: nowPlus(10 * DAY) }]]) {
                await call("owner", label, "PUT", tail, { body, holdsLock: true });
                await both(label);
            }
        } finally {
            for (let tries = 1; ; tries++) {
                try {
                    await call("owner", "back", "PUT", tail, { body: { amount: first.amount }, holdsLock: true });
                    break;
                } catch (error) {
                    if (tries === 5) throw error;
                    await pause(2_000);
                }
            }
            const now = await rateOf();
            if (now?.amount !== first.amount) throw new Error("THE RATE DID NOT COME BACK: " + first.amount + ", now " + now?.amount);
            rmdirSync(LOCK);
        }
        await both("back");
        const after = (await theirs()).filter(({ id }) => !Object.values(entries).includes(id));
        console.log("rate back at " + first.amount + "; " + before.length + " older entries " + (isDeepStrictEqual(before, after) ? "unchanged" : "CHANGED"));
        if (!isDeepStrictEqual(before, after)) throw new Error("an older entry of the person changed");
    };
}

export const topics = {
    money: { description: "Two taxes on an invoice with each choice of the zero fields that it shows; an invoice in USD, EUR, JPY and KWD that imports time of a client in USD; and summary, detailed and weekly reports with and without rounding while the workspace does not round.", run: money },
    "tax-lines": { description: "The taxes of each line of a new invoice after an update with each choice of the zero fields, of a line that is added later, and after a second update; and rounding of one entry of 20 minutes in three reports.", run: taxLines },
    "import-midnight": { description: "Time around midnight in Belgrade, imported into an invoice with the owner's API key and with the installation token.", run: importMidnight, async addon() {
        const { authToken } = await installation(), claims = claimsOf(authToken);
        if (claims.workspaceId !== DEVELOPER_WORKSPACE) throw new Error("the installation token is not for the developer workspace");
        return { user: claims.user, secrets: [authToken], tokenOf: (role, credential) => { if (credential !== INSTALLATION) throw new Error("no token " + credential); return authToken; } };
    } },
    "project-input": { description: "A billing and a cost rate of a project that start in the future, and estimates of a project that are no duration or no number.", run: projectInput },
    "estimate-without-amount": { description: "An active budget and an active time estimate of a project that an update sends without the amount, left out and as null.", run: estimateWithoutAmount },
    "expense-days": { description: "Expenses without a billable flag, and an expense at 23:30 UTC in the expense report of each day and in the list.", run: expenseDays },
    "entries-and-projects": { description: "A timer whose project was archived before its end, an entry that keeps an archived tag, a break in a summary report from the year 2000, and an archived project in the list of projects.", run: entriesAndProjects },
    "attendance-filters": { description: "Each filter of the attendance report, beside the same filter of the detailed report, for two people of whom only one has the value.", run: attendanceFilters },
    "existing-reports": { description: "Reports over the records that the workspace had: a preset beside dates, the number of rows without a page size, and the CSV of a shared report. Only sizes and days are kept.", run: existingReports, existing: true },
    "expense-presets": { description: "An expense report with dates beside a preset, for an expense in the dates and one in the year of the preset.", run: expensePresets },
    "shared-filter": { description: "New shared reports that hide the amounts and filter by client, task, tag and billable time.", run: sharedFilter },
    "planned-work": { description: "The deliveries of ASSIGNMENT_PUBLISHED when a period is published twice, from Clockify's log, and a copy and a series of planned work whose project was archived.", run: plannedWork },
    "same-hours-off": { description: "Requests for the same hours off, and hours off over the end of summer time in Belgrade.", run: sameHoursOff },
    "approved-week": { description: "An approved week: rates of the project and of its member with each value of includeApproved, deletions, a later entry with a second submission, and an approval after the withdrawal. The request stays in the list of withdrawn approvals.", run: approvedWeek, approves: true },
};

async function main() {
    const { values, positionals: [name] } = parseArgs({ allowPositionals: true, options: { out: { type: "string" } } });
    const keys = roleKeys();
    if (!values.out || (name !== "person-rate" && !Object.hasOwn(topics, name ?? ""))) throw new Error("usage: <" + [...Object.keys(topics), "person-rate"].join("|") + "> --out <file>");
    const send = sender(keys, { spacing: 25, approves: topics[name]?.approves });
    const topic = name === "person-rate" ? { description: "The billing rate of a person in the workspace without `since`, with today, with a minute ago and with a day in the future: which of two entries takes it, one in 2012 and one in 2098.",
        run: personRate((await send("project_manager", "GET", "/user")).data.id) } : topics[name];
    await record(topic, name, values.out, { keys, send, producer: "scripts/live/open-questions-probe.mjs" });
}

if (process.argv[1] && import.meta.filename === process.argv[1]) await main().catch((error) => { console.error(error.message); process.exitCode = 1; });
