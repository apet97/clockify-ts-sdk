// Topics of whole-reply-probe.mjs about values that the API documents and that no other topic sends, such as the forms of a date and time,
// and about small cases that the builders of the twin asked for.
import { HOURS, PAGE, emptyRange, iso, noNotices, noTimers, oneOf, reportOf, span } from "./whole-reply-helpers.mjs";
import { asker, daysFrom, policyMaker } from "./whole-reply-leave.mjs";

const dayAfter = (day, days = 1) => iso(Date.parse(day) + days * 24 * HOURS * 1000).slice(0, 10);

/** One moment, 08:00 UTC of a day, in the forms that `date-time` allows. The last two are up to a second later. */
const formsOf = (day) => Object.entries({
    offset: day + "T10:00:00+02:00", "offset-west": day + "T03:00:00-05:00", milliseconds: day + "T08:00:00.000Z", "part-of-a-second": day + "T08:00:00.750Z", nanoseconds: day + "T08:00:00.123456789Z",
});

/** The forms of a date and time in the operations that take one. Every other value of a request is plain, so only one is in question. */
async function timeForms(run) {
    const { call, make, claim, quiet, name, users, roster } = run;
    noNotices(roster);
    run.readable("Hours worked"); // Clockify's own text for an imported line
    const day = "2015-10-05", next = dayAfter(day), before = dayAfter(day, -1), entries = "/time-entries", own = "/user/" + users.owner + entries, recurring = "/scheduling/assignments/recurring";
    await emptyRange(quiet, "2015-10-01", 31, [users.owner, users.member]);
    await noTimers(quiet, users);
    const create = async (kind, label, tail, body) => {
        const { status, data } = await call("owner", label, "POST", tail, { body });
        const made = [data].flat();
        if (status === 201) for (const { id } of made) claim(kind, id);
        return made[0];
    };
    const client = await make("client", "owner", "client", { name: name("client") });
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true, clientId: client.id });
    const note = (label) => ({ description: name(label), projectId: project.id, billable: true });
    for (const [label, start] of formsOf(day)) await create("entry", "entry.start." + label, entries, { ...note(label), start, end: next + "T06:00:00Z" });
    for (const [label, end] of formsOf(day)) await create("entry", "entry.end." + label, entries, { ...note(label), start: before + "T20:00:00Z", end });
    for (const [label, start] of formsOf(day)) await create("entry", "entry-for-member.start." + label, "/user/" + users.member + entries, { ...note(label), start, end: next + "T06:00:00Z" });
    const plain = { start: day + "T07:00:00Z", end: next + "T06:00:00Z", ...note("changed") }, { id } = await make("entry", "owner", "changed.create", plain);
    for (const [label, start] of formsOf(day)) {
        await call("owner", "entry.update." + label, "PUT", entries + "/" + id, { body: { ...plain, start } });
        await call("owner", "entry.get.after-" + label, "GET", entries + "/" + id);
    }
    for (const [label, start] of formsOf(day)) await call("owner", "entry.bulk-update." + label, "PUT", own, { body: [{ ...plain, id, start }] });
    for (const [label, end] of formsOf(day)) {
        await create("entry", "timer.start." + label, entries, { ...note("timer"), start: before + "T20:00:00Z" });
        const { status } = await call("owner", "timer.stop." + label, "PATCH", own, { body: { end } });
        if (status !== 200) await call("owner", "timer.stop.plain", "PATCH", own, { body: { end: day + "T08:00:00Z" } });
    }

    // One entry before 08:00 UTC, one between 08:00 UTC and 08:00 in the zone of the owner, and one later: the list tells which moment Clockify read.
    const listed = "2015-10-12", range = { ...PAGE, start: "2015-10-11T00:00:00Z", end: "2015-10-14T00:00:00Z" };
    for (const [label, start] of [["early", listed + "T05:00:00Z"], ["middle", listed + "T07:00:00Z"], ["late", listed + "T09:00:00Z"]]) await create("entry", "listed." + label, entries, { ...note(label), start, end: iso(Date.parse(start) + 600_000) });
    for (const bound of ["start", "end"]) for (const [label, value] of formsOf(listed)) await call("owner", "entries." + bound + "." + label, "GET", own, { query: { ...range, [bound]: value } });
    for (const [label, value] of formsOf(listed)) await call("owner", "entries.week-before." + label, "GET", own, { query: { ...PAGE, "get-week-before": value } });

    await make("holiday", "owner", "holiday", { name: name("holiday"), datePeriod: { startDate: "2015-10-20", endDate: "2015-10-20" }, everyoneIncludingNew: false, users: oneOf(users.member), color: "#8BC34A", occursAnnually: false });
    const period = { "assigned-to": users.member, start: "2015-10-19T00:00:00Z", end: "2015-10-21T00:00:00Z" };
    for (const bound of ["start", "end"]) for (const [label, value] of formsOf("2015-10-20")) await call("owner", "holidays." + bound + "." + label, "GET", "/holidays/in-period", { query: { ...period, [bound]: value } });
    const policy = await policyMaker(run)("days", { approve: { requiresApproval: false, specificMembers: false, teamManagers: false, userIds: [] } });
    await asker(run)("member", "day-off", policy.id, daysFrom("2015-10-22"), true);
    for (const bound of ["start", "end"]) for (const [label, value] of formsOf("2015-10-22")) {
        await call("owner", "time-off." + bound + "." + label, "POST", "/time-off/requests", { body: { page: 1, pageSize: 50, statuses: ["ALL"], users: [users.member], start: "2015-10-21T00:00:00Z", end: "2015-10-24T00:00:00Z", [bound]: value } });
    }

    const weeks = { start: "2095-06-06T00:00:00Z", end: "2095-06-07T00:00:00Z" }, plan = { ...weeks, userId: users.member, projectId: project.id, hoursPerDay: 2, note: name("plan") };
    for (const [label, value] of formsOf("2095-06-06")) await create("assignment", "assignment.start." + label, recurring, { ...plan, start: value });
    for (const [label, value] of formsOf("2095-06-07")) await create("assignment", "assignment.end." + label, recurring, { ...plan, end: value });
    const clocks = Object.entries({ minutes: "09:00", seconds: "09:00:00", "seconds-not-zero": "09:00:30" });
    for (const [label, startTime] of clocks) await create("assignment", "assignment.start-time." + label, recurring, { ...plan, startTime });
    const planned = await create("assignment", "assignment.plain", recurring, plan);
    for (const [label, startTime] of clocks) await call("owner", "assignment.update.start-time." + label, "PATCH", recurring + "/" + planned.id, { body: { ...weeks, hoursPerDay: 2, startTime, seriesUpdateOption: "THIS_ONE" } });
    for (const [label, start] of formsOf("2095-06-06")) {
        await call("owner", "assignment.update.start." + label, "PATCH", recurring + "/" + planned.id, { body: { ...weeks, start, hoursPerDay: 2, seriesUpdateOption: "THIS_ONE" } });
        const query = { start, end: "2095-06-09T00:00:00Z" };
        await call("owner", "assignments.start." + label, "GET", "/scheduling/assignments/all", { query: { ...PAGE, ...query } });
    }
    // Each form has a week of its own with an assignment before 08:00 UTC and one after it. The reply of the delete says which of them the publication reached.
    for (const [i, [label]] of formsOf(day).entries()) {
        const monday = dayAfter("2095-07-04", 7 * i), end = dayAfter(monday, 3) + "T00:00:00Z", [, start] = formsOf(monday)[i], made = [];
        for (const [part, first, clock] of [["before", 0, "T00:00:00Z"], ["after", 1, "T09:00:00Z"]]) {
            const { id } = await create("assignment", "publish." + label + "." + part, recurring, { ...plan, start: dayAfter(monday, first) + clock, end: dayAfter(monday, first) + (first ? "T18:00:00Z" : "T07:00:00Z") });
            made.push([part, id]);
        }
        await call("owner", "capacity.start." + label, "GET", "/scheduling/assignments/users/" + users.member + "/totals", { query: { start, end }, all: true });
        await call("owner", "publish.start." + label, "PUT", "/scheduling/assignments/publish", { body: { start, end, notifyUsers: false } });
        for (const [part, id] of made) await call("owner", "publish." + label + "." + part + ".delete", "DELETE", recurring + "/" + id, { query: { seriesUpdateOption: "THIS_ONE" } });
    }
    for (const [label, since] of formsOf("2016-02-01")) await call("owner", "rate.since." + label, "PUT", "/projects/" + project.id + "/users/" + users.owner + "/hourly-rate", { body: { amount: 1000, since } });

    const bill = (label, more) => ({ number: name("bill-" + label), clientId: client.id, currency: "USD", issuedDate: "2016-07-01T00:00:00Z", dueDate: "2016-07-15T00:00:00Z", ...more });
    for (const [label, issuedDate] of formsOf("2016-07-01")) await create("invoice", "invoice.issued." + label, "/invoices", bill("issued-" + label, { issuedDate }));
    for (const [label, dueDate] of formsOf("2016-07-15")) await create("invoice", "invoice.due." + label, "/invoices", bill("due-" + label, { dueDate }));
    const invoice = await create("invoice", "invoice", "/invoices", bill("plain")), at = "/invoices/" + invoice.id;
    await call("owner", "invoice.item", "POST", at + "/items", { body: { description: name("item"), itemType: "Service", quantity: 100, unitPrice: 10_000, applyTaxes: "NONE" } });
    for (const [label, paymentDate] of formsOf("2016-07-02")) await call("owner", "payment.date." + label, "POST", at + "/payments", { body: { amount: 100, paymentDate, note: name("payment-" + label) } });
    await call("owner", "payment.list", "GET", at + "/payments", { query: PAGE });
    // Each form has a day of its own with an entry before 08:00 UTC and a longer one after it: the quantity of the line tells which of them Clockify took.
    for (const [i, [label]] of formsOf(day).entries()) {
        const taken = dayAfter("2015-10-26", i), [, from] = formsOf(taken)[i];
        for (const [part, start, seconds] of [["before", "T07:00:00Z", 1800], ["after", "T09:00:00Z", HOURS]]) await create("entry", "import." + label + "." + part, entries, { ...note(part), start: taken + start, end: iso(Date.parse(taken + start) + seconds * 1000) });
        await call("owner", "import.from." + label, "POST", at + "/items/import", { body: { from, to: taken + "T23:59:59Z", importExpenses: false, roundTimeEntryDuration: false, projectFilter: oneOf(project.id), timeEntryGroupType: "SINGLE_ITEM" } });
    }
}

/**
 * The order of the list of holidays while it grows past 16: many holidays on two days, with names that differ only by capital letters. The list holds the
 * holidays of the workspace too, because its length decides the order. `idRanks` gives the place of each holiday in the order of the real IDs.
 */
async function manyHolidays({ call, make, name, users, roster }) {
    noNotices(roster);
    let made = 0;
    // The holiday of the workspace gets another name, day and people in the file. Its day stays later than those of the run.
    const known = new Set(), standIn = { name: "holiday of the workspace", userIds: [], userGroupIds: [], datePeriod: { startDate: "2020-01-01", endDate: "2020-01-01" } };
    const keep = (holidays) => holidays.map((holiday) => known.has(holiday.id) ? holiday : { ...holiday, ...standIn });
    const list = async (role, label, tail, query) => {
        const { data, row } = await call(role, label + ".after-" + made, "GET", tail, { query, all: true, keep }), ids = data.map(({ id }) => id).sort(), others = data.filter(({ id }) => !known.has(id));
        if (others.length > 1 || others.some(({ datePeriod }) => datePeriod.startDate <= "2020-01-01")) throw new Error("the workspace has other holidays than this topic expects");
        row.idRanks = data.map(({ id }) => ids.indexOf(id));
    };
    await list("owner", "list", "/holidays");
    const create = async (word, day) => {
        const { id } = await make("holiday", "owner", "create", { name: name(word), datePeriod: { startDate: day, endDate: day }, everyoneIncludingNew: false, users: oneOf(users.member), color: "#8BC34A", occursAnnually: false });
        known.add(id);
        made++;
        if ([13, 14, 15, 16, 17, 18, 22, 28, 32].includes(made)) await list("owner", "list", "/holidays");
    };
    for (let i = 0; i < 14; i++) for (const half of ["a", "A"]) await create("p" + String(i).padStart(2, "0") + half, "2014-08-13");
    for (const word of ["qb", "qa", "qB", "qA", "qc", "qAa", "qAA", "qaA"]) await create(word, "2014-08-20");
    for (const role of ["owner", "admin"]) await list(role, "list", "/holidays");
    await list("member", "list.assigned-to", "/holidays", { "assigned-to": users.member });
    await list("member", "in-period", "/holidays/in-period", { "assigned-to": users.member, start: "2014-08-01T00:00:00Z", end: "2014-08-31T23:59:59Z" });
}

/**
 * What the rows of a report say of a person's field. The value of one person stands in the profile of that person, and no topic changes a profile. So only
 * the default of the workspace is measured: before the field exists, with a default, with another one, without one, and while the field is not visible.
 */
async function personFieldsInReports({ call, make, claim, quiet, name, users, roster }) {
    noNotices(roster);
    const day = "2015-11-10", four = Object.values(users);
    await emptyRange(quiet, day, 1, [users.owner, users.member]);
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true }), category = await make("category", "owner", "category", { name: name("category") });
    const work = (role, label, clock) => make("entry", role, "entry." + label, { ...span(day + "T" + clock + ":00:00Z", HOURS), projectId: project.id, description: name(label), billable: true });
    const spend = (label) => make("expense", "member", "expense." + label, { amount: 10, date: day + "T00:00:00Z", notes: name(label), userId: users.member, categoryId: category.id, projectId: project.id, billable: true });
    await work("member", "member-before", "08");
    await work("owner", "owner-before", "10");
    await spend("before");
    const range = { ...reportOf(day, 1, oneOf(users.owner, users.member)), projects: oneOf(project.id) }, detailed = { ...range, detailedFilter: { page: 1, pageSize: 50 } };
    const { data: link } = await call("owner", "link", "POST", "/shared-reports", { body: { name: name("link"), type: "DETAILED", isPublic: false, filter: detailed } });
    claim("sharedReport", link.id, link.name);
    const read = async (label) => {
        await call("owner", label + ".people", "GET", "/users", { query: PAGE, all: true, keep: (list) => list.filter(({ id }) => four.includes(id)).map(({ id, customFields }) => ({ id, customFields })) });
        await call("owner", label + ".detailed", "POST", "/reports/detailed", { body: detailed, all: true });
        await call("owner", label + ".expenses", "POST", "/reports/expenses/detailed", { body: { ...range, page: 1, pageSize: 50 }, all: true });
        await call("owner", label + ".link", "GET", "/shared-reports/" + link.id, { query: { exportType: "JSON" }, outside: true, all: true });
    };
    await read("no-field");
    const shape = { name: name("place"), entityType: "USER", type: "TXT", status: "VISIBLE" }, field = await make("field", "owner", "field", { ...shape, workspaceDefaultValue: name("default") });
    await work("member", "member-after", "12");
    await spend("after");
    await read("default");
    for (const [label, filter] of Object.entries({ "the-default": { value: name("default") }, "another-value": { value: name("nobody") }, empty: { isEmpty: true }, "not-empty": { isEmpty: false } })) {
        await call("owner", "filter." + label, "POST", "/reports/detailed", { body: { ...detailed, userCustomFields: [{ id: field.id, type: "TXT", ...filter }] }, all: true });
    }
    for (const [label, change] of Object.entries({ "other-default": { workspaceDefaultValue: name("other") }, "no-default": { workspaceDefaultValue: null }, invisible: { status: "INVISIBLE", workspaceDefaultValue: name("default") }, inactive: { status: "INACTIVE", workspaceDefaultValue: name("default") } })) {
        await call("owner", label + ".field", "PUT", "/custom-fields/" + field.id, { body: { ...shape, ...change } });
        await read(label);
    }
}

/** `archived: null` in the update of a tag that is in use and of one that is archived: the second tells whether null keeps the state or takes it back. */
async function tagWithNull({ call, make, name }) {
    const tag = await make("tag", "owner", "tag", { name: name("tag") }), path = "/tags/" + tag.id;
    const update = async (label, archived) => {
        await call("owner", label, "PUT", path, { body: { name: name("tag"), archived } });
        await call("owner", label + ".get", "GET", path);
    };
    await update("in-use.null", null);
    await update("archived", true);
    await update("archived.null", null);
}

export const topics = {
    "user-field-values": { description: "What a detailed report, an expense report and the link of a shared report say of a person's field: before the field exists, with a default of the workspace, with another default, without one, and while the field is not visible. Also the filter of a report by such a field. No value of one person is set, because it stands in the profile of that person.",
        run: personFieldsInReports },
    "tag-null": { description: "The update of a tag with archived: null, for a tag that is in use and for an archived one, each with a read after it.",
        run: tagWithNull },
    "many-holidays": { description: "The order of the list of holidays while it grows from 13 holidays of the run to 36, most of them on one of two days, with names that differ only by capital letters. The lists hold the one holiday of the workspace too, because the length of the list decides the order; its name, day and people are replaced, and its day stays the latest. idRanks gives the place of each holiday in the order of the real IDs.",
        run: manyHolidays },
    "time-forms": { description: "The forms of a date and time that the API documents: with an offset and with parts of a second, in the start and the end of a time entry, a timer, a scheduling assignment and a list, and in the dates of a rate, an invoice, a payment and an import. The clock time of an assignment with and without seconds.",
        run: timeForms },
};
