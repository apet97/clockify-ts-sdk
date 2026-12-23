// Topics of whole-reply-probe.mjs about values that the API documents and that no other topic sends, such as the forms of a date and time,
// and about small cases that the builders of the twin asked for.
import { HOURS, PAGE, UNKNOWN, emptyRange, iso, noNotices, noTimers, nowPlus, oneOf, pause, reportOf, span } from "./whole-reply-helpers.mjs";
import { asker, daysFrom, policyBody, policyMaker, scope, submissions } from "./whole-reply-leave.mjs";
import { managerExpenses } from "./whole-reply-settings.mjs";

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

/**
 * The edges of a period in the schedule: does the day of its start and of its end count as a whole, or does the moment count, and whose day is it? Four
 * assignments of the member lie at the edges, all published. In August the zone of the owner is two hours ahead of UTC, the zone of the member.
 */
async function edgesOfAPeriod({ call, make, claim, name, users, roster }) {
    noNotices(roster);
    const base = "/scheduling/assignments", recurring = base + "/recurring", at = (index, clock) => dayAfter("2095-08-01", index) + "T" + clock;
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true });
    const plan = { userId: users.member, projectId: project.id, hoursPerDay: 2, note: name("plan") };
    const assign = async (label, start, end, more) => {
        const { status, data } = await call("owner", label, "POST", recurring, { body: { ...plan, start, end, ...more } });
        if (status === 201) for (const { id } of data) claim("assignment", id);
        return status === 201 ? data[0].id : undefined;
    };
    const remove = (label, id) => call("owner", label + ".delete", "DELETE", recurring + "/" + id, { query: { seriesUpdateOption: "THIS_ONE" } });
    await assign("day-before", at(0, "00:00:00Z"), at(0, "23:00:00Z"));
    await assign("first-day-early", at(1, "00:00:00Z"), at(1, "07:00:00Z"));
    await assign("last-day-late", at(2, "09:00:00Z"), at(2, "18:00:00Z"));
    await assign("day-after", at(3, "00:00:00Z"), at(3, "07:00:00Z"));
    await call("owner", "publish", "PUT", base + "/publish", { body: { start: at(0, "00:00:00Z"), end: at(4, "00:00:00Z"), notifyUsers: false } });
    for (const [label, start, end] of [["within-days", at(1, "08:00:00Z"), at(2, "08:00:00Z")], ["to-the-evening", at(1, "08:00:00Z"), at(2, "23:00:00Z")],
        ["within-days.milliseconds", at(1, "08:00:00.000Z"), at(2, "08:00:00.000Z")], ["within-days.offset", at(1, "10:00:00+02:00"), at(2, "10:00:00+02:00")]]) {
        const people = { start, end, page: 1, pageSize: 50, statusFilter: "ALL", userFilter: oneOf(users.member) };
        for (const role of ["owner", "member"]) {
            await call(role, label + ".person", "GET", base + "/users/" + users.member + "/totals", { query: { start, end }, all: true });
            await call(role, label + ".people", "POST", base + "/user-filter/totals", { body: people, all: true });
        }
        await call("owner", label + ".projects.get", "GET", base + "/projects/totals", { query: { ...PAGE, start, end } });
        await call("owner", label + ".projects.post", "POST", base + "/projects/totals", { body: { start, end, page: 1, pageSize: 50, statusFilter: "ALL" } });
        await call("owner", label + ".project", "GET", base + "/projects/totals/" + project.id, { query: { start, end }, all: true });
        await call("owner", label + ".all", "GET", base + "/all", { query: { ...PAGE, start, end } });
    }
    // The reply of the delete says whether a publication that ends earlier on the same day reached the draft.
    for (const [label, end] of [["before-it", at(8, "08:00:00Z")], ["before-it.milliseconds", at(8, "08:00:00.000Z")], ["within-it", at(8, "10:00:00Z")]]) {
        const id = await assign("draft." + label, at(8, "09:00:00Z"), at(8, "18:00:00Z"));
        await call("owner", "publish-to." + label, "PUT", base + "/publish", { body: { start: at(7, "00:00:00Z"), end, notifyUsers: false } });
        await remove("draft." + label, id);
    }
    for (const [label, start] of Object.entries({ day: at(15, "").slice(0, 10), "no-zone": at(15, "08:00:00"), "no-seconds": at(15, "08:00Z"), "one-digit": at(15, "08:00:00.5Z"), microseconds: at(15, "08:00:00.123456Z"),
        "offset-without-colon": at(15, "10:00:00+0200"), "no-such-day": "2095-02-30T08:00:00Z", "hour-24": at(15, "24:00:00Z") })) {
        await assign("form.start." + label, start, at(17, "18:00:00Z"));
        await call("owner", "form.person.start." + label, "GET", base + "/users/" + users.member + "/totals", { query: { start, end: at(18, "00:00:00Z") }, all: true });
    }
    for (const [label, startTime] of Object.entries({ "one-digit": "9:00", "hour-24": "24:00", empty: "", text: "zz" })) await assign("form.start-time." + label, at(15, "00:00:00Z"), at(16, "00:00:00Z"), { startTime });

    // Ten days with an early assignment of one hour and a late one of two, so that the hours of a day tell which of them a total counts.
    const day = (index, clock) => dayAfter("2095-09-05", index) + "T" + clock;
    for (let index = 0; index < 10; index++) {
        await assign("grid.early-" + index, day(index, "00:00:00Z"), day(index, "01:00:00Z"), { hoursPerDay: 1 });
        await assign("grid.late-" + index, day(index, "22:30:00Z"), day(index, "23:30:00Z"), { hoursPerDay: 2 });
    }
    await call("owner", "grid.publish", "PUT", base + "/publish", { body: { start: day(0, "00:00:00Z"), end: day(10, "00:00:00Z"), notifyUsers: false } });
    for (const [label, start, end] of [["whole-day", day(4, "00:00:00Z"), day(5, "00:00:00Z")], ["to-the-last-second", day(4, "00:00:00Z"), day(4, "23:59:59Z")], ["morning-to-morning", day(4, "08:00:00Z"), day(5, "08:00:00Z")],
        ["morning-to-evening", day(4, "08:00:00Z"), day(5, "23:00:00Z")], ["over-midnight", day(4, "23:00:00Z"), day(5, "01:00:00Z")], ["one-hour", day(4, "12:00:00Z"), day(4, "13:00:00Z")], ["day-of-the-owner", day(3, "22:00:00Z"), day(4, "22:00:00Z")],
        ["last-second-of-the-owner", day(3, "22:00:00Z"), day(4, "21:59:59Z")]]) {
        const query = { start, end }, people = { ...query, page: 1, pageSize: 50, statusFilter: "ALL", userFilter: oneOf(users.member) };
        for (const role of ["owner", "admin", "member"]) await call(role, "grid." + label + ".person", "GET", base + "/users/" + users.member + "/totals", { query, all: true });
        await call("owner", "grid." + label + ".people", "POST", base + "/user-filter/totals", { body: people, all: true });
        await call("owner", "grid." + label + ".projects", "GET", base + "/projects/totals", { query: { ...PAGE, ...query } });
        await call("owner", "grid." + label + ".project", "GET", base + "/projects/totals/" + project.id, { query, all: true });
        await call("owner", "grid." + label + ".all", "GET", base + "/all", { query: { ...PAGE, ...query } });
    }
    // The totals of a person cover whole weeks of the caller. Which end of a period takes in the next week, and which start the one before? The week of the
    // member starts on day 7 at midnight in UTC, and the week of the owner on day 2 at midnight in the owner's zone, two hours earlier.
    const totals = (role, label, start, end) => call(role, "week." + label + ".person", "GET", base + "/users/" + users.member + "/totals", { query: { start, end }, all: true });
    for (const [label, end] of [["next-midnight", day(7, "00:00:00Z")], ["next-hour-before", day(7, "09:00:00Z")], ["next-same-hour", day(7, "10:00:00Z")], ["next-hour-after", day(7, "11:00:00Z")], ["next-last-second", day(7, "23:59:59Z")], ["second-midnight", day(8, "00:00:00Z")], ["second-morning", day(8, "09:00:00Z")]])
        await totals("member", label, day(6, "10:00:00Z"), end);
    for (const [label, end] of [["next-midnight", day(1, "22:00:00Z")], ["next-hour-before", day(2, "09:00:00Z")], ["next-same-hour", day(2, "10:00:00Z")], ["next-hour-after", day(2, "11:00:00Z")], ["next-last-second", day(2, "21:59:59Z")], ["second-midnight", day(2, "22:00:00Z")], ["second-morning", day(3, "09:00:00Z")]])
        await totals("owner", label, day(1, "10:00:00Z"), end);
    for (const [label, start] of [["start-last-second", day(1, "21:59:59Z")], ["start-midnight", day(1, "22:00:00Z")]]) await totals("owner", label, start, day(4, "10:00:00Z"));
    for (const [label, start] of [["start-last-second", day(6, "23:59:59Z")], ["start-midnight", day(7, "00:00:00Z")]]) await totals("member", label, start, day(9, "10:00:00Z"));
    // Only the first day of a week, such as a Monday.
    await totals("member", "first-day", day(7, "00:00:00Z"), day(7, "23:59:59Z"));
    await totals("member", "first-day-at-work", day(7, "08:00:00Z"), day(7, "18:00:00Z"));
    await totals("owner", "first-day", day(1, "22:00:00Z"), day(2, "21:59:59Z"));
}

/**
 * Empty and blank names, because an add-on sends them for an empty form field. Each request goes out five times: Clockify can name either of two broken
 * rules. If Clockify takes one against expectation, the run deletes the new record, and a changed one gets its name back.
 */
async function emptyNames(run) {
    const { call, make, claim, name, users, roster } = run;
    noNotices(roster);
    const client = await make("client", "owner", "client", { name: name("client") });
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true }), at = "/projects/" + project.id;
    const task = await make("task", "owner", "task", { name: name("task") }, { tail: at + "/tasks" });
    const template = await make("project", "owner", "template", { name: name("template"), isPublic: true }), field = { type: "TXT", entityType: "TIMEENTRY", status: "INVISIBLE" };
    await call("owner", "template.mark", "PATCH", "/projects/" + template.id + "/template", { body: { isTemplate: true } });
    const holiday = { datePeriod: { startDate: "2015-10-20", endDate: "2015-10-20" }, everyoneIncludingNew: false, users: oneOf(users.member), color: "#8BC34A", occursAnnually: false };
    const policy = policyBody(run, "policy", { approve: { requiresApproval: false, specificMembers: false, teamManagers: false, userIds: [] } });
    const own = { field: await make("field", "owner", "field", { ...field, name: name("field") }), holiday: await make("holiday", "owner", "holiday", { ...holiday, name: name("holiday") }), policy: await make("policy", "owner", "policy", policy) };
    const kinds = [
        ["project", "/projects", { isPublic: true, billable: true }, project], ["task", at + "/tasks", {}, task], ["field", "/custom-fields", field, own.field],
        ["holiday", "/holidays", holiday, own.holiday], ["policy", "/time-off/policies", policy, own.policy], ["from-template", "/projects/from-template", { templateProjectId: template.id, isPublic: true, color: "#8BC34A" }],
    ];
    for (let round = 0; round < 5; round++) for (const [kind, tail, rest, existing] of kinds) for (const [label, text] of [["empty", ""], ["blank", "  "]]) {
        const made = await call("owner", kind + ".create." + label, "POST", tail, { body: { ...rest, name: text } });
        if (made.data?.id) claim(kind === "from-template" ? "project" : kind, made.data.id);
        if (!existing) continue;
        const changed = await call("owner", kind + ".update." + label, "PUT", tail + "/" + existing.id, { body: { ...rest, name: text } });
        if (changed.status < 300) await call("owner", kind + ".update.back", "PUT", tail + "/" + existing.id, { body: { ...rest, name: existing.name } });
    }
    await call("owner", "template.unmark", "PATCH", "/projects/" + template.id + "/template", { body: { isTemplate: false } });
    // The currency of an invoice: an empty text five times, and then other currencies than the one of the workspace.
    const invoice = async (label, currency) => {
        const { data } = await call("owner", "invoice.currency." + label, "POST", "/invoices", { body: { clientId: client.id, currency, number: name("invoice-" + label), issuedDate: "2015-10-01T00:00:00Z", dueDate: "2015-10-31T00:00:00Z" } });
        if (data?.id) claim("invoice", data.id);
        return data?.id;
    };
    for (let round = 0; round < 5; round++) await invoice("empty", "");
    for (const [label, currency] of Object.entries({ blank: "  ", "lower-case": "usd", unknown: "XXX", "two-letters": "US", euro: "EUR", dinar: "RSD" })) {
        const id = await invoice(label, currency);
        if (id) await call("owner", "invoice.get." + label, "GET", "/invoices/" + id);
    }
}

/**
 * The order of the list of assignments: two people, two projects, an assignment that began before the period, one that is written later, the documented sorts,
 * and pages. `idRanks` gives the place of each assignment in the order of the real IDs, which is not always the order in which they were made.
 */
async function assignmentsOrder({ call, make, claim, name, users, roster }) {
    noNotices(roster);
    const base = "/scheduling/assignments", recurring = base + "/recurring", at = (index, clock) => dayAfter("2095-10-03", index) + "T" + clock + "Z", ids = [];
    const later = await make("project", "owner", "project.b", { name: name("b"), isPublic: true, billable: true }), earlier = await make("project", "owner", "project.a", { name: name("a"), isPublic: true, billable: true });
    const assign = async (label, who, project, start, end) => {
        const { data } = await call("owner", label, "POST", recurring, { body: { userId: users[who], projectId: project.id, start, end, hoursPerDay: 2, note: name(label) } });
        for (const { id } of data) claim("assignment", id);
        ids.push(data[0].id);
        return data[0].id;
    };
    const list = async (label, query) => {
        const { data, row } = await call("owner", label, "GET", base + "/all", { query: { ...PAGE, start: at(1, "00:00:00"), end: at(4, "00:00:00"), ...query } }), order = [...ids].sort();
        row.idRanks = data.map(({ id }) => order.indexOf(id));
    };
    const first = await assign("day-1", "member", later, at(1, "00:00:00"), at(1, "07:00:00"));
    await assign("day-2", "member", earlier, at(2, "09:00:00"), at(2, "18:00:00"));
    await assign("day-3", "member", later, at(3, "00:00:00"), at(3, "07:00:00"));
    await assign("owner.day-1", "owner", earlier, at(1, "09:00:00"), at(1, "10:00:00"));
    await assign("owner.day-0", "owner", later, at(0, "09:00:00"), at(1, "10:00:00"));
    await list("list.without-the-long-one");
    await assign("day-0-to-2", "member", earlier, at(0, "00:00:00"), at(2, "12:00:00"));
    await list("list.with-the-long-one");
    await assign("day-1-later", "member", earlier, at(1, "10:00:00"), at(1, "12:00:00"));
    await list("list.with-a-second-of-day-1");
    await call("owner", "day-1.update", "PATCH", recurring + "/" + first, { body: { start: at(1, "00:00:00"), end: at(1, "07:00:00"), hoursPerDay: 3, seriesUpdateOption: "THIS_ONE" } });
    await list("list.after-the-update");
    await list("list.from-day-2", { start: at(2, "00:00:00") });
    await list("list.from-day-0", { start: at(0, "00:00:00") });
    for (const column of ["PROJECT", "USER", "ID"]) for (const order of ["ASCENDING", "DESCENDING"]) await list("list.sort." + column + "." + order, { "sort-column": column, "sort-order": order });
    await list("list.sort.only-column", { "sort-column": "PROJECT" });
    await list("list.sort.only-order", { "sort-order": "DESCENDING" });
    for (let round = 1; round < 3; round++) for (const size of ["3", "2", "7"]) for (const page of ["1", "2", "3", "4", "9"]) await list("list.pages-of-" + size + ".page-" + page + ".round-" + round, { page, "page-size": size });
    await list("list.pages-of-3.from-day-0", { page: "1", "page-size": "3", start: at(0, "00:00:00") });
    await list("list.pages-of-3.by-project", { page: "1", "page-size": "3", "sort-column": "PROJECT" });
    // Pages in the order of the person can repeat an assignment and leave another one out. Do pages in the order of the ID hold each one once?
    for (const size of ["2", "3"]) for (const page of ["1", "2", "3", "4"]) await list("list.pages-of-" + size + ".by-id.page-" + page, { page, "page-size": size, "sort-column": "ID" });
}

/**
 * Do the pages of a list hold each record exactly once? Seven records of each kind have the same rank where Clockify allows it, such as the same start or the
 * same date. Each list is read as a whole and in pages of two. `idRanks` gives the place of each record in the order of the real IDs.
 */
async function pageSizes({ call, make, quiet, name, users, roster }) {
    noNotices(roster);
    const day = "2015-12-14", start = day + "T08:00:00Z", seven = [0, 1, 2, 3, 4, 5, 6], letter = (index) => "gcaebdf"[index];
    await emptyRange(quiet, "2015-12-13", 4, [users.owner]);
    const client = await make("client", "owner", "client", { name: name("client") });
    const shape = { isPublic: true, billable: true, clientId: client.id }, projects = [], tasks = [], tags = [], clients = [], entries = [], expenses = [], invoices = [], payments = [];
    for (const index of seven) projects.push((await make("project", "owner", "project", { ...shape, name: name("project-" + letter(index)) })).id);
    const [first] = projects, category = await make("category", "owner", "category", { name: name("category") }), at = "/projects/" + first;
    for (const index of seven) {
        tasks.push((await make("task", "owner", "task", { name: name("task-" + letter(index)) }, { tail: at + "/tasks" })).id);
        tags.push((await make("tag", "owner", "tag", { name: name("tag-" + letter(index)) })).id);
        clients.push((await make("client", "owner", "client", { name: name("client-" + letter(index)) })).id);
        entries.push((await make("entry", "owner", "entry", { ...span(start, 600), projectId: first, description: name("entry-" + letter(index)), billable: true })).id);
        expenses.push((await make("expense", "owner", "expense", { amount: 10, date: day + "T00:00:00Z", notes: name("expense-" + letter(index)), userId: users.owner, categoryId: category.id, projectId: first, billable: true })).id);
        invoices.push((await make("invoice", "owner", "invoice", { number: name("invoice-" + letter(index)), clientId: client.id, currency: "USD", issuedDate: start, dueDate: start })).id);
    }
    const bill = "/invoices/" + invoices[0];
    await call("owner", "item", "POST", bill + "/items", { body: { description: name("item"), itemType: "Service", quantity: 100, unitPrice: 100_000, applyTaxes: "NONE" } });
    for (const index of seven) await call("owner", "payment", "POST", bill + "/payments", { body: { amount: 100, paymentDate: start, note: name("payment-" + letter(index)) } });
    payments.push(...(await quiet("owner", "GET", bill + "/payments", { query: PAGE })).data.map(({ id }) => id));

    const report = { dateRangeStart: "2015-12-13T00:00:00.000Z", dateRangeEnd: "2015-12-16T23:59:59.999Z", timeZone: "UTC", exportType: "JSON", users: oneOf(users.owner), projects: oneOf(first) };
    const lists = {
        entries: [entries, "GET", "/user/" + users.owner + "/time-entries", { project: first }, (list) => list], tasks: [tasks, "GET", at + "/tasks", {}, (list) => list],
        projects: [projects, "GET", "/projects", { name: name("project-") }, (list) => list], "projects-by-client": [projects, "GET", "/projects", { name: name("project-"), "sort-column": "CLIENT_NAME" }, (list) => list],
        tags: [tags, "GET", "/tags", { name: name("tag-") }, (list) => list], clients: [clients, "GET", "/clients", { name: name("client-") }, (list) => list],
        expenses: [expenses, "GET", "/expenses", { "user-id": users.owner }, ({ expenses: { expenses: list } }) => list], payments: [payments, "GET", bill + "/payments", {}, (list) => list],
        "invoices-of-the-client": [invoices, "POST", "/invoices/info", { clients: oneOf(client.id) }, ({ invoices: list }) => list],
        "report-detailed": [entries, "POST", "/reports/detailed", { ...report, detailedFilter: {} }, ({ timeentries }) => timeentries], "report-expenses": [expenses, "POST", "/reports/expenses/detailed", report, ({ expenses: list }) => list],
    };
    for (const [list, [ids, method, tail, rest, of]] of Object.entries(lists)) {
        const order = [...ids].sort();
        for (const [label, page, size] of [["whole", 1, 50], ["page-1", 1, 2], ["page-2", 2, 2], ["page-3", 3, 2], ["page-4", 4, 2], ["page-5", 5, 2]]) {
            const paged = method === "GET" ? { query: { ...rest, page: String(page), "page-size": String(size) } } : { body: rest.detailedFilter ? { ...rest, detailedFilter: { page, pageSize: size } } : { ...rest, page, pageSize: size } };
            const { data, status, row } = await call("owner", list + "." + label, method, tail, { ...paged, ...(tail.startsWith("/reports/") && { all: true }) });
            if (status === 200) row.idRanks = of(data).map(({ id, _id }) => order.indexOf(id ?? _id));
        }
    }
}

/**
 * An empty text, a blank one and null in the fields that an add-on may leave empty: names, notes, descriptions, numbers, addresses and IDs, in a new record and
 * in an existing one. Each value that Clockify takes is read again where the record can be read by its ID.
 */
async function emptyTexts(run) {
    const { call, make, claim, quiet, name, users, roster } = run;
    noNotices(roster);
    const day = "2015-11-23", ALL = { empty: "", blank: "  ", null: null }, NOTHING = { empty: "", null: null };
    await emptyRange(quiet, "2015-11-22", 12, [users.owner, users.member]);
    await noTimers(quiet, users);
    const client = await make("client", "owner", "client", { name: name("client") });
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true, clientId: client.id }), at = "/projects/" + project.id;
    const create = async (kind, label, tail, body, more) => {
        const answer = await call("owner", label, "POST", tail, { body }), made = [answer.data].flat();
        if (answer.status < 300) for (const { id, name: given } of made) claim(kind, id, given, more); // the removal of a client sends its name
        return answer.status < 300 ? made[0] : undefined;
    };
    /** `fields` names each field with the values to send. `id` is an existing record that takes the same values in an update; `reads` tells that it has a read by ID. */
    const send = async (kind, tail, body, fields, { id, fresh = true, reads = false, wrap = (more) => ({ ...body("kept"), ...more }) } = {}) => {
        for (const [field, values] of Object.entries(fields)) for (const [label, value] of Object.entries(values)) {
            const said = "." + field + "." + label;
            const made = fresh && await create(kind, kind + ".create" + said, tail, { ...body(field + "-" + label), [field]: value });
            if (made && reads) await call("owner", kind + ".created" + said, "GET", tail + "/" + made.id);
            if (!id) continue;
            const { status } = await call("owner", kind + ".update" + said, "PUT", tail + "/" + id, { body: wrap({ [field]: value }) });
            if (status === 200 && reads) await call("owner", kind + ".updated" + said, "GET", tail + "/" + id);
        }
    };
    const entry = (label) => ({ ...span(day + "T08:00:00Z", 600), description: name(label), projectId: project.id, billable: true }), first = await make("entry", "owner", "entry", entry("kept"));
    await send("entry", "/time-entries", entry, { description: ALL, taskId: NOTHING, tagIds: { "empty-list": [], null: null } }, { id: first.id, reads: true });
    for (const [label, description] of Object.entries(ALL)) {
        await create("entry", "entry-for-member.create.description." + label, "/user/" + users.member + "/time-entries", { ...entry(label), description });
        await call("owner", "entry.bulk-update.description." + label, "PUT", "/user/" + users.owner + "/time-entries", { body: [{ ...entry("kept"), id: first.id, description }] });
    }
    const person = (label) => ({ name: name("client-" + label) }), known = await make("client", "owner", "client.kept", person("kept"));
    await send("client", "/clients", person, { name: ALL, note: ALL, address: NOTHING, email: NOTHING }, { id: known.id, reads: true });
    const plan = (label) => ({ name: name("project-" + label), isPublic: true, billable: true, clientId: client.id }), second = await make("project", "owner", "project.kept", plan("kept"));
    await send("project", "/projects", plan, { name: { null: null }, note: ALL, clientId: NOTHING, color: NOTHING }, { id: second.id, reads: true });
    const step = (label) => ({ name: name("task-" + label) }), task = await make("task", "owner", "task.kept", step("kept"), { tail: at + "/tasks" });
    await send("task", at + "/tasks", step, { name: { null: null }, assigneeIds: { "empty-list": [], null: null }, estimate: NOTHING }, { id: task.id, reads: true });
    for (const [kind, tail, more = {}] of [["tag", "/tags"], ["group", "/user-groups"], ["category", "/expenses/categories"]]) {
        const body = (label) => ({ name: name(kind + "-" + label), ...more }), kept = await make(kind, "owner", kind + ".kept", body("kept"));
        await send(kind, tail, body, { name: ALL }, { id: kept.id });
    }
    const field = (label) => ({ name: name("field-" + label), type: "TXT", entityType: "TIMEENTRY", status: "INVISIBLE", description: name("described") }), own = await make("field", "owner", "field.kept", field("kept"));
    await send("field", "/custom-fields", field, { name: { null: null }, description: ALL }, { id: own.id });
    await send("field", "/custom-fields", field, { placeholder: NOTHING }, { id: own.id, fresh: false });
    const hook = (label) => ({ name: name(label).slice(-28), url: "https://example.invalid/zz-live", webhookEvent: "NEW_TAG", triggerSourceType: "WORKSPACE_ID", triggerSource: [] }), kept = await make("webhook", "owner", "webhook.kept", hook("kept"));
    await send("webhook", "/webhooks", hook, { name: ALL, url: ALL }, { id: kept.id });

    const period = { dateRangeStart: "2015-11-22T00:00:00.000Z", dateRangeEnd: "2015-11-28T23:59:59.999Z", users: oneOf(users.owner), projects: oneOf(project.id), exportType: "JSON" }, groups = ["PROJECT", "TIMEENTRY"];
    const shared = (label) => ({ name: name("link-" + label), type: "SUMMARY", isPublic: false, filter: { ...period, summaryFilter: { groups } } }), link = await make("sharedReport", "owner", "link.kept", shared("kept"));
    await send("sharedReport", "/shared-reports", shared, { name: ALL }, { id: link.id });
    for (const [label, more] of Object.entries({ plain: {}, empty: { description: "" }, blank: { description: "  " }, null: { description: null }, without: { withoutDescription: true }, "without-false": { withoutDescription: false } })) {
        for (const [report, filter] of [["detailed", { detailedFilter: { page: 1, pageSize: 50 } }], ["summary", { summaryFilter: { groups } }]]) await call("owner", "report." + report + ".description." + label, "POST", "/reports/" + report, { body: { ...period, ...filter, ...more }, all: true });
    }
    for (const label of ["description", "project", "task", "tags"]) await call("owner", "entries.empty-filter." + label, "GET", "/user/" + users.owner + "/time-entries", { query: { ...PAGE, start: "2015-11-22T00:00:00Z", end: "2015-11-29T00:00:00Z", [label]: "" } });

    const bill = (label) => ({ number: name("bill-" + label), clientId: client.id, currency: "USD", issuedDate: day + "T00:00:00Z", dueDate: day + "T00:00:00Z" }), invoice = await make("invoice", "owner", "invoice.kept", bill("kept")), paper = "/invoices/" + invoice.id;
    const whole = (more) => ({ ...bill("kept"), discountPercent: 0, taxPercent: 0, tax2Percent: 0, note: name("note"), subject: name("subject"), ...more });
    await send("invoice", "/invoices", bill, { number: { blank: "  ", null: null }, currency: { null: null }, clientId: NOTHING }, { reads: true });
    await send("invoice", "/invoices", bill, { number: { blank: "  ", null: null }, currency: ALL, note: ALL, subject: ALL, companyId: NOTHING }, { id: invoice.id, fresh: false, reads: true, wrap: whole });
    for (const [part, values] of Object.entries({ description: ALL, itemType: NOTHING })) for (const [label, value] of Object.entries(values)) {
        await call("owner", "item.create." + part + "." + label, "POST", paper + "/items", { body: { description: name("item"), itemType: "Service", quantity: 100, unitPrice: 100_000, applyTaxes: "NONE", [part]: value } });
    }
    for (const [label, note] of Object.entries(ALL)) await call("owner", "payment.create.note." + label, "POST", paper + "/payments", { body: { amount: 100, paymentDate: day + "T00:00:00Z", note } });
    await call("owner", "payments", "GET", paper + "/payments", { query: PAGE });
    const category = await make("category", "owner", "category", { name: name("spent") }), spent = (more) => ({ amount: 10, date: day + "T00:00:00Z", notes: name("notes"), userId: users.owner, categoryId: category.id, projectId: project.id, billable: true, ...more });
    for (const part of ["notes", "taskId", "projectId"]) await create("expense", "expense.create." + part + ".empty", "/expenses", spent({ [part]: "" }));
    await create("expense", "expense.create.notes.blank", "/expenses", spent({ notes: "  " }));

    // Planned work, time off and the balance of a policy.
    const work = { userId: users.member, projectId: project.id, start: "2095-11-14T00:00:00Z", end: "2095-11-15T00:00:00Z", hoursPerDay: 2, note: name("work") }, recurring = "/scheduling/assignments/recurring", planned = await create("assignment", "assignment.kept", recurring, work);
    for (const [part, values] of Object.entries({ note: ALL, taskId: NOTHING, startTime: { null: null } })) for (const [label, value] of Object.entries(values)) {
        await create("assignment", "assignment.create." + part + "." + label, recurring, { ...work, [part]: value });
        await call("owner", "assignment.update." + part + "." + label, "PATCH", recurring + "/" + planned.id, { body: { start: work.start, end: work.end, hoursPerDay: 2, note: name("work"), seriesUpdateOption: "THIS_ONE", [part]: value } });
    }
    const policy = await make("policy", "owner", "policy", policyBody(run, "policy", { timeUnit: "HOURS", approve: { requiresApproval: false, specificMembers: false, teamManagers: false, userIds: [] } })), asked = "/time-off/policies/" + policy.id;
    let hour = 8;
    for (const [label, note] of Object.entries({ ...ALL, missing: undefined })) for (const [role, tail] of [["member", "/requests"], ["owner", "/users/" + users.member + "/requests"]]) {
        const { data } = await call(role, "time-off." + (role === "owner" ? "for-member" : "own") + ".note." + label, "POST", asked + tail, { body: { note, timeOffPeriod: { period: { start: day + "T" + String(hour).padStart(2, "0") + ":00:00Z", end: day + "T" + String(hour).padStart(2, "0") + ":30:00Z" } } } });
        if (data?.id) claim("request", data.id, undefined, { policyId: policy.id });
        hour++;
    }
    const grants = "/time-off/balance/assignment";
    for (const [label, note] of Object.entries(ALL)) {
        await call("owner", "balance.set.note." + label, "PATCH", "/time-off/balance/policy/" + policy.id, { body: { note, userIds: [users.member], value: 1 } });
        await call("owner", "grant.create.note." + label, "POST", grants, { body: { note, userIds: [users.member], policyId: policy.id, balance: 2 } });
    }
    const { data: list } = await call("owner", "grants", "GET", grants + "/user/" + users.member + "/policy/" + policy.id);
    if (list?.[0]?.id) for (const [label, note] of Object.entries(ALL)) await call("owner", "grant.update.note." + label, "PUT", grants + "/" + list[0].id + "/user/" + users.member + "/policy/" + policy.id, { body: { note, balanceChange: 1 } });
    await call("owner", "grants.after", "GET", grants + "/user/" + users.member + "/policy/" + policy.id);
}

/**
 * null, or an empty list, in the fields of writes and filters that no recording sends so. Each request is a good one except for that field. It leaves out what
 * would change a person, a setting or the state of an approval, and the publication of planned work, because that can send a message to people.
 */
/** null in each field, and an empty list in those of `lists`. */
const NULLS = (fields, lists) => [...fields.map((field) => [field, "null", null, field]), ...lists.map((field) => [field, "empty-list", [], field + "-list"])];

const FIELDS = {
    boolean: "allowHalfDay allowNegativeBalance archived billable everyoneIncludingNew hasExpiration hasUnitPrice hydrated importExpenses includeNonWorkingDays invoiced isPublic isTemplate occursAnnually onlyAdminCanEdit remove repeat required roundTimeEntryDuration rounding sortByNewest strictSearch withoutDescription withoutNote",
    number: "amount balance balanceChange discountPercent exactAmount exactBalance greaterThanAmount greaterThanBalance hoursPerDay lessThanAmount lessThanBalance page pageSize priceInCents quantity tax2Percent taxPercent unitPrice value weeks",
    list: "allowedValues amounts assigneeIds ccEmails customFields expenseFieldsForDetailedGroup memberships statuses tagIds timeEntryFieldsForDetailedGroup timeEntryIds triggerSource userCustomFields userGroupIds userIds",
    object: "approve attendanceFilter automaticAccrual automaticTimeEntryCreation categories clients companies costRate datePeriod dateRange detailedFilter estimateReset expensesGroupBy expensesGroupType filter hourlyRate issueDate negativeBalance projectFilter projects recurringAssignment summaryFilter tags timeEstimate timeOffPeriod userFilter userGroupFilter userGroups users weeklyFilter",
};
/** The documented JSON type of a field: from the good body, or from its name. Six names have two types. */
function typeOfField(tail, good, field) {
    const value = good[field];
    if (value !== undefined && value !== null) return Array.isArray(value) ? "list" : typeof value;
    const isReport = tail.startsWith("/reports"), isProject = tail === "/projects";
    const both = { currency: isReport ? "object" : "string", estimate: isProject ? "object" : "string", tasks: isProject ? "list" : "object", budgetEstimate: tail.endsWith("/estimate") ? "object" : "number", ...(tail === "/time-off/requests" && { userGroups: "list" }) };
    return both[field] ?? Object.keys(FIELDS).find((type) => FIELDS[type].split(" ").includes(field)) ?? "string";
}
/**
 * A value of another JSON type in each field: true and a number as text, a word for both, a number for a text, one ID for a list, a list of IDs for a filter, and a
 * text for any other object. The text keeps the meaning of the good value, so that nothing is made for more people than the run's. A name stays a name.
 */
const OTHER_TYPES = (fields, lists, tail, good) => [...new Set([...fields, ...Object.keys(good)])].filter((field) => !/^(?:name|number|description|id)$/.test(field) && !(field === "note" && typeof good.note === "string")).flatMap((field) => {
    const type = typeOfField(tail, good, field), value = good[field], as = (kind, sent) => [field, kind, sent, field + "-" + kind];
    if (type === "boolean") return [as("as-text", String(value ?? false)), as("as-word", "zz")];
    if (type === "number") return [as("as-text", String(value ?? 2)), as("as-word", "zz")];
    if (type === "list") return [as("as-text", typeof value?.[0] === "string" ? value[0] : "zz")];
    if (type === "object") return [value?.ids ? as("as-list", value.ids) : as("as-text", "zz")];
    return [as("as-number", 5)];
});

const nullValues = (run) => fieldValues(run, NULLS);
const otherTypes = (run) => fieldValues(run, OTHER_TYPES);

/** Good requests of 60 operations. Each goes out once for each value that `valuesFor` puts into one of its fields. */
async function fieldValues(run, valuesFor) {
    const { call, make, claim, quiet, name, users, roster } = run;
    noNotices(roster);
    run.readable("Hours worked");
    run.readable("Expenses");
    const day = "2015-11-30", from = "2015-11-29T00:00:00.000Z", to = "2015-12-05T23:59:59.999Z", own = "/user/" + users.owner + "/time-entries";
    await emptyRange(quiet, "2015-11-29", 7, [users.owner, users.member]);
    await noTimers(quiet, users);
    const { data: before } = await quiet("owner", "POST", "/reports/detailed", { body: { dateRangeStart: from, dateRangeEnd: to, exportType: "JSON", detailedFilter: { page: 1, pageSize: 50 } } });
    if (before.timeentries?.length) throw new Error("somebody has time in the week of this topic");
    /** Sends the good body once for each value of a field. `kind` names what a success makes. `lists` are the fields that also take an empty list. */
    const each = async (label, method, tail, body, fields, { kind, more, lists = "", drop, after, ...options } = {}) => {
        for (const [field, suffix, value, mark] of valuesFor(fields.split(" "), lists.split(" ").filter(Boolean), tail, typeof body === "function" ? body("") : body)) {
            const said = label + "." + field + "." + suffix, good = typeof body === "function" ? body(mark) : body, sent = { ...good, [field]: value };
            const { status, data } = await call("owner", said, method, tail, { body: options.inList ? [sent] : sent, all: options.all?.(field) });
            if (status >= 300) continue;
            if (kind) for (const { id, name: given } of [data].flat()) {
                claim(kind, id, given, more);
                if (drop) await call("owner", said + ".delete", "DELETE", tail + "/" + id);
            }
            if (after) await after(said);
        }
    };
    const client = await make("client", "owner", "client", { name: name("client") }), project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true, clientId: client.id }), at = "/projects/" + project.id;
    const task = await make("task", "owner", "task", { name: name("task") }, { tail: at + "/tasks" });

    // Time entries. An update without an end may start the entry again, so the good body follows each update that is taken.
    const entry = (label) => ({ ...span(day + "T08:00:00Z", 600), description: name("entry-" + label), projectId: project.id, billable: true, type: "REGULAR" }), kept = await make("entry", "owner", "entry", entry("kept")), entries = "/time-entries", one = entries + "/" + kept.id;
    await each("entry.create", "POST", entries, entry, "billable end projectId start type customFields", { kind: "entry", drop: true });
    await each("entry-for-member.create", "POST", "/user/" + users.member + entries, entry, "billable projectId start tagIds taskId type customFields", { kind: "entry", lists: "customFields tagIds" });
    const back = (tail, body) => (said) => call("owner", said + ".back", "PUT", tail, { body });
    await each("entry.update", "PUT", one, entry("kept"), "billable customFields end projectId start type", { after: back(one, entry("kept")) });
    await each("entry.bulk-update", "PUT", own, { ...entry("kept"), id: kept.id }, "billable end id projectId start taskId", { inList: true, after: back(one, entry("kept")) });
    await each("entries.invoiced", "PATCH", entries + "/invoiced", { timeEntryIds: [kept.id], invoiced: false }, "invoiced"); // not the IDs: null could mean every entry
    await each("entries.batch", "POST", entries + "/batch", { timeEntryIds: [kept.id], hydrated: false }, "hydrated timeEntryIds");

    // Projects, tasks, clients and custom fields.
    const plan = (label) => ({ name: name("project-" + label), isPublic: true, billable: true, clientId: client.id });
    await each("project.create", "POST", "/projects", plan, "billable costRate estimate hourlyRate isPublic memberships tasks", { kind: "project", lists: "memberships tasks" });
    await each("project.update", "PUT", at, { name: project.name, isPublic: true, billable: true, clientId: client.id }, "archived billable isPublic");
    await each("project.estimate", "PATCH", at + "/estimate", { timeEstimate: { estimate: "PT10H", type: "MANUAL", active: true, resetOption: null }, budgetEstimate: { estimate: 0, type: "MANUAL", active: false, resetOption: null } }, "budgetEstimate estimateReset timeEstimate");
    await each("project.members", "POST", at + "/memberships", { userIds: [users.member], userGroups: { ids: [] }, remove: false }, "remove userGroups userIds");
    await each("project.memberships", "PATCH", at + "/memberships", { memberships: [{ userId: users.owner }, { userId: users.member }] }, "memberships userGroups");
    for (const rate of ["hourly-rate", "cost-rate"]) await each("member." + rate, "PUT", at + "/users/" + users.member + "/" + rate, { amount: 700, since: day + "T00:00:00Z" }, "since");
    const template = await make("project", "owner", "template", { name: name("template"), isPublic: true });
    await call("owner", "template.mark", "PATCH", "/projects/" + template.id + "/template", { body: { isTemplate: true } });
    await each("from-template", "POST", "/projects/from-template", (label) => ({ name: name("copy-" + label), templateProjectId: template.id, isPublic: true, color: "#8BC34A", clientId: client.id }), "clientId color isPublic name templateProjectId", { kind: "project" });
    await call("owner", "template.unmark", "PATCH", "/projects/" + template.id + "/template", { body: { isTemplate: false } });
    await each("task.create", "POST", at + "/tasks", (label) => ({ name: name("task-" + label) }), "assigneeId billable budgetEstimate id status userGroupIds", { lists: "userGroupIds" });
    await each("task.update", "PUT", at + "/tasks/" + task.id, { name: task.name }, "assigneeId billable budgetEstimate status userGroupIds", { lists: "userGroupIds" });
    await each("client.update", "PUT", "/clients/" + client.id, { name: client.name }, "archived ccEmails", { lists: "ccEmails" });
    const field = (label) => ({ name: name("field-" + label), type: "TXT", entityType: "TIMEENTRY", status: "INVISIBLE" }), shown = await make("field", "owner", "field", field("kept"));
    await each("field.create", "POST", "/custom-fields", field, "allowedValues entityType onlyAdminCanEdit placeholder required status type workspaceDefaultValue", { kind: "field", lists: "allowedValues", drop: true });
    await each("field.update", "PUT", "/custom-fields/" + shown.id, field("kept"), "allowedValues onlyAdminCanEdit required status type");
    await each("field.of-project", "PATCH", at + "/custom-fields/" + shown.id, { status: "INVISIBLE" }, "status");

    // Reports and the link of a report.
    const report = { dateRangeStart: from, dateRangeEnd: to, timeZone: "UTC", exportType: "JSON", users: oneOf(users.owner), projects: oneOf(project.id) }, groups = ["PROJECT", "TIMEENTRY"], page = { page: 1, pageSize: 50 };
    const COMMON = "amountShown amounts approvalState archived clients currency customFields dateFormat dateRangeEnd dateRangeStart dateRangeType exportType invoicingState projects rounding sortOrder tags tasks timeFormat timeZone userGroups userLocale users weekStart withoutDescription zoomLevel";
    for (const [kind, filter, fields] of [["detailed", { detailedFilter: page }, COMMON + " billable detailedFilter userCustomFields"], ["summary", { summaryFilter: { groups } }, COMMON + " billable summaryFilter userCustomFields"],
        ["weekly", { weeklyFilter: { group: "PROJECT", subgroup: "TIME" } }, COMMON + " billable description weeklyFilter userCustomFields"], ["attendance", { attendanceFilter: page }, COMMON + " attendanceFilter"]]) {
        await each("report." + kind, "POST", "/reports/" + kind, { ...report, ...filter }, fields, { lists: "amounts customFields" + (kind === "attendance" ? "" : " userCustomFields"), all: (part) => kind !== "attendance" || part !== "users" });
    }
    await each("report.expenses", "POST", "/reports/expenses/detailed", { ...report, ...page }, "approvalState categories clients currency dateRangeEnd dateRangeStart dateRangeType exportType invoicingState note page pageSize projects sortColumn sortOrder tasks timeZone userGroups userLocale users weekStart withoutNote zoomLevel", { all: (part) => part !== "users" });
    const shared = (label) => ({ name: name("link-" + label), type: "SUMMARY", isPublic: false, filter: { ...report, summaryFilter: { groups } } }), link = await make("sharedReport", "owner", "link", shared("kept"));
    await each("link.create", "POST", "/shared-reports", shared, "filter isPublic type", { kind: "sharedReport" });
    await each("link.update", "PUT", "/shared-reports/" + link.id, shared("kept"), "filter isPublic type");

    // Invoices.
    const bill = (label) => ({ number: name("bill-" + label), clientId: client.id, currency: "USD", issuedDate: day + "T00:00:00Z", dueDate: day + "T00:00:00Z" }), invoice = await make("invoice", "owner", "invoice", bill("kept")), paper = "/invoices/" + invoice.id;
    await each("invoice.create", "POST", "/invoices", bill, "dueDate issuedDate timeViewMode", { kind: "invoice" });
    await each("invoice.update", "PUT", paper, { ...bill("kept"), discountPercent: 0, taxPercent: 0, tax2Percent: 0, note: name("note"), subject: name("subject") }, "billFrom clientAddress clientId discountPercent dueDate issuedDate tax2Percent taxPercent taxType visibleZeroFields");
    await each("item.create", "POST", paper + "/items", { description: name("item"), itemType: "Service", quantity: 100, unitPrice: 100_000, applyTaxes: "NONE" }, "applyTaxes quantity unitPrice");
    await each("import", "POST", paper + "/items/import", { from: day + "T00:00:00Z", to: day + "T23:59:59Z", importExpenses: false, roundTimeEntryDuration: false, projectFilter: oneOf(project.id), timeEntryGroupType: "SINGLE_ITEM" },
        "expenseFieldsForDetailedGroup expensesGroupBy expensesGroupType from importExpenses projectFilter roundTimeEntryDuration timeEntryFieldsForDetailedGroup timeEntryGroupType timeEntryPrimaryGroupBy timeEntrySecondaryGroupBy to");
    await call("owner", "item.for-payment", "POST", paper + "/items", { body: { description: name("item"), itemType: "Service", quantity: 100, unitPrice: 100_000, applyTaxes: "NONE" } });
    await each("payment.create", "POST", paper + "/payments", { amount: 100, paymentDate: day + "T00:00:00Z", note: name("payment") }, "amount paymentDate");
    await each("invoice.status", "PATCH", paper + "/status", { invoiceStatus: "SENT" }, "invoiceStatus");
    await each("invoices", "POST", "/invoices/info", { clients: oneOf(client.id), page: 1, pageSize: 50 }, "companies exactAmount exactBalance greaterThanAmount greaterThanBalance invoiceNumber issueDate lessThanAmount lessThanBalance page pageSize sortColumn sortOrder statuses strictSearch", { lists: "statuses" });

    // Holidays, time off, planned work, webhooks, groups and people.
    const free = (label) => ({ name: name("holiday-" + label), datePeriod: { startDate: day, endDate: day }, everyoneIncludingNew: false, users: oneOf(users.member), color: "#8BC34A", occursAnnually: false }), holiday = await make("holiday", "owner", "holiday", free("kept"));
    await each("holiday.create", "POST", "/holidays", free, "color datePeriod everyoneIncludingNew name occursAnnually userGroups users", { kind: "holiday", drop: true });
    await each("holiday.update", "PUT", "/holidays/" + holiday.id, free("kept"), "color datePeriod everyoneIncludingNew name occursAnnually userGroups users");
    const FREE = { timeUnit: "HOURS", approve: { requiresApproval: false, specificMembers: false, teamManagers: false, userIds: [] } }, rule = (label) => policyBody(run, "policy-" + label, FREE), policy = await make("policy", "owner", "policy", rule("kept")), policies = "/time-off/policies";
    const POLICY = "allowHalfDay allowNegativeBalance approve archived automaticAccrual automaticTimeEntryCreation color everyoneIncludingNew hasExpiration icon name negativeBalance userGroups users";
    await each("policy.create", "POST", policies, rule, POLICY, { kind: "policy" });
    await each("policy.update", "PUT", policies + "/" + policy.id, rule("kept"), POLICY + " toilSyncMethod");
    for (const [label, tail] of [["own", "/requests"], ["for-member", "/users/" + users.member + "/requests"]]) await each("time-off." + label, "POST", policies + "/" + policy.id + tail, { note: name("away"), timeOffPeriod: null }, "timeOffPeriod", { kind: "request", more: { policyId: policy.id } });
    await each("time-off.list", "POST", "/time-off/requests", { start: from, end: to, page: 1, pageSize: 50, statuses: ["ALL"], users: [users.member] }, "end page pageSize start statuses userGroups users", { lists: "userGroups" });
    await each("balance.set", "PATCH", "/time-off/balance/policy/" + policy.id, { note: name("set"), userIds: [users.member], value: 1 }, "userIds value");
    const grants = "/time-off/balance/assignment", grant = { note: name("grant"), userIds: [users.member], policyId: policy.id, balance: 2 };
    await each("grant.create", "POST", grants, grant, "balance dateRange policyId userIds");
    const { data: granted } = await call("owner", "grants", "GET", grants + "/user/" + users.member + "/policy/" + policy.id);
    if (granted?.[0]?.id) await each("grant.update", "PUT", grants + "/" + granted[0].id + "/user/" + users.member + "/policy/" + policy.id, { note: name("grant"), balanceChange: 1 }, "balanceChange dateRange note");
    const work = { userId: users.member, projectId: project.id, start: "2095-11-21T00:00:00Z", end: "2095-11-22T00:00:00Z", hoursPerDay: 2, note: name("work") }, recurring = "/scheduling/assignments/recurring", planned = (await call("owner", "assignment", "POST", recurring, { body: work })).data;
    for (const { id } of planned) claim("assignment", id);
    await each("assignment.create", "POST", recurring, work, "billable hoursPerDay includeNonWorkingDays projectId recurringAssignment userId", { kind: "assignment" });
    await each("assignment.update", "PATCH", recurring + "/" + planned[0].id, { start: work.start, end: work.end, hoursPerDay: 2, note: name("work"), seriesUpdateOption: "THIS_ONE" }, "billable hoursPerDay includeNonWorkingDays seriesUpdateOption");
    await each("assignment.copy", "POST", "/scheduling/assignments/" + planned[0].id + "/copy", { userId: users.owner, seriesUpdateOption: "THIS_ONE" }, "seriesUpdateOption userId", { kind: "assignment" });
    const span95 = { start: "2095-11-20T00:00:00Z", end: "2095-11-27T00:00:00Z", page: 1, pageSize: 50 };
    await each("totals.projects", "POST", "/scheduling/assignments/projects/totals", { ...span95, search: name("project") }, "end page pageSize start statusFilter");
    await each("totals.people", "POST", "/scheduling/assignments/user-filter/totals", { ...span95, userFilter: oneOf(users.member) }, "end page pageSize search start statusFilter userGroupFilter");
    const hook = (label) => ({ name: name(label).slice(-28), url: "https://example.invalid/zz-live", webhookEvent: "NEW_TAG", triggerSourceType: "WORKSPACE_ID", triggerSource: [] }), listener = await make("webhook", "owner", "webhook", hook("kept"));
    await each("webhook.create", "POST", "/webhooks", hook, "triggerSource triggerSourceType webhookEvent", { kind: "webhook" });
    await each("webhook.update", "PUT", "/webhooks/" + listener.id, hook("kept"), "triggerSource triggerSourceType webhookEvent");
    await each("webhook.logs", "POST", "/webhooks/" + listener.id + "/logs", { from, to, sortByNewest: true, status: "ALL" }, "from sortByNewest status to");
    const group = await make("group", "owner", "group", { name: name("group") });
    await each("group.add", "POST", "/user-groups/" + group.id + "/users", { userId: users.member }, "userId");
    if (valuesFor === NULLS) return;
    const tag = await make("tag", "owner", "tag", { name: name("tag") });
    await each("tag.update", "PUT", "/tags/" + tag.id, { name: tag.name, archived: false }, "archived");
    await each("client.create", "POST", "/clients", (label) => ({ name: name("client-" + label) }), "address ccEmails email note", { kind: "client" });
    await each("category.create", "POST", "/expenses/categories", (label) => ({ name: name("category-" + label), hasUnitPrice: true, priceInCents: 100, unit: "km" }), "unit", { kind: "category" });
    await each("assignment.repeat", "PUT", "/scheduling/assignments/series/" + planned[0].id, { repeat: true, weeks: 2 }, "repeat weeks", { kind: "assignment" });
}

/**
 * The question of `pageSizes` for the lists of people, groups, policies, categories, custom fields, running entries, time off, balances, shared reports and
 * requests for approval. People and requests that are there already are only read, and the recorder drops them; `idRanks` still gives their places. No person of
 * the workspace has two managers, so that list cannot show it.
 */
async function pagesOfPeople(run) {
    const { call, make, claim, quiet, name, users, roster } = run;
    noNotices(roster);
    await noTimers(quiet, users);
    const day = "2015-12-14", team = oneOf(users.owner, users.admin, users.team_manager, users.member), free = { approve: { requiresApproval: false, specificMembers: false, teamManagers: false, userIds: [] } };
    await emptyRange(quiet, day, 1, team.ids);
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true });
    const report = { dateRangeStart: day + "T00:00:00.000Z", dateRangeEnd: day + "T23:59:59.999Z", exportType: "JSON", users: oneOf(users.owner), summaryFilter: { groups: ["PROJECT"] } };
    for (const letter of "gcaebdf") {
        await make("group", "owner", "group", { name: name("group-" + letter) });
        await make("category", "owner", "category", { name: name("category-" + letter) });
        await make("policy", "owner", "policy", policyBody(run, "policy-" + letter, free));
        await make("sharedReport", "owner", "link", { name: name("link-" + letter), type: "SUMMARY", isPublic: false, filter: report });
    }
    const days = await make("policy", "owner", "days", policyBody(run, "days", { ...free, users: team }));
    for (const role of ["owner", "admin", "team_manager", "member"]) {
        await make("entry", role, "timer", { start: day + "T08:00:00Z", description: name("timer"), projectId: project.id, billable: true });
        const { data } = await call(role, "away", "POST", "/time-off/policies/" + days.id + "/requests", { body: { note: name("away"), timeOffPeriod: daysFrom(day) } });
        if (data?.id) claim("request", data.id, undefined, { policyId: days.id });
    }

    const plain = (list) => list, id = ({ id: own }) => own;
    const lists = {
        ...Object.fromEntries([undefined, "ID", "NAME", "ACCESS", "COSTRATE"].map((column) => ["users" + (column ? "-by-" + column : ""), ["GET", "/users", { status: "ALL", ...(column && { "sort-column": column }) }, plain, id]])),
        "users-info": ["POST", "/users/info", {}, plain, id], groups: ["GET", "/user-groups", { name: name("group-") }, plain, id], "groups-by-ID": ["GET", "/user-groups", { name: name("group-"), "sort-column": "ID" }, plain, id],
        categories: ["GET", "/expenses/categories", { name: name("category-") }, ({ categories }) => categories, id], policies: ["GET", "/time-off/policies", { name: name("policy-") }, plain, id],
        fields: ["GET", "/custom-fields", {}, plain, id], running: ["GET", "/time-entries/status/in-progress", {}, plain, id],
        "time-off": ["POST", "/time-off/requests", { start: day + "T00:00:00Z", end: day + "T23:59:59Z", statuses: ["ALL"], users: team.ids }, ({ requests }) => requests, id],
        balances: ["GET", "/time-off/balance/policy/" + days.id, {}, ({ balances }) => balances, ({ userId }) => userId],
        links: ["GET", "/shared-reports", {}, ({ reports }) => reports, id],
        ...Object.fromEntries(["PENDING", "APPROVED", "WITHDRAWN_APPROVAL"].map((status) => ["approvals-" + status, ["GET", "/approval-requests", { status }, plain, ({ approvalRequest }) => approvalRequest.id]])),
    };
    for (const [list, [method, tail, rest, of, idOf]] of Object.entries(lists)) {
        const size = tail === "/shared-reports" ? "pageSize" : "page-size", paged = (page, count) => method === "GET" ? { query: { ...rest, page: String(page), [size]: String(count) } } : { body: { ...rest, page, pageSize: count } };
        const { data: all, status } = await quiet("owner", method, tail, paged(1, 200)), order = status === 200 ? of(all).map(idOf).sort() : [];
        const read = async (label, page, count) => {
            const { data, status: code, row } = await call("owner", list + "." + label, method, tail, { ...paged(page, count), ...(tail === "/approval-requests" && { more: { existing: true } }) });
            if (code === 200) row.idRanks = of(data).map((item) => order.indexOf(idOf(item)));
        };
        await read("whole", 1, 200);
        for (let page = 1; page <= Math.min(Math.ceil(order.length / 2) + 1, 12); page++) await read("page-" + page, page, 2);
    }
}

/** One moment, 08:00 UTC of a day, as the usual tools write it: `toISOString()`, `formatISO` and `format` of date-fns, an offset from `Intl`, and only a day. */
const TOOL_FORMS = {
    milliseconds: "T08:00:00.000Z", offset: "T10:00:00+02:00", "offset-milliseconds": "T10:00:00.000+02:00", "offset-no-colon": "T10:00:00+0200", "no-zone": "T08:00:00", "no-seconds": "T08:00Z", day: "",
    "part-of-a-second": "T08:00:00.750Z", nanoseconds: "T08:00:00.123456789Z",
};
const USUAL = Object.keys(TOOL_FORMS).slice(0, 7);
const eachForm = (day, forms = USUAL) => forms.map((form) => [form, day + TOOL_FORMS[form]]);

/** The forms of a date and time that tools write, in the operations whose recordings have only some of them. Most of the forms are refused somewhere. */
async function moreTimeForms(run) {
    const { call, make, claim, quiet, name, users, roster } = run;
    noNotices(roster);
    run.readable("Hours worked");
    run.readable("Expenses");
    const day = "2015-10-05", next = dayAfter(day), before = dayAfter(day, -1), entries = "/time-entries", own = "/user/" + users.owner + entries, RARE = ["offset-milliseconds", "offset-no-colon", "no-zone", "no-seconds"];
    await emptyRange(quiet, "2015-10-01", 45, [users.owner, users.member]);
    await noTimers(quiet, users);
    const create = async (kind, label, tail, body, more) => {
        const answer = await call("owner", label, "POST", tail, { body, ...more }), made = [answer.data].flat();
        if (answer.status < 300) for (const { id } of made) claim(kind, id);
        return answer.status < 300 ? made[0] : undefined;
    };
    const client = await make("client", "owner", "client", { name: name("client") });
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true, clientId: client.id });
    const note = (label) => ({ description: name(label), projectId: project.id, billable: true });

    // Time entries.
    for (const [form, start] of eachForm(day, RARE)) await create("entry", "entry.start." + form, entries, { ...note(form), start, end: next + "T06:00:00Z" });
    for (const [form, end] of eachForm(day, RARE)) await create("entry", "entry.end." + form, entries, { ...note(form), start: before + "T20:00:00Z", end });
    for (const [form, start] of eachForm(day, [...RARE, "day"])) await create("entry", "entry-for-member.start." + form, "/user/" + users.member + entries, { ...note(form), start, end: next + "T06:00:00Z" });
    for (const [form, end] of eachForm(day)) await create("entry", "entry-for-member.end." + form, "/user/" + users.member + entries, { ...note(form), start: before + "T20:00:00Z", end });
    const plain = { start: day + "T07:00:00Z", end: day + "T09:00:00Z", ...note("changed") }, { id } = await make("entry", "owner", "changed", plain), get = (label) => call("owner", label + ".get", "GET", entries + "/" + id);
    for (const [form, start] of eachForm(day, [...RARE, "day"])) await call("owner", "entry.update.start." + form, "PUT", entries + "/" + id, { body: { ...plain, start } });
    for (const [form, end] of eachForm(day, [...USUAL, "part-of-a-second", "nanoseconds"])) {
        const { status } = await call("owner", "entry.update.end." + form, "PUT", entries + "/" + id, { body: { ...plain, end } });
        if (status === 200) await get("entry.update.end." + form);
    }
    for (const [form, start] of eachForm(day, [...RARE, "day"])) await call("owner", "entry.bulk-update.start." + form, "PUT", own, { body: [{ ...plain, id, start }] });
    for (const [form, end] of eachForm(day, [...USUAL, "part-of-a-second"])) await call("owner", "entry.bulk-update.end." + form, "PUT", own, { body: [{ ...plain, id, end }] });
    for (const [form, end] of eachForm(day, RARE)) {
        await create("entry", "timer.start." + form, entries, { ...note("timer"), start: before + "T20:00:00Z" });
        const { status } = await call("owner", "timer.stop." + form, "PATCH", own, { body: { end } });
        if (status !== 200) await call("owner", "timer.stop.plain", "PATCH", own, { body: { end: day + "T08:00:00Z" } });
    }
    // The list reads a bound as a time of the owner, two hours ahead of UTC on this day. One entry starts exactly then, so a kept part of a second would leave it out or take it in.
    const listed = "2015-10-12", range = { ...PAGE, start: "2015-10-11T00:00:00Z", end: "2015-10-14T00:00:00Z" };
    for (const [label, start] of [["early", "T05:00:00Z"], ["exact", "T06:00:00Z"], ["late", "T09:00:00Z"]]) await make("entry", "owner", "listed." + label, { ...note(label), start: listed + start, end: listed + start.replace(":00:00", ":10:00") });
    for (const bound of ["start", "end"]) {
        await call("owner", "entries." + bound + ".plain", "GET", own, { query: { ...range, [bound]: listed + "T08:00:00Z" } });
        for (const [form, value] of eachForm(listed, [...RARE, "day", "part-of-a-second"])) await call("owner", "entries." + bound + "." + form, "GET", own, { query: { ...range, [bound]: value } });
    }
    for (const [form, value] of eachForm(listed, [...RARE, "day"])) await call("owner", "entries.week-before." + form, "GET", own, { query: { ...PAGE, "get-week-before": value } });

    // Reports, and the link of a report.
    const category = await make("category", "owner", "category", { name: name("category") }), spent = (label, date) => ({ amount: 10, date, notes: name(label), userId: users.owner, categoryId: category.id, projectId: project.id, billable: true });
    await make("expense", "owner", "listed.expense", spent("listed", listed + "T00:00:00Z"));
    const period = { dateRangeStart: "2015-10-11T00:00:00.000Z", dateRangeEnd: "2015-10-13T23:59:59.999Z", users: oneOf(users.owner), projects: oneOf(project.id), exportType: "JSON" };
    const reports = {
        detailed: { detailedFilter: { page: 1, pageSize: 50 } }, summary: { summaryFilter: { groups: ["PROJECT", "TIMEENTRY"] } }, "expenses/detailed": { page: 1, pageSize: 50 },
    };
    for (const [report, filter] of Object.entries(reports)) for (const bound of ["dateRangeStart", "dateRangeEnd"]) for (const [form, value] of eachForm(listed)) {
        await call("owner", "report." + report.split("/")[0] + "." + bound + "." + form, "POST", "/reports/" + report, { body: { ...period, ...filter, [bound]: value }, all: true });
    }
    // These two take only whole days, and the weekly report exactly seven of them.
    for (const [report, filter] of Object.entries({ weekly: { weeklyFilter: { group: "PROJECT", subgroup: "TIME" } }, attendance: { attendanceFilter: { page: 1, pageSize: 50 } } })) for (const [form, value] of eachForm(listed)) {
        const midnight = value.replace("T08", "T00").replace("T10", "T02");
        await call("owner", "report." + report + ".dateRangeStart." + form, "POST", "/reports/" + report, { body: { ...period, ...filter, timeZone: "UTC", dateRangeStart: midnight, dateRangeEnd: "2015-10-18T23:59:59.999Z" }, all: true });
    }
    const shared = (label, filter) => ({ name: name(label), type: "SUMMARY", isPublic: false, filter: { ...period, summaryFilter: { groups: ["PROJECT", "TIMEENTRY"] }, ...filter } });
    for (const bound of ["dateRangeStart", "dateRangeEnd"]) for (const [form, value] of eachForm(listed)) await create("sharedReport", "link.create." + bound + "." + form, "/shared-reports", shared("link-" + form, { [bound]: value }));
    const link = await create("sharedReport", "link", "/shared-reports", shared("link"));
    for (const [form, value] of eachForm(listed)) await call("owner", "link.update.dateRangeStart." + form, "PUT", "/shared-reports/" + link.id, { body: shared("link", { dateRangeStart: value }) });
    await call("owner", "link.update.back", "PUT", "/shared-reports/" + link.id, { body: shared("link") });
    for (const [form, value] of eachForm(listed)) await call("owner", "link.open." + form, "GET", "/shared-reports/" + link.id, { query: { exportType: "JSON", dateRangeStart: value, dateRangeEnd: period.dateRangeEnd }, outside: true, all: true });

    // Money: expenses, invoices, and the moment from which a rate holds.
    const EXACT = [...USUAL, "nanoseconds"];
    for (const [form, date] of eachForm(listed, EXACT)) await create("expense", "expense.date." + form, "/expenses", spent("dated-" + form, date));
    const expense = await make("expense", "owner", "expense", spent("expense", listed + "T00:00:00Z"));
    for (const [form, date] of eachForm(listed, EXACT)) await call("owner", "expense.update." + form, "PUT", "/expenses/" + expense.id, { body: { ...spent("expense", date), changeFields: "DATE" } });
    const bill = (label, more) => ({ number: name("bill-" + label), clientId: client.id, currency: "USD", issuedDate: "2016-07-01T00:00:00Z", dueDate: "2016-07-15T00:00:00Z", ...more });
    for (const [form, issuedDate] of eachForm("2016-07-01", RARE)) await create("invoice", "invoice.issued." + form, "/invoices", bill("issued-" + form, { issuedDate }));
    const invoice = await create("invoice", "invoice", "/invoices", bill("plain")), at = "/invoices/" + invoice.id;
    const paper = (more) => ({ ...bill("plain"), discountPercent: 0, taxPercent: 0, tax2Percent: 0, note: name("note"), subject: name("subject"), ...more });
    for (const [form, issuedDate] of eachForm("2016-07-01", EXACT)) await call("owner", "invoice.update.issued." + form, "PUT", at, { body: paper({ issuedDate }) });
    for (const [form, dueDate] of eachForm("2016-07-15", EXACT)) await call("owner", "invoice.update.due." + form, "PUT", at, { body: paper({ dueDate }) });
    await call("owner", "invoice.item", "POST", at + "/items", { body: { description: name("item"), itemType: "Service", quantity: 100, unitPrice: 100_000, applyTaxes: "NONE" } });
    for (const [form, paymentDate] of eachForm("2016-07-02", [...RARE, "day"])) await call("owner", "payment.date." + form, "POST", at + "/payments", { body: { amount: 100, paymentDate, note: name("payment-" + form) } });
    // The import reads a bound as a time of the owner, one hour ahead of UTC after 25 October. Each form has a day of its own with an entry that starts exactly then and a longer one later.
    const taken = async (index, label, bounds) => {
        const date = dayAfter("2015-10-26", index);
        for (const [part, start, seconds] of [["exact", "T07:00:00Z", 1800], ["later", "T09:00:00Z", HOURS]]) await make("entry", "owner", "import." + label + "." + part, { ...note(part), start: date + start, end: iso(Date.parse(date + start) + seconds * 1000) });
        await call("owner", "import." + label, "POST", at + "/items/import", { body: { from: date + "T00:00:00Z", to: date + "T23:59:59Z", ...bounds(date), importExpenses: false, roundTimeEntryDuration: false, projectFilter: oneOf(project.id), timeEntryGroupType: "SINGLE_ITEM" } });
    };
    let index = 0;
    await taken(index++, "to.plain", (date) => ({ to: date + "T08:00:00Z" }));
    for (const form of [...USUAL, "part-of-a-second"]) await taken(index++, "to." + form, (date) => ({ to: date + TOOL_FORMS[form] }));
    for (const form of [...RARE, "day"]) await taken(index++, "from." + form, (date) => ({ from: date + TOOL_FORMS[form] }));
    const shape = { name: name("project"), isPublic: true, billable: true, clientId: client.id }, path = "/projects/" + project.id;
    for (const [form, since] of eachForm("2015-12-01")) await call("owner", "project.since." + form, "PUT", path, { body: { ...shape, hourlyRate: { amount: 1000, since } } });
    for (const [form, since] of eachForm("2015-12-01")) await create("project", "new-project.since." + form, "/projects", { ...shape, name: name("since-" + form), costRate: { amount: 600, since } });
    await call("owner", "project.add-member", "POST", path + "/memberships", { body: { userIds: [users.member], remove: false } });
    for (const [form, since] of eachForm("2015-12-01")) await call("owner", "member-rate.since." + form, "PUT", path + "/users/" + users.member + "/cost-rate", { body: { amount: 700, since } });

    // Time off, holidays, planned work, requests for approval, changes and deliveries.
    const policy = await make("policy", "owner", "policy", policyBody(run, "policy", { timeUnit: "HOURS", approve: { requiresApproval: false, specificMembers: false, teamManagers: false, userIds: [] } }));
    for (const [form, start] of eachForm("2015-12-07")) {
        const { data } = await call("owner", "time-off-for-member.start." + form, "POST", "/time-off/policies/" + policy.id + "/users/" + users.member + "/requests", { body: { note: name("away-" + form), timeOffPeriod: { period: { start, end: "2015-12-07T12:00:00Z" } } } });
        if (data?.id) {
            claim("request", data.id, undefined, { policyId: policy.id });
            await call("owner", "time-off-for-member.start." + form + ".delete", "DELETE", "/time-off/policies/" + policy.id + "/requests/" + data.id);
        }
    }
    const holiday = (startDate, endDate = startDate) => ({ name: name("holiday"), datePeriod: { startDate, endDate }, everyoneIncludingNew: false, users: oneOf(users.member), color: "#8BC34A", occursAnnually: false });
    const DATES = ["milliseconds", "offset", "no-zone"];
    for (const [form, date] of [["seconds", "2015-12-21T08:00:00Z"], ...eachForm("2015-12-21", DATES)]) await create("holiday", "holiday." + form, "/holidays", holiday(date));
    const kept = await make("holiday", "owner", "holiday", holiday("2015-12-21"));
    for (const [form, date] of [["seconds", "2015-12-21T08:00:00Z"], ...eachForm("2015-12-21", DATES)]) await call("owner", "holiday.update." + form, "PUT", "/holidays/" + kept.id, { body: holiday(date) });
    const plan = { userId: users.member, projectId: project.id, start: "2095-11-07T00:00:00Z", end: "2095-11-09T00:00:00Z", hoursPerDay: 2, note: name("plan") }, planned = await create("assignment", "assignment", "/scheduling/assignments/recurring", plan);
    for (const [form, end] of eachForm("2095-11-08", [...USUAL, "part-of-a-second"])) await call("owner", "assignment.update.end." + form, "PATCH", "/scheduling/assignments/recurring/" + planned.id, { body: { start: plan.start, end, hoursPerDay: 2, seriesUpdateOption: "THIS_ONE" } });
    for (const bound of ["start", "end"]) for (const [form, value] of eachForm(listed)) await call("owner", "approvals." + bound + "." + form, "GET", "/approval-requests", { query: { ...PAGE, start: "2015-10-11T00:00:00Z", end: "2015-10-14T00:00:00Z", [bound]: value } });
    for (const list of ["created", "updated", "deleted"]) for (const bound of ["start", "end"]) for (const [form, value] of eachForm(listed)) await call("owner", "changes." + list + "." + bound + "." + form, "GET", "/entities/" + list, { query: { type: "TAGS", start: "2015-10-11T00:00:00Z", end: "2015-10-14T00:00:00Z", [bound]: value } });
    const hook = await make("webhook", "owner", "webhook", { name: name("w").slice(0, 30), url: "https://example.invalid/zz-live", webhookEvent: "NEW_TAG", triggerSourceType: "WORKSPACE_ID", triggerSource: [] });
    for (const bound of ["from", "to"]) for (const [form, value] of eachForm(listed)) await call("owner", "deliveries." + bound + "." + form, "POST", "/webhooks/" + hook.id + "/logs", { body: { sortByNewest: true, status: "ALL", from: "2015-10-11T00:00:00Z", to: "2015-10-14T00:00:00Z", [bound]: value } });
}

/** A team manager takes the own user out of a group in which he and the member are. For the member the refusal is recorded already. */
/** Each query parameter of each list, sent without a value (`?name=`), as a form with an empty field sends it. One record of each kind shows whether the filter then counts. */
async function emptyFilters(run) {
    const { call, make, quiet, name, users, roster } = run, { post } = submissions(run);
    noNotices(roster);
    await noTimers(quiet, users);
    const day = "2019-02-05", start = day + "T08:00:00Z", window = { start: day + "T00:00:00Z", end: dayAfter(day) + "T00:00:00Z" }, plan = { start: "2094-02-01T00:00:00Z", end: "2094-02-08T00:00:00Z" };
    await emptyRange(quiet, "2019-02-04", 7, [users.owner, users.member]);
    if ((await quiet("owner", "GET", "/scheduling/assignments/all", { query: { ...PAGE, ...plan } })).data.length) throw new Error("the period holds assignments already");
    const client = await make("client", "owner", "client", { name: name("client"), address: name("address"), note: name("note") }), category = await make("category", "owner", "category", { name: name("category") });
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true, clientId: client.id }), at = "/projects/" + project.id;
    const task = await make("task", "owner", "task", { name: name("task") }, { tail: at + "/tasks" }), tag = await make("tag", "owner", "tag", { name: name("tag") }), group = await make("group", "owner", "group", { name: name("group") });
    await call("owner", "group.add", "POST", "/user-groups/" + group.id + "/users", { body: { userId: users.owner } });
    const entry = await make("entry", "owner", "entry", { ...span(start, HOURS), description: name("entry"), projectId: project.id, taskId: task.id, tagIds: [tag.id], billable: true });
    await make("expense", "owner", "expense", { amount: 10, date: day + "T00:00:00Z", notes: name("expense"), userId: users.owner, categoryId: category.id, projectId: project.id, billable: true });
    const invoice = await make("invoice", "owner", "invoice", { number: name("invoice"), clientId: client.id, currency: "USD", issuedDate: start, dueDate: start }), bill = "/invoices/" + invoice.id;
    await call("owner", "item", "POST", bill + "/items", { body: { description: name("item"), itemType: "Service", quantity: 100, unitPrice: 100_000, applyTaxes: "NONE" } });
    await call("owner", "payment", "POST", bill + "/payments", { body: { amount: 100, paymentDate: start, note: name("payment") } });
    await make("field", "owner", "field", { name: name("field"), type: "TXT", entityType: "TIMEENTRY", status: "VISIBLE" });
    await make("holiday", "owner", "holiday", { name: name("holiday"), datePeriod: { startDate: day, endDate: day }, occursAnnually: false, ...scope(users.member) });
    const policy = await make("policy", "owner", "policy", policyBody(run, "policy", { users: oneOf(users.member) }));
    await make("assignment", "owner", "assignment", { userId: users.member, projectId: project.id, start: "2094-02-02T00:00:00Z", end: "2094-02-02T00:00:00Z", hoursPerDay: 2, note: name("plan"), published: false });
    const range = { dateRangeStart: day + "T00:00:00.000Z", dateRangeEnd: day + "T23:59:59.999Z" };
    const link = await make("sharedReport", "owner", "link", { name: name("link"), type: "SUMMARY", isPublic: true, filter: { ...range, exportType: "JSON", users: oneOf(users.owner), summaryFilter: { groups: ["PROJECT"] } } });
    await make("entry", "member", "entry.of-member", { ...span(start, HOURS), description: name("submitted"), projectId: project.id, billable: true });
    await post("member", "submit", "", { periodStart: "2019-02-04T00:00:00Z", period: "WEEKLY" });

    const ours = (list) => list.filter(({ id }) => Object.values(users).includes(id)), people = { all: true, keep: ours };
    const paging = ["page", "page-size"], sorting = ["sort-column", "sort-order"];
    const lists = [
        ["clients", "/clients", {}, ["name", "archived", "address", "note", ...sorting, ...paging]], ["categories", "/expenses/categories", {}, ["name", "archived", ...sorting, ...paging]],
        // The workspace has more projects than one page holds, so these come with the last name first.
        ["projects", "/projects", { "sort-column": "NAME", "sort-order": "DESCENDING" }, ["name", "strict-name-search", "archived", "billable", "clients", "contains-client", "client-status", "users", "contains-user", "user-status", "is-template", "hydrated", "access", "expense-limit", "expense-date", "userGroups", "contains-group", ...sorting, ...paging]],
        ["project", at, {}, ["hydrated", "custom-field-entity-type", "expense-limit", "expense-date"]], ["project-fields", at + "/custom-fields", {}, ["status", "entity-type", ...paging]],
        ["tasks", at + "/tasks", {}, ["name", "strict-name-search", "is-active", ...sorting, ...paging]], ["tags", "/tags", {}, ["name", "strict-name-search", "excluded-ids", "archived", ...sorting, ...paging]],
        ["entries", "/user/" + users.owner + "/time-entries", window, ["description", "start", "end", "project", "task", "tags", "project-required", "task-required", "hydrated", "in-progress", "get-week-before", ...paging]],
        ["entry", "/time-entries/" + entry.id, {}, ["hydrated", "consider-duration-format"]], ["running", "/time-entries/status/in-progress", {}, paging], ["expenses", "/expenses", {}, ["user-id", ...paging]],
        ["invoices", "/invoices", {}, ["statuses", ...sorting, ...paging]], ["payments", bill + "/payments", {}, paging], ["groups", "/user-groups", {}, ["project-id", "name", "includeTeamManagers", ...sorting, ...paging]],
        ["people", "/users", {}, ["email", "project-id", "status", "account-statuses", "name", "memberships", "include-roles", ...sorting, ...paging], people], ["managers", "/users/" + users.member + "/managers", {}, [...sorting, ...paging]],
        ["fields", "/custom-fields", {}, ["name", "status", "entity-type", ...paging]], ["holidays", "/holidays", {}, ["assigned-to", ...paging]], ["holidays-in-period", "/holidays/in-period", { "assigned-to": users.member, ...window }, ["assigned-to", "start", "end"]],
        // A policy for everybody takes the new group in, so it would count as a record of the run.
        ["policies", "/time-off/policies", {}, ["name", "status", ...sorting, ...paging], { all: true, keep: (list) => list.filter(({ id }) => id === policy.id) }], ["balances-of-policy", "/time-off/balance/policy/" + policy.id, {}, ["sort", "sort-order", ...paging]],
        ["balances-of-person", "/time-off/balance/user/" + users.member, {}, ["sort", "sort-order", ...paging]], ["assignments", "/scheduling/assignments/all", plan, ["name", "start", "end", ...sorting, ...paging]],
        ["project-totals", "/scheduling/assignments/projects/totals", plan, ["search", "start", "end", ...paging]], ["project-total", "/scheduling/assignments/projects/totals/" + project.id, plan, ["start", "end"], { all: true }],
        ["person-totals", "/scheduling/assignments/users/" + users.member + "/totals", plan, ["start", "end", ...paging], { all: true }], ["approvals", "/approval-requests", { status: "PENDING" }, ["status", "types", ...sorting, ...paging]],
        ["links", "/shared-reports", {}, ["sharedReportsFilter", "page", "pageSize"]], ["link", "/shared-reports/" + link.id, {}, ["exportType", "dateRangeStart", "dateRangeEnd", "sortColumn", "sortOrder", "page", "pageSize"], { all: true, outside: true }],
        ["webhooks", "/webhooks", {}, ["type"]], ["me", "/user", {}, ["include-memberships"], { all: true, outside: true, keep: (person) => ({ ...person, memberships: person.memberships?.length }) }],
    ];
    for (const [list, tail, base, parameters, more] of lists) {
        // A name that begins with zz comes last, so the page must be large enough for all records of the workspace.
        const whole = { ...base, ...(parameters.includes("page-size") && PAGE), ...(parameters.includes("pageSize") && list === "links" && { pageSize: "200" }) };
        await call("owner", list + ".plain", "GET", tail, { query: whole, ...more });
        for (const parameter of parameters) await call("owner", list + "." + parameter, "GET", tail, { query: { ...whole, [parameter]: "" }, ...more });
    }
}

async function ownGroup({ call, make, name, users }) {
    const group = await make("group", "owner", "group", { name: name("group") }), at = "/user-groups/" + group.id + "/users";
    const show = (label) => call("owner", label, "GET", "/user-groups", { query: { name: group.name } });
    for (const who of ["team_manager", "member"]) await call("owner", "add." + who, "POST", at, { body: { userId: users[who] } });
    await show("group.before");
    // A refused request goes out once more as the owner: only then does the refusal say something about the role.
    for (const [label, who] of [["leave", "team_manager"], ["remove-another", "member"]]) {
        if ((await call("team_manager", label, "DELETE", at + "/" + users[who])).status >= 300) await call("owner", label + ".as-owner", "DELETE", at + "/" + users[who]);
        await show("group.after-" + label);
    }
}

/**
 * Requests in a policy whose balances expire: with one day for 2028 and three days for 2027, a request for two days in 2027 and one for two days in 2029,
 * for which there is no balance. Then the same policy without a negative balance: two days, two more, and two in 2029. Each request goes again at the end.
 */
async function expiringBalances(run) {
    const { call, name, users, roster } = run, policy = policyMaker(run), ask = asker(run), grants = "/time-off/balance/assignment", person = users.member;
    noNotices(roster);
    for (const [kind, allowNegativeBalance, requests] of [["negative", true, [["2027", "2027-06-07"], ["2029", "2029-06-04"]]], ["not-negative", false, [["2027", "2027-06-07"], ["2027-again", "2027-06-14"], ["2028", "2028-06-05"], ["2029", "2029-06-04"]]]]) {
        const { id } = await policy(kind, { hasExpiration: true, allowNegativeBalance, approve: { requiresApproval: false, specificMembers: false, teamManagers: false, userIds: [] }, ...scope(person) });
        const read = async (label) => {
            await call("owner", kind + "." + label + ".assignments", "GET", grants + "/user/" + person + "/policy/" + id);
            await call("owner", kind + "." + label + ".of-person", "GET", "/time-off/balance/user/" + person, { query: PAGE });
            await call("owner", kind + "." + label + ".of-policy", "GET", "/time-off/balance/policy/" + id, { query: PAGE });
        };
        for (const [label, year, balance] of [["later-year", 2028, 1], ["first-year", 2027, 3]]) {
            await call("owner", kind + ".grant." + label, "POST", grants, { body: { note: name(label), userIds: [person], policyId: id, balance, dateRange: { start: year + "-01-01", end: year + "-12-31" } } });
        }
        await read("granted");
        const paths = [];
        for (const [label, start] of requests) {
            const path = await ask("member", kind + ".request." + label, id, daysFrom(start, 2), true);
            if (path) paths.push([label, path]);
            await read("after-" + label);
        }
        for (const [label, path] of paths) {
            await call("owner", kind + ".remove." + label, "DELETE", path);
            await read("without-" + label);
        }
    }
}

/** Bounds of the list of holidays in a period whose offset moves them to another day, for a holiday of the member on 2015-10-20, asked by the owner (Belgrade) and by the member (UTC). */
async function offsetDays({ call, make, name, users, roster }) {
    noNotices(roster);
    await make("holiday", "owner", "holiday", { name: name("holiday"), datePeriod: { startDate: "2015-10-20", endDate: "2015-10-20" }, occursAnnually: false, ...scope(users.member) });
    const before = "2015-10-18T00:00:00Z", after = "2015-10-23T00:00:00Z";
    for (const role of ["owner", "member"]) for (const [label, start, end] of [
        // The day in the text, and the day that the offset makes of it.
        ["end.19-is-20", before, "2015-10-19T20:00:00-05:00"], ["end.20-is-19", before, "2015-10-20T00:30:00+05:00"], ["end.20-is-19-late", before, "2015-10-20T00:30:00+02:00"], ["end.19-plain", before, "2015-10-19T20:00:00Z"], ["end.19-late", before, "2015-10-19T22:30:00Z"],
        ["start.20-is-21", "2015-10-20T23:00:00-05:00", after], ["start.21-is-20", "2015-10-21T01:00:00+05:00", after], ["start.21-is-20-late", "2015-10-21T00:30:00+02:00", after], ["start.21-plain", "2015-10-21T01:00:00Z", after], ["start.20-late", "2015-10-20T22:30:00Z", after],
        ["turned", "2015-10-20T10:00:00+02:00", "2015-10-19T10:00:00.123456789Z"], ["turned-by-the-offset", "2015-10-20T00:30:00+05:00", "2015-10-19T22:00:00Z"],
    ]) await call(role, "in-period." + label, "GET", "/holidays/in-period", { query: { "assigned-to": users.member, start, end } });
}

/**
 * Time and expenses of invoices in cases that no recording has: one of two imported entries is taken off, an invoice with an expense becomes void, an
 * invoiced entry is marked once more, an entry is marked without an invoice, an empty PDF as a receipt, and bounds with parts of a second.
 */
async function invoicedCases({ call, make, claim, quiet, name, users }) {
    const day = (n) => "2015-09-" + String(n).padStart(2, "0"), body = (from, to, more) => ({ from, to, importExpenses: false, roundTimeEntryDuration: false, projectFilter: oneOf(project.id), timeEntryGroupType: "SINGLE_ITEM", ...more });
    await emptyRange(quiet, day(7), 7, [users.owner]);
    const client = await make("client", "owner", "client", { name: name("client") }), category = await make("category", "owner", "category", { name: name("category") });
    const project = await make("project", "owner", "project", { name: name("project"), clientId: client.id, isPublic: true, billable: true, hourlyRate: { amount: 5000, since: "2015-01-01T00:00:00Z" } });
    const work = (label, start, seconds = 600) => make("entry", "owner", "entry." + label, { ...span(start, seconds), projectId: project.id, description: name(label), billable: true });
    const invoice = async (label) => "/invoices/" + (await make("invoice", "owner", "invoice." + label, { clientId: client.id, currency: "USD", number: name(label), issuedDate: "2015-09-30T00:00:00Z", dueDate: "2015-10-30T00:00:00Z" })).id;
    const load = (label, at, from, to, more) => call("owner", label, "POST", at + "/items/import", { body: body(from, to, more) }), show = (label, at) => call("owner", label, "GET", at);
    const mark = (label, invoiced, ...entries) => call("owner", label, "PATCH", "/time-entries/invoiced", { body: { timeEntryIds: entries.map(({ id }) => id), invoiced } });
    const report = (label, date) => call("owner", label, "POST", "/reports/detailed", { body: { ...reportOf(date, 1, oneOf(users.owner)), detailedFilter: { page: 1, pageSize: 50 } }, all: true });
    const whole = (date) => [date + "T00:00:00Z", date + "T23:59:59Z"], expenses = { importExpenses: true, expensesGroupType: "DETAILED", expenseFieldsForDetailedGroup: ["NOTE"] };

    // (a) Two entries in one line, and one of them is taken off.
    const first = await work("one-of-two", day(7) + "T08:00:00Z"), second = await work("two-of-two", day(7) + "T09:00:00Z", 1200), pair = await invoice("pair");
    await load("pair.import", pair, ...whole(day(7)));
    await show("pair.imported", pair);
    await mark("pair.take-off", false, first);
    await show("pair.taken-off", pair);
    await report("pair.report", day(7));
    await load("pair.import-again", pair, ...whole(day(7)));
    await show("pair.imported-again", pair);
    await mark("pair.take-off-both", false, first, second);
    await show("pair.both-taken-off", pair);

    // (b) An imported expense on an invoice that becomes void.
    const spent = await make("expense", "owner", "expense", { amount: 20, date: day(8) + "T00:00:00Z", notes: name("spent"), userId: users.owner, categoryId: category.id, projectId: project.id, billable: true });
    const late = await work("beside-the-expense", day(8) + "T08:00:00Z"), gone = await invoice("void"), next = await invoice("after-void");
    await load("void.import", gone, ...whole(day(8)), expenses);
    await show("void.imported", gone);
    await call("owner", "void.status", "PATCH", gone + "/status", { body: { invoiceStatus: "VOID" } });
    await show("void.after", gone);
    await call("owner", "void.expense", "GET", "/expenses/" + spent.id);
    await call("owner", "void.entry", "GET", "/time-entries/" + late.id);
    await report("void.report", day(8));
    await load("void.import-elsewhere", next, ...whole(day(8)), expenses);
    await show("void.imported-elsewhere", next);

    // (c) An invoiced entry is marked once more.
    const twice = await work("marked-twice", day(9) + "T08:00:00Z"), marked = await invoice("marked");
    await load("marked.import", marked, ...whole(day(9)));
    await report("marked.report", day(9));
    await mark("marked.once-more", true, twice);
    await report("marked.report-once-more", day(9));
    await show("marked.invoice", marked);

    // (d) An entry is marked without an invoice, and then an import over its day.
    const alone = await work("marked-alone", day(10) + "T08:00:00Z"), empty = await invoice("nothing-to-import");
    await mark("alone.mark", true, alone);
    await report("alone.report", day(10));
    await load("alone.import", empty, ...whole(day(10)));
    await show("alone.invoice", empty);
    await mark("alone.free", false, alone);
    await load("alone.import-freed", empty, ...whole(day(10)));
    await show("alone.invoice-freed", empty);

    // (e) An empty file as a receipt, in the types that a receipt can have.
    for (const [label, type] of [["pdf", "application/pdf"], ["jpeg", "image/jpeg"], ["png", "image/png"]]) {
        const { data } = await call("owner", "empty-" + label, "POST", "/expenses", { body: { amount: 10, date: day(9) + "T00:00:00Z", notes: name("empty-" + label), userId: users.owner, categoryId: category.id, projectId: project.id, billable: false, file: { name: "zz-receipt." + label, type, base64: "" } } });
        if (data?.id) claim("expense", data.id, data.notes);
    }

    // (f) Bounds of an import with parts of a second, around an entry that starts at 08:00:00.
    await work("on-the-second", day(11) + "T08:00:00Z");
    for (const [label, from, to] of [["to-nanoseconds", day(11) + "T00:00:00Z", day(11) + "T08:00:00.000000001Z"], ["to-exact", day(11) + "T00:00:00Z", day(11) + "T08:00:00Z"], ["from-nanoseconds", day(11) + "T08:00:00.000000001Z", day(11) + "T23:59:59Z"], ["from-part-of-a-second", day(11) + "T08:00:00.750Z", day(11) + "T23:59:59Z"]]) {
        const at = await invoice(label);
        await load("bounds." + label, at, from, to);
        await show("bounds." + label + ".invoice", at);
        const { data } = await quiet("owner", "GET", at);
        if (data?.items?.length) await call("owner", "bounds." + label + ".remove-line", "DELETE", at + "/items/" + data.items[0].order);
    }

    // (g) The bounds of the filter by the date of issue, in every form. All these invoices are issued on 2015-09-30T00:00:00Z.
    const from = "2015-09-30T00:00:00Z", to = "2015-09-30T23:59:59Z", issued = (label, start, end) => call("owner", "issued." + label, "POST", "/invoices/info", { body: { page: 1, pageSize: 50, clients: oneOf(client.id), issueDate: { "issue-date-start": start, "issue-date-end": end } } });
    for (const [label, start, end] of [["plain", from, to], ["start.nanoseconds", "2015-09-30T00:00:00.123456789Z", to], ["start.part-of-a-second", "2015-09-30T00:00:00.750Z", to], ["start.offset-east", "2015-09-30T00:00:00+02:00", to], ["start.offset-west", "2015-09-30T00:00:00-05:00", to], ["start.later-that-day", "2015-09-30T10:00:00Z", to],
        ["end.exact", "2015-09-29T00:00:00Z", from], ["end.nanoseconds", "2015-09-29T00:00:00Z", "2015-09-29T23:59:59.999999999Z"], ["end.offset-east", "2015-09-29T00:00:00Z", "2015-09-30T01:00:00+02:00"], ["end.offset-west", "2015-09-29T00:00:00Z", "2015-09-29T20:00:00-05:00"], ["turned", to, from], ["turned-later", "2015-10-02T00:00:00Z", "2015-10-01T00:00:00Z"], ["turned-around", "2015-10-02T00:00:00Z", "2015-09-29T00:00:00Z"], ["only-start", from, undefined], ["only-a-later-start", "2015-10-01T00:00:00Z", undefined], ["only-end", undefined, to], ["only-an-earlier-end", undefined, "2015-09-29T00:00:00Z"]]) await issued(label, start, end);
    for (const [form, start, end] of [["day", "2015-09-30", "2015-09-30"], ["no-zone", "2015-09-30T00:00:00", "2015-09-30T23:59:59"], ["no-seconds", "2015-09-30T00:00Z", "2015-09-30T23:59Z"], ["offset-without-colon", "2015-09-30T00:00:00+0200", "2015-09-30T23:59:59+0200"]]) {
        await issued("start." + form, start, to);
        await issued("end." + form, from, end);
        for (const time of [1, 2, 3]) await issued("both." + form + "." + time, start, end);
    }
}

/**
 * Which parts of a shared report does an update take? Each update changes one part and sends the others as they are stored. The read after it shows the whole stored
 * filter. When an update was taken, the first body goes out again, so that the next update also differs in one part.
 */
async function linkParts(run) {
    const { call, make, name, users } = run;
    const client = await make("client", "owner", "client", { name: name("client") });
    const [project, second] = [await make("project", "owner", "project", { name: name("project"), isPublic: true }), await make("project", "owner", "second-project", { name: name("second"), isPublic: true })];
    const task = await make("task", "owner", "task", { name: name("task") }, { tail: "/projects/" + project.id + "/tasks" }), tag = await make("tag", "owner", "tag", { name: name("tag") });
    const groups = ["PROJECT", "USER"], filter = { dateRangeStart: "2024-04-01T00:00:00.000Z", dateRangeEnd: "2024-04-07T23:59:59.999Z", exportType: "JSON", amountShown: "EARNED", timeZone: "UTC", projects: oneOf(project.id), summaryFilter: { groups } };
    const good = { name: name("parts"), type: "SUMMARY", isPublic: false, filter }, link = await make("sharedReport", "owner", "parts.create", good), at = "/shared-reports/" + link.id;
    const read = async (label, query = { exportType: "JSON" }) => {
        const { data } = await call("owner", label + ".read", "GET", at, { query, outside: true, all: true });
        return JSON.stringify([data.filters.type, data.filters.filter]);
    };
    let stored = await read("parts.create");
    const update = async (part, body, role = "owner") => {
        const label = "parts.update." + part, { status } = await call(role, label, "PUT", at, { body });
        const now = await read(label);
        if (now === stored) return;
        console.log("  taken: " + part + " " + status);
        await call("owner", label + ".back", "PUT", at, { body: good });
        stored = await read(label + ".back");
    };
    const { summaryFilter, ...rest } = filter;
    await update("type", { ...good, type: "DETAILED" });
    await update("type-with-its-filter", { ...good, type: "DETAILED", filter: { ...rest, detailedFilter: { page: 1, pageSize: 50 } } });
    const parts = {
        dateRangeStart: "2024-04-02T00:00:00.000Z", dateRangeEnd: "2024-04-06T23:59:59.999Z", projects: oneOf(second.id), clients: oneOf(client.id), users: oneOf(users.owner), billable: true,
        "summaryFilter.groups": { groups: ["USER", "PROJECT"] }, "summaryFilter.sortColumn": { groups, sortColumn: "DURATION" }, "summaryFilter.summaryChartType": { groups, summaryChartType: "PROJECT" },
        sortOrder: "ASCENDING", exportType: "CSV", amountShown: "COST", amounts: ["COST"], timeZone: "Europe/Belgrade", rounding: true, description: "zz-text", tags: { ...oneOf(tag.id), containedInTimeentry: "CONTAINS" },
        approvalState: "APPROVED", invoicingState: "INVOICED", zoomLevel: "MONTH", weekStart: "SUNDAY", tasks: oneOf(task.id), withoutDescription: true, dateRangeType: "LAST_WEEK", timeFormat: "HOUR12", dateFormat: "YYYY-MM-DD",
    };
    for (const [part, value] of Object.entries(parts)) {
        await update(part, { ...good, filter: { ...filter, [part.split(".")[0]]: value } });
        if (part === "exportType") await read("parts.update.exportType.no-query", {});
    }
    await update("dateRangeStart.by-admin", { ...good, filter: { ...filter, dateRangeStart: parts.dateRangeStart } }, "admin");
    await update("name-and-start-together", { ...good, name: name("parts-2"), fixedDate: true, filter: { ...filter, dateRangeStart: parts.dateRangeStart } });
    await update("name-alone", { name: name("parts-3") });
    // A name and the other fields beside the filter are taken. Does an update that leaves one of them out keep it?
    await update("for-member-and-fixed", { ...good, visibleToUsers: [users.member], fixedDate: true });
    await update("fixed-left-out", { ...good, visibleToUsers: [users.member] });
    await update("for-member-again", { ...good, visibleToUsers: [users.member], fixedDate: true });
    await update("people-left-out", { ...good, fixedDate: true });
}

/** Everyday requests that the twin answers with 501, because no recording has them. Each successful write is read back by an owner. */
async function everydayGaps(run) {
    const { call, make, claim, name, users, quiet } = run;
    await emptyRange(quiet, "2016-09-01", 30, [users.owner, users.member, users.team_manager]);
    const client = await make("client", "owner", "client", { name: name("client") }), tag = await make("tag", "owner", "tag", { name: name("tag") });
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true, clientId: client.id }), at = "/projects/" + project.id;
    const task = await make("task", "owner", "task", { name: name("task"), estimate: "PT2H", budgetEstimate: 900 }, { tail: at + "/tasks" });
    const group = await make("group", "owner", "group", { name: name("group") });
    await call("owner", "group.member", "POST", "/user-groups/" + group.id + "/users", { body: { userId: users.member } });
    const lower = ["member", "team_manager"];
    /** A create that may be refused. A record that it makes goes away at the end, and the owner reads it back. */
    const create = async (kind, role, label, tail, body, readBack) => {
        const { status, data } = await call(role, label, "POST", tail, { body });
        if (status < 200 || status > 299) return;
        const record = [data].flat()[0];
        claim(kind, record.id, body.name ?? body.description);
        if (readBack) await call("owner", label + ".read", "GET", tail + "/" + record.id);
        return record;
    };

    // Which parts of a new project count when a member or a team manager makes it, and does a rate take a currency?
    const parts = {
        "billable-true": { billable: true }, "billable-false": { billable: false }, "private-and-billable": { isPublic: false, billable: true }, client: { clientId: client.id }, color: { color: "#8BC34A" },
        note: { note: "zz-note" }, rate: { hourlyRate: { amount: 1200 } }, estimate: { estimate: { estimate: "PT3H", type: "MANUAL" } }, tasks: { tasks: [{ name: name("brought") }] },
        memberships: { memberships: [{ userId: users.owner, membershipStatus: "ACTIVE", membershipType: "PROJECT" }] },
    };
    for (const role of lower) {
        for (const [part, body] of Object.entries(parts)) await create("project", role, `project.${role}.${part}`, "/projects", { name: name(`${role}-${part}`), isPublic: true, ...body }, true);
    }
    await create("project", "owner", "project.owner.rate-with-currency", "/projects", { name: name("currency"), isPublic: true, hourlyRate: { amount: 1200, currency: "USD" } }, true);

    // The same question for a task, and for the end of a task that has a budget.
    for (const role of lower) {
        for (const [part, body] of Object.entries({ assignee: { assigneeIds: [users.member] }, group: { userGroupIds: [group.id] }, estimate: { estimate: "PT1H" }, budget: { budgetEstimate: 500 } })) {
            await create("task", role, `task.${role}.${part}`, at + "/tasks", { name: name(`${role}-${part}`), ...body }, true);
        }
        for (const [label, body] of Object.entries({ done: { status: "DONE", estimate: "PT2H", budgetEstimate: 900 }, "active-with-another-budget": { status: "ACTIVE", estimate: "PT2H", budgetEstimate: 700 } })) {
            await call(role, `task.${role}.${label}`, "PUT", at + "/tasks/" + task.id, { body: { name: task.name, ...body } });
            await call("owner", `task.${role}.${label}.read`, "GET", at + "/tasks/" + task.id);
        }
    }

    // A person who belongs to a private project only through a user group, and a task that this person may see but did not get.
    const hidden = await make("project", "owner", "private", { name: name("private"), isPublic: false }), inside = "/projects/" + hidden.id;
    const free = await make("task", "owner", "private.task", { name: name("free") }, { tail: inside + "/tasks" });
    await call("owner", "private.share", "POST", inside + "/memberships", { body: { userIds: [], userGroups: oneOf(group.id) } });
    for (const [label, body] of Object.entries({ assignees: { assigneeIds: [users.member] }, estimate: { estimate: "PT1H" }, done: { status: "DONE" } })) {
        await call("member", "private.by-group." + label, "PUT", inside + "/tasks/" + free.id, { body: { name: free.name, ...body } });
        await call("owner", `private.by-group.${label}.read`, "GET", inside + "/tasks/" + free.id);
    }

    // A project and its template, as people who do not administer see and use them.
    await call("owner", "template.mark", "PATCH", at + "/template", { body: { isTemplate: true } });
    for (const role of lower) await create("project", role, "template.copy." + role, "/projects/from-template", { name: name("copy-" + role), templateProjectId: project.id, isPublic: true });
    await call("owner", "template.unmark", "PATCH", at + "/template", { body: { isTemplate: false } });
    const category = await make("category", "owner", "category", { name: name("category") });
    await make("expense", "owner", "expense", { userId: users.owner, date: "2016-09-05T00:00:00Z", amount: "500", categoryId: category.id, projectId: project.id, billable: "true", notes: name("expense") });
    const mine = await make("entry", "member", "entry", { ...span("2016-09-05T08:00:00Z", HOURS), projectId: project.id, taskId: task.id, description: name("entry") });
    for (const role of ["owner", ...lower]) {
        await call(role, "hydrated.project." + role, "GET", at, { query: { hydrated: "true" } });
        await call(role, "hydrated.list." + role, "GET", "/projects", { query: { hydrated: "true", name: project.name } });
    }

    // Custom fields as a text in the update of many entries. The update of one entry has its recorded 400.
    await call("member", "entries.fields-as-text", "PUT", "/user/" + users.member + "/time-entries", { body: [{ id: mine.id, ...span("2016-09-05T08:00:00Z", HOURS), projectId: project.id, customFields: "zz-text" }] });
    await call("owner", "entries.fields-as-text.read", "GET", "/time-entries/" + mine.id);

    // The people of a user group, and a client by a part of its name with strict-name-search.
    for (const [label, userGroups] of Object.entries({ one: [group.id], none: [], unknown: [UNKNOWN] })) await call("owner", "people.group-" + label, "POST", "/users/info", { body: { userGroups, page: 1, pageSize: 200 }, all: true, keep: (people) => people.map(({ id }) => ({ id })) });
    await make("client", "owner", "client-longer", { name: name("client") + "-longer" });
    for (const strict of ["true", "false"]) await call("owner", "clients.strict-" + strict, "GET", "/clients", { query: { name: name("client"), "strict-name-search": strict } });

    // A new shared report with one more part in its filter, with a value and with null. The reply of the create shows what Clockify stores, and the link shows what it reads.
    const groups = ["PROJECT", "USER"], filter = { ...reportOf("2016-09-01", 30, oneOf(users.owner, users.member)), exportType: "JSON", summaryFilter: { groups } };
    const more = {
        clients: oneOf(client.id), tags: { ...oneOf(tag.id), containedInTimeentry: "CONTAINS" }, tasks: oneOf(task.id), userGroups: oneOf(group.id), billable: true, description: "zz-", withoutDescription: false,
        rounding: true, sortOrder: "ASCENDING", amounts: ["EARNED"], approvalState: "UNAPPROVED", invoicingState: "UNINVOICED", currency: oneOf("USD"), weekStart: "MONDAY", dateRangeType: "ABSOLUTE", archived: false,
        zoomLevel: "WEEK", timeFormat: "HOUR24", dateFormat: "YYYY-MM-DD",
    };
    for (const [part, value] of Object.entries(more)) {
        for (const [form, sent] of [["value", value], ["null", null]]) {
            const label = `link.${part}.${form}`, link = await create("sharedReport", "owner", label, "/shared-reports", { name: name(`link-${part}-${form}`), type: "SUMMARY", isPublic: false, filter: { ...filter, [part]: sent } });
            if (link) await call("owner", label + ".read", "GET", "/shared-reports/" + link.id, { query: { exportType: "JSON" }, outside: true, all: true });
        }
    }
}

/** Two estimates of one project, each with its own reset. What does an estimate keep when the update leaves it out, and what does an inactive one keep? */
async function estimatesLeftOut(run) {
    const { call, make, name } = run;
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true }), at = "/projects/" + project.id;
    const time = (resetOption) => ({ estimate: "PT10H", type: "MANUAL", active: true, ...(resetOption && { resetOption }) }), budget = (estimate, resetOption) => ({ estimate, type: "MANUAL", active: true, ...(resetOption && { resetOption }) });
    for (const [label, body] of [
        ["time-monthly", { timeEstimate: time("MONTHLY") }],
        ["budget-monthly.time-left-out", { budgetEstimate: budget(100_000, "MONTHLY") }],
        ["time-no-reset.budget-left-out", { timeEstimate: time() }],
        ["time-weekly.budget-left-out", { timeEstimate: time("WEEKLY") }],
        ["budget-active.time-inactive", { budgetEstimate: budget(100_000), timeEstimate: { active: false } }],
        ["budget-changed.time-left-out", { budgetEstimate: budget(200_000) }],
        ["budget-weekly.time-left-out", { budgetEstimate: budget(200_000, "WEEKLY") }],
        ["time-active.budget-inactive", { timeEstimate: time(), budgetEstimate: { active: false } }],
        ["time-again.budget-left-out", { timeEstimate: time("MONTHLY") }],
    ]) {
        await call("owner", "estimate." + label, "PATCH", at + "/estimate", { body });
        await call("owner", "estimate." + label + ".read", "GET", at);
    }
}

/** Time on a project without a client, beside time on a project that has one: what do the groups of a report say of it? */
async function groupWithoutClient(run) {
    const { call, make, quiet, name, users } = run;
    const day = "2015-12-07", range = { ...reportOf("2015-12-06", 7), exportType: "JSON" };
    await emptyRange(quiet, "2015-12-06", 7, [users.owner, users.member]);
    const { data: before } = await quiet("owner", "POST", "/reports/detailed", { body: { ...range, detailedFilter: { page: 1, pageSize: 50 } } });
    if (before.timeentries?.length) throw new Error("somebody has time in the week of this topic");
    const client = await make("client", "owner", "client", { name: name("client") });
    const without = await make("project", "owner", "project.without-client", { name: name("without-client"), isPublic: true, billable: true }), having = await make("project", "owner", "project.with-client", { name: name("with-client"), isPublic: true, billable: true, clientId: client.id });
    const entry = (label, projectId, hour) => make("entry", "owner", "entry." + label, { ...span(day + "T" + hour + ":00:00Z", 3600), description: name(label), projectId, billable: true });
    await entry("without-client", without.id, "10");
    await entry("with-client", having.id, "08");
    const ask = (label, report, filter, more) => call("owner", "report." + label, "POST", "/reports/" + report, { body: { ...range, ...filter, ...more }, all: true });
    for (const groups of [["CLIENT"], ["CLIENT", "PROJECT"], ["PROJECT", "TASK"], ["PROJECT"]]) await ask("summary.by-" + groups.join("-"), "summary", { summaryFilter: { groups } });
    for (const sortOrder of ["ASCENDING", "DESCENDING"]) await ask("summary.by-CLIENT.by-name." + sortOrder, "summary", { summaryFilter: { groups: ["CLIENT"], sortColumn: "GROUP" } }, { sortOrder });
    await ask("summary.by-CLIENT.only-without", "summary", { summaryFilter: { groups: ["CLIENT", "PROJECT"] } }, { projects: oneOf(without.id) });
    await ask("weekly.by-CLIENT", "weekly", { weeklyFilter: { group: "CLIENT", subgroup: "TIME" } });
    await ask("detailed", "detailed", { detailedFilter: { page: 1, pageSize: 50 } });
}

/** The two times of an entry in one second, or in two seconds with less than a second between them. */
const CLOSE_TIMES = { "end-has-more": ["0.200Z", "0.900Z"], "end-has-less": ["0.900Z", "0.200Z"], "next-second": ["0.900Z", "1.100Z"] };

/** A timer that starts and stops within one second, and every other write that takes both times of an entry. Each case has a day of its own. */
async function timesOfOneSecond(run) {
    const { call, make, claim, quiet, name, users } = run, first = "2015-12-14", entries = "/time-entries";
    await emptyRange(quiet, first, 14, [users.owner, users.member]);
    await noTimers(quiet, users);
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true });
    const text = (label) => ({ description: name(label), projectId: project.id, billable: true });
    const at = (day, second) => day + "T10:00:0" + second;
    const create = async (role, label, tail, body) => {
        const { status, data } = await call(role, label, "POST", tail, { body });
        if (status === 201) claim("entry", data.id);
        return status === 201 ? data.id : undefined;
    };
    const read = (role, label, id) => call(role, label + ".read", "GET", entries + "/" + id);
    // The owner reads the reports: a member may not see amounts.
    const report = (label, day, person) => call("owner", label + ".report", "POST", "/reports/detailed", { body: { ...reportOf(day, 1, oneOf(person)), detailedFilter: { page: 1, pageSize: 50 } }, all: true });

    for (const role of ["owner", "member"]) {
        const own = "/user/" + users[role] + entries;
        let days = 0;
        for (const [pair, [start, end]] of Object.entries({ ...CLOSE_TIMES, "no-part": ["0.000Z", "0.000Z"] })) {
            const day = dayAfter(first, days++), label = "timer.of-" + role + "." + pair, id = await create(role, label + ".start", entries, { ...text(pair), start: at(day, start) });
            await read(role, label + ".start", id);
            const { status } = await call(role, label + ".stop", "PATCH", own, { body: { end: at(day, end) } });
            await read(role, label + ".stop", id);
            if (status !== 200) await call(role, label + ".stop-later", "PATCH", own, { body: { end: day + "T11:00:00Z" } });
            await report(label, day, users[role]);
        }
        for (const [pair, [start, end]] of Object.entries(CLOSE_TIMES)) {
            const day = dayAfter(first, days++), label = "create.by-" + role + "." + pair, id = await create(role, label, entries, { ...text(pair), start: at(day, start), end: at(day, end) });
            if (id) await read(role, label, id);
            if (id) await report(label, day, users[role]);
        }
    }

    // An update and a bulk update of the same entry. What an update keeps depends on the times that the entry has, so each case names both.
    const day = dayAfter(first, 7), plain = { ...text("changed"), ...span(day + "T08:00:00Z", HOURS) }, { id } = await make("entry", "owner", "changed", plain);
    const send = (label, times, bulk) => call("owner", label, "PUT", bulk ? "/user/" + users.owner + entries : entries + "/" + id, { body: bulk ? [{ ...plain, ...times, id }] : { ...plain, ...times } });
    const back = () => send("update.back", {});
    const change = async (label, times, bulk) => {
        await send(label, times, bulk);
        await read("owner", label, id);
        await report(label, day, users.owner);
    };
    for (const [pair, [start, end]] of Object.entries(CLOSE_TIMES)) for (const [label, bulk] of [["update.", false], ["bulk-update.", true]]) {
        await change(label + pair, { start: at(day, start), end: at(day, end) }, bulk);
        await back();
    }
    const start = day + "T08:00:00.750Z", end = day + "T09:00:00.250Z", later = day + "T09:30:00Z";
    await change("update.only-start-changes", { start });
    await change("update.only-end-changes", { start, end: later });
    await back();
    await change("update.both-change", { start, end: later });
    await change("bulk-update.both-have-a-part", { start, end }, true);
    await change("update.nothing-changes", { start, end });
    await change("bulk-update.both-have-a-part-again", { start, end }, true);
    await change("update.only-start-changes.end-has-a-part", { start: day + "T08:10:00.500Z", end });

    for (const [i, [pair, [start, end]]] of Object.entries(CLOSE_TIMES).entries()) {
        const later = dayAfter(first, 8 + i), label = "for-member." + pair, made = await create("owner", label, "/user/" + users.member + entries, { ...text(pair), start: at(later, start), end: at(later, end) });
        if (made) await read("owner", label, made);
        if (made) await report(label, later, users.member);
    }
}

/** What a bulk update of time entries does to a field that it leaves out, and with an archived tag that the entry has. A read stands before and after each update. */
async function bulkUpdateLeftOut(run) {
    const { call, make, quiet, name, users } = run, day = "2016-01-04";
    await emptyRange(quiet, day, 1, [users.owner]);
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true }), task = await make("task", "owner", "task", { name: name("task") }, { tail: "/projects/" + project.id + "/tasks" });
    const kept = await make("tag", "owner", "tag", { name: name("tag") }), old = await make("tag", "owner", "tag.old", { name: name("old") });
    const field = await make("field", "owner", "field", { name: name("field"), type: "TXT", entityType: "TIMEENTRY", status: "VISIBLE", workspaceDefaultValue: name("default") });
    const whole = { ...span(day + "T08:00:00Z", HOURS), description: name("entry"), projectId: project.id, taskId: task.id, tagIds: [kept.id, old.id], billable: true, customFields: [{ customFieldId: field.id, sourceType: "TIMEENTRY", value: name("value") }] };
    const { id } = await make("entry", "owner", "entry", whole), send = (label, body) => call("owner", label, "PUT", "/user/" + users.owner + "/time-entries", { body: [{ ...body, id }] });
    const between = async (label, body) => {
        await call("owner", label + ".before", "GET", "/time-entries/" + id);
        await send(label, body);
        await call("owner", label + ".after", "GET", "/time-entries/" + id);
    };
    for (const left of ["tagIds", "taskId", "customFields"]) {
        await between("without-" + left, Object.fromEntries(Object.entries(whole).filter(([key]) => key !== left)));
        await send("whole-again", whole);
    }
    await call("owner", "tag.archive", "PUT", "/tags/" + old.id, { body: { name: name("old"), archived: true } });
    await between("with-its-archived-tag", whole);
}

/** Updates of one entry whose new start has a part of a second: without an end, with a whole end that is written with milliseconds, and with an end that has a part. */
async function updateWithAPart(run) {
    const { call, make, quiet, name, users } = run, first = "2016-01-11", entries = "/time-entries", next = dayAfter(first);
    await emptyRange(quiet, first, 2, [users.owner]);
    await noTimers(quiet, users);
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true }), text = { description: name("entry"), projectId: project.id, billable: true };
    const change = async (label, id, times) => {
        await call("owner", label, "PUT", entries + "/" + id, { body: { ...text, ...times } });
        await call("owner", label + ".read", "GET", entries + "/" + id);
    };
    const whole = span(first + "T08:00:00Z", HOURS), start = first + "T08:00:00.500Z", { id } = await make("entry", "owner", "ended", { ...text, ...whole });
    for (const [label, end] of [["whole-end", "T09:00:00.000Z"], ["end-with-a-part", "T09:00:00.300Z"], ["no-end", undefined]]) {
        await change("ended." + label, id, { start, ...(end && { end: first + end }) });
        await change("ended.back", id, whole);
    }
    const timer = await make("entry", "owner", "timer", { ...text, start: next + "T08:00:00Z" });
    await change("timer.no-end", timer.id, { start: next + "T08:00:00.500Z" });
    await call("owner", "timer.stop", "PATCH", "/user/" + users.owner + entries, { body: { end: next + "T09:00:00Z" } });
    await call("owner", "timer.stop.read", "GET", entries + "/" + timer.id);
}

/** What Clockify keeps of the first estimate of a new project: with the type AUTO, without a type and without `active`. Each case has a project of its own. */
async function estimateTypes(run) {
    const { call, make, name } = run, time = (more) => ({ timeEstimate: { estimate: "PT40H", ...more } }), budget = (more) => ({ budgetEstimate: { estimate: 100_000, ...more } });
    const cases = {
        "time.auto": time({ active: true, type: "AUTO" }), "time.auto.with-a-task": time({ active: true, type: "AUTO" }), "time.no-type": time({ active: true }), "time.no-active": time(),
        "time.auto-inactive": time({ active: false, type: "AUTO", includeNonBillable: true }),
        "budget.no-type": budget({ active: true }), "budget.auto": budget({ active: true, type: "AUTO" }), "budget.manual": budget({ active: true, type: "MANUAL" }), "budget.no-active": budget(),
    };
    for (const [label, body] of Object.entries(cases)) {
        const { id } = await make("project", "owner", label + ".project", { name: name(label.replaceAll(".", "-")), isPublic: true, billable: true }), at = "/projects/" + id;
        const task = () => make("task", "owner", label + ".task", { name: name("task"), estimate: "PT5H" }, { tail: at + "/tasks" }), read = (when) => call("owner", label + when, "GET", at);
        if (label === "time.auto.with-a-task") await task();
        await call("owner", label, "PATCH", at + "/estimate", { body });
        await read(".read");
        if (label !== "time.auto") continue;
        await task();
        await read(".read-with-a-task");
    }
}

/** Updates of a task with empty lists of people and groups, and without both. Only the test member is assigned. */
async function taskEmptyLists(run) {
    const { call, make, name, users, roster } = run;
    noNotices(roster);
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true }), tasks = "/projects/" + project.id + "/tasks", empty = { assigneeIds: [], userGroupIds: [] }, zero = { estimate: "PT0S", budgetEstimate: 0 };
    for (const role of ["owner", "admin"]) {
        const change = async (label, assigneeIds, body) => {
            const said = label + ".by-" + role, task = await make("task", "owner", said + ".task", { name: name(said.replaceAll(".", "-")), ...(assigneeIds && { assigneeIds }) }, { tail: tasks });
            await call(role, said, "PUT", tasks + "/" + task.id, { body: { name: task.name, ...body } });
            await call(role, said + ".read", "GET", tasks + "/" + task.id);
        };
        await change("assigned.both-empty", [users.member], empty);
        await change("unassigned.both-empty", undefined, empty);
        await change("assigned.both-left-out", [users.member], {});
        await change("zero-amounts", undefined, { name: name("renamed-by-" + role), ...zero });
        // The whole body of an update that finishes a task, with every value as it is stored.
        await change("finished.everything-sent", undefined, { ...empty, ...zero, billable: true, status: "DONE" });
        await change("assigned.everything-sent", [users.member], { assigneeIds: [users.member], userGroupIds: [], ...zero, billable: true, status: "ACTIVE" });
    }
}

/** An expense category with a price and no unit, and the order of the list when a request names a direction and no column. The names are made in another order than the alphabet. */
async function categoryForms(run) {
    const { call, make, name } = run, tail = "/expenses/categories", priced = { name: name("b"), hasUnitPrice: false, priceInCents: 100 };
    const { id } = await make("category", "owner", "price-without-unit", priced);
    await call("owner", "price-without-unit.update", "PUT", tail + "/" + id, { body: priced });
    for (const letter of ["c", "a"]) await make("category", "owner", "category." + letter, { name: name(letter) });
    const list = (label, query) => call("owner", "list." + label, "GET", tail, { query: { name: name(""), ...query } });
    await list("no-sort", {});
    for (const order of ["DESCENDING", "ASCENDING"]) await list("only-order." + order, { "sort-order": order });
    await list("name.DESCENDING", { "sort-column": "NAME", "sort-order": "DESCENDING" });
}

/** The attendance report of a person with billable time, other time and a break, filtered by billable. One day has more work than the person's capacity. */
async function attendanceByBillable(run) {
    const { call, make, quiet, name, users } = run, monday = "2016-01-18";
    await emptyRange(quiet, monday, 7, [users.member]);
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true });
    const work = (label, day, from, hours, more) => make("entry", "member", "entry." + label, { ...span(dayAfter(monday, day) + "T" + from + ":00:00Z", hours * HOURS), projectId: project.id, description: name(label), billable: true, ...more });
    await work("billable-long", 0, "08", 9);
    await work("not-billable", 1, "08", 2, { billable: false });
    await work("both.billable", 2, "08", 3);
    await work("both.not-billable", 2, "12", 4, { billable: false });
    await work("both.break", 2, "11", 1, { billable: false, type: "BREAK" });
    for (const [label, more] of [["all", {}], ["billable", { billable: true }], ["not-billable", { billable: false }]]) {
        await call("owner", "attendance." + label, "POST", "/reports/attendance", { body: { ...reportOf(monday, 7, oneOf(users.member)), ...more, attendanceFilter: { page: 1, pageSize: 50 } }, all: true });
    }
}

/** The list of invoices filtered by the date of issue, with one time as both bounds. */
async function invoiceDateBounds(run) {
    const { call, make, name } = run, issued = "2016-02-01T10:00:00Z";
    const client = await make("client", "owner", "client", { name: name("client") });
    await make("invoice", "owner", "invoice", { clientId: client.id, currency: "USD", number: name("invoice"), issuedDate: issued, dueDate: "2016-03-01T00:00:00Z" });
    const list = (label, start, end) => call("owner", "issued." + label, "POST", "/invoices/info", { body: { page: 1, pageSize: 50, issueDate: { "issue-date-start": start, "issue-date-end": end } } });
    await list("both-at-the-issue", issued, issued);
    await list("both-a-second-before", "2016-02-01T09:59:59Z", "2016-02-01T09:59:59Z");
    await list("both-at-midnight", "2016-02-01T00:00:00Z", "2016-02-01T00:00:00Z");
    await list("a-second-around", "2016-02-01T09:59:59Z", "2016-02-01T10:00:01Z");
}

/** A finished task that still has its assignee is deleted, as the helper of the SDK leaves it. Only the test member is assigned. */
async function deleteAssignedTask(run) {
    const { call, make, name, users, roster } = run;
    noNotices(roster);
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true }), tasks = "/projects/" + project.id + "/tasks";
    for (const role of ["owner", "admin"]) {
        const task = await make("task", role, "by-" + role + ".create", { name: name("task-of-" + role), assigneeIds: [users.member] }, { tail: tasks }), at = tasks + "/" + task.id;
        await call(role, "by-" + role + ".finish", "PUT", at, { body: { name: task.name, assigneeIds: [users.member], userGroupIds: [], estimate: "PT0S", budgetEstimate: 0, billable: true, status: "DONE" } });
        await call(role, "by-" + role + ".delete", "DELETE", at);
        await call(role, "by-" + role + ".read", "GET", at);
    }
}

/** Tag names with a tab and with a no-break space between two letters: what Clockify stores, and whether a search by the same text finds the tag. */
async function tagSpaces(run) {
    const { call, claim, name } = run;
    for (const [label, text] of [["tab", name("a\tb")], ["no-break-space", name("c\u00a0d")]]) {
        const { status, data } = await call("owner", label + ".create", "POST", "/tags", { body: { name: text } });
        if (status !== 201) continue;
        claim("tag", data.id);
        await call("owner", label + ".read", "GET", "/tags/" + data.id);
        for (const [way, asked] of [["as-sent", text], ["as-stored", data.name], ["as-sent-again", text]]) await call("owner", label + ".search." + way, "GET", "/tags", { query: { name: asked } });
    }
}

/**
 * White space at the end of a name and several in a row, each with the same create again. Then one text with all of it for a client, a
 * project, a task and an entry: these are the records that a create with a lost reply is searched for by its text.
 */
async function tagSpacesAtTheEnd(run) {
    const { call, claim, make, name } = run;
    const texts = { "tab-at-the-end": "a\t", "no-break-space-at-the-end": "b\u00a0", "two-spaces": "c  d", "tab-and-no-break-space": "e\t\u00a0f", "tab-inside": "g\th",
        "two-tabs": "i\t\tj", "tab-and-space": "k\t l", "space-and-no-break-space": "m \u00a0n", "two-no-break-spaces": "o\u00a0\u00a0p", "carriage-return-and-line-break": "q\r\nr",
        "narrow-em-and-ideographic-space": "s\u202ft\u2003u\u3000v" };
    const create = async (kind, label, tail, body, text) => {
        const { status, data } = await call("owner", label, "POST", tail, { body });
        if (status === 201) claim(kind, data.id, text);
    };
    for (const [label, text] of Object.entries(texts))
        for (const way of ["create", "again"]) await create("tag", label + "." + way, "/tags", { name: name(text) }, name(text));
    for (const [label, text] of [["as-sent", "c  d"], ["as-stored", "c d"]])
        await call("owner", "two-spaces.search." + label, "GET", "/tags", { query: { name: name(text), "strict-name-search": "true" } });
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true });
    const all = (kind) => name(kind + "\tb\u00a0c  d\t");
    await create("client", "all.client", "/clients", { name: all("client") }, name("client"));
    await create("project", "all.project", "/projects", { name: all("project"), isPublic: true, billable: true }, name("project"));
    await create("task", "all.task", "/projects/" + project.id + "/tasks", { name: all("task") }, name("task"));
    await create("entry", "all.entry", "/time-entries", { start: "2026-12-21T08:00:00Z", end: "2026-12-21T09:00:00Z", projectId: project.id, description: name("entry\tb\u00a0c  d\ne\t") }, name("entry"));
}

/**
 * Task updates by people who belong to the project of the owner: the team manager in a public one, then he and the member repeat
 * the estimate that the task has, then both in a private one. The owner reads the task after each.
 */
async function managerInProject({ call, make, name, users, roster }) {
    noNotices(roster); // so nobody gets an email about a project or a task
    const prepared = async (place, isPublic) => {
        const project = await make("project", "owner", place + ".project", { name: name(place), isPublic }), at = "/projects/" + project.id;
        await call("owner", place + ".join", "POST", at + "/memberships", { body: { userIds: [users.team_manager, users.member], remove: false } });
        const task = await make("task", "owner", place + ".task", { name: name("task-" + place) }, { tail: at + "/tasks" });
        const update = (role, label, change = {}) => call(role, label, "PUT", at + "/tasks/" + task.id, { body: { name: task.name, ...change } });
        return { update, async updateAndRead(role, label, change) {
            await update(role, label, change);
            await call("owner", label + ".read", "GET", at + "/tasks/" + task.id);
        } };
    };
    // Each person sends another assignee and another estimate than the task has, also when an earlier update was accepted.
    const changes = async ({ updateAndRead }, place, role, estimate) => {
        for (const [label, change] of [["name", {}], ["assignee", { assigneeIds: [users[role]] }], ["estimate", { estimate }]]) await updateAndRead(role, place + "." + label + ".by-" + role, change);
    };
    const open = await prepared("public", true);
    await changes(open, "public", "team_manager", "PT1H");
    await open.update("owner", "public.estimate.by-owner", { estimate: "PT3H" });
    for (const role of ["member", "team_manager"]) await open.updateAndRead(role, "public.same-estimate.by-" + role, { estimate: "PT3H" });
    const closed = await prepared("private", false);
    await changes(closed, "private", "team_manager", "PT1H");
    await changes(closed, "private", "member", "PT2H");
}

/** The member sends the task updates of managerTasks in two public projects of the owner: one without the member, and one with. The owner reads the task after each. */
async function memberTasks({ call, make, name, users, roster }) {
    noNotices(roster); // so nobody gets an email about a project or a task
    for (const place of ["outside", "inside"]) {
        const project = await make("project", "owner", place + ".project", { name: name(place), isPublic: true }), at = "/projects/" + project.id;
        if (place === "inside") await call("owner", "inside.join", "POST", at + "/memberships", { body: { userIds: [users.member], remove: false } });
        const task = await make("task", "owner", place + ".task", { name: name("task-" + place) }, { tail: at + "/tasks" }), one = at + "/tasks/" + task.id;
        for (const [label, change] of [["name", {}], ["assignee", { assigneeIds: [users.member] }], ["estimate", { estimate: "PT1H" }]]) {
            await call("member", place + "." + label, "PUT", one, { body: { name: task.name, ...change } });
            await call("owner", place + "." + label + ".read", "GET", one);
        }
    }
}

/** The team manager updates a task that he made himself, and one that the owner made, in a public project of the owner. */
async function managerTasks({ call, make, name, users, roster }) {
    noNotices(roster); // so nobody gets an email about a task
    const project = await make("project", "owner", "project", { name: name("of-owner"), isPublic: true }), tasks = "/projects/" + project.id + "/tasks";
    for (const maker of ["team_manager", "owner"]) {
        const task = await make("task", maker, "task.of-" + maker, { name: name("task-of-" + maker) }, { tail: tasks });
        for (const [label, change] of [["name", {}], ["assignee", { assigneeIds: [users.team_manager] }], ["estimate", { estimate: "PT1H" }]]) {
            const { status } = await call("team_manager", "of-" + maker + "." + label, "PUT", tasks + "/" + task.id, { body: { name: task.name, ...change } });
            if (status === 200) await call("team_manager", "of-" + maker + "." + label + ".read", "GET", tasks + "/" + task.id);
        }
    }
}

/** Two excluded tags, a team manager's update of a task in a project of the owner, and a member's expense on a private project. */
async function fiveGaps({ call, quiet, make, claim, name, users, roster }) {
    noNotices(roster); // so nobody gets an email about a task
    // Only reads: the tags belong to the workspace, so the replies leave them out and `found` says which of the two are in the list.
    const { data: tags } = await quiet("owner", "GET", "/tags", { query: PAGE }), [first, second] = tags.map(({ id }) => id);
    if (!second) throw new Error("the workspace has fewer than two tags");
    for (const [label, excluded] of [["none", []], ["first", [first]], ["second", [second]], ["both", [first, second]], ["both-turned", [second, first]]]) {
        const { data, row } = await call("owner", "tags.excluded-" + label, "GET", "/tags", { query: [["page-size", "200"], ...excluded.map((id) => ["excluded-ids", id])] });
        row.found = { tags: data.length, first: data.some(({ id }) => id === first), second: data.some(({ id }) => id === second) };
    }
    const project = await make("project", "owner", "project", { name: name("of-owner"), isPublic: true });
    const task = await make("task", "owner", "task", { name: name("task") }, { tail: "/projects/" + project.id + "/tasks" }), one = "/projects/" + project.id + "/tasks/" + task.id;
    for (const [label, change] of [["assignee", { assigneeIds: [users.member] }], ["estimate", { estimate: "PT1H" }]]) {
        for (const role of ["team_manager", "owner"]) await call(role, "task." + label + ".by-" + role, "PUT", one, { body: { name: task.name, ...change } });
    }
    const hidden = await make("project", "owner", "private-project", { name: name("private"), isPublic: false }), category = await make("category", "owner", "category", { name: name("category") });
    await call("member", "private-project.by-member", "GET", "/projects/" + hidden.id);
    const { data } = await call("member", "expense.on-private-project", "POST", "/expenses", { body: { amount: 12.5, date: "2017-03-28T00:00:00Z", notes: name("expense"), userId: users.member, categoryId: category.id, projectId: hidden.id, billable: true } });
    if (data?.id) claim("expense", data.id, name("expense"));
}

/**
 * Small gaps of five areas, on one own project: a task with a budget that an admin finishes, a plain date as a bound of the list of
 * assignments, a shared report opened with an empty exportType, a category with a price only, and two spaces inside a new name.
 */
async function smallGaps(run) {
    const { call, claim, name, users } = run, spaced = (text) => name(text + "  two");
    const create = async (kind, role, label, tail, body) => {
        const { status, data } = await call(role, label, "POST", tail, { body });
        if (status > 299) return undefined;
        const made = Array.isArray(data) ? data[0] : data;
        claim(kind, made.id, body.name ?? body.description);
        return made;
    };
    const project = await create("project", "admin", "project", "/projects", { name: name("project"), isPublic: true, billable: true, hourlyRate: { amount: 1200 }, tasks: [{ name: spaced("brought") }] });
    if (!project) throw new Error("the project was not made");
    const tasks = "/projects/" + project.id + "/tasks", { data: [brought] } = await call("admin", "project.tasks", "GET", tasks);
    for (const [label, left] of [["with-budget", {}], ["without-budget", { budgetEstimate: undefined }]]) {
        const task = await create("task", "admin", "finish." + label + ".create", tasks, { name: name("task-" + label), estimate: "PT2H", budgetEstimate: 900 });
        if (!task) continue;
        const { name: stored, estimate, budgetEstimate, billable } = task;
        await call("admin", "finish." + label, "PUT", tasks + "/" + task.id, { body: { name: stored, assigneeIds: [], userGroupIds: [], estimate, budgetEstimate, billable, status: "DONE", ...left } });
        await call("admin", "finish." + label + ".read", "GET", tasks + "/" + task.id);
    }
    const time = (day) => day + "T00:00:00Z", assignments = "/scheduling/assignments/all", from = "2015-10-05", to = "2015-10-12";
    const start = await call("owner", "plain-date.start", "GET", assignments, { query: { ...PAGE, start: from, end: time(to) } });
    const end = await call("owner", "plain-date.end", "GET", assignments, { query: { ...PAGE, start: time(from), end: to } });
    // The owner is in Europe/Belgrade: 22:30Z of 5 October 2015 is 00:30 of the next day there.
    const zoned = start.status === 200 || end.status === 200;
    if (zoned && await create("assignment", "owner", "plain-date.assignment", "/scheduling/assignments/recurring", { userId: users.member, projectId: project.id, start: "2015-10-05T22:30:00Z", end: "2015-10-05T23:30:00Z", hoursPerDay: 1, includeNonWorkingDays: false, published: false })) {
        await call("owner", "plain-date.start.next-day", "GET", assignments, { query: { ...PAGE, start: "2015-10-06", end: time(to) } });
        await call("owner", "plain-date.end.same-day", "GET", assignments, { query: { ...PAGE, start: time("2015-10-01"), end: from } });
    }
    for (const [label, clock, seconds, billable] of [["a", "2019-03-04T08", HOURS, true], ["b", "2019-03-04T10", HOURS / 2, false], ["c", "2019-03-06T08", 2 * HOURS, true]])
        await create("entry", "owner", "entry." + label, "/time-entries", { ...span(clock + ":00:00Z", seconds), projectId: project.id, description: name("entry-" + label), billable });
    const link = await create("sharedReport", "owner", "link", "/shared-reports", { name: name("link"), type: "SUMMARY", isPublic: false, filter: { dateRangeStart: "2019-03-03T00:00:00.000Z", dateRangeEnd: "2019-03-07T23:59:59.999Z", exportType: "JSON",
        users: { ids: [users.owner], contains: "CONTAINS", status: "ALL" }, projects: { ids: [project.id], contains: "CONTAINS", status: "ALL" }, summaryFilter: { groups: ["PROJECT"] } } });
    if (link) for (const [label, query] of [["plain", {}], ["empty", { exportType: "" }], ["JSON_V1", { exportType: "JSON_V1" }]])
        await call("owner", "exportType." + label, "GET", "/shared-reports/" + link.id, { query, outside: true, all: true });
    const priced = { name: name("category"), priceInCents: 100 };
    await create("category", "owner", "category.create", "/expenses/categories", priced);
    await call("owner", "category.read", "GET", "/expenses/categories", { query: { name: priced.name } });
    const rename = async (label, tail) => {
        await call("owner", "rename." + label, "PUT", tail, { body: { name: spaced(label) } });
        await call("owner", "rename." + label + ".read", "GET", tail);
    };
    if (brought) await rename("task", tasks + "/" + brought.id);
    await rename("project", "/projects/" + project.id);
    for (const kind of zoned ? ["tag"] : ["tag", "client"]) {
        const made = await create(kind, "owner", kind + ".create", "/" + kind + "s", { name: name(kind) });
        if (made) await rename(kind, "/" + kind + "s/" + made.id);
    }
}

/**
 * What the time of a person is worth after the own rate on a project is taken off. Each case has its own project: 50 for everybody, 80 for the member.
 * Two entries exist before the change and two are made after it, each time one that starts before the moment of the change and one that starts after it.
 */
async function personRateOff({ call, make, name, users, roster }) {
    noNotices(roster); // so nobody gets an email about a project
    const since = "2016-01-01T00:00:00Z", days = { past: "2019-05-06", future: "2031-05-05" };
    const measured = async (label, change, { own = 8000 } = {}) => {
        const shape = { name: name(label), isPublic: true, billable: true }, project = await make("project", "owner", label + ".project", { ...shape, hourlyRate: { amount: 5000, since } }), at = "/projects/" + project.id;
        await call("owner", label + ".join", "POST", at + "/memberships", { body: { userIds: [users.member], remove: false } });
        if (own) await call("owner", label + ".own-rate", "PUT", at + "/users/" + users.member + "/hourly-rate", { body: { amount: own, since } });
        const log = async (when, hour) => {
            const made = [];
            for (const [day, date] of Object.entries(days)) made.push([day, await make("entry", "member", label + "." + when + "." + day, { ...span(date + "T" + hour + ":00:00Z", HOURS), projectId: project.id, description: name(when + "-" + day), billable: true })]);
            return made;
        };
        const read = async (when, entries) => {
            await pause(2000);
            await call("owner", label + "." + when + ".project", "GET", at);
            for (const [each, { id }] of entries) await call("owner", label + "." + when + ".get." + each, "GET", "/time-entries/" + id);
            const range = { ...reportOf(days.past, 1, oneOf(users.member)), dateRangeEnd: days.future + "T23:59:59.999Z", projects: oneOf(project.id) };
            await call("owner", label + "." + when + ".detailed", "POST", "/reports/detailed", { body: { ...range, detailedFilter: { page: 1, pageSize: 50 } }, all: true });
        };
        const before = await log("before", "08");
        await read("before", before);
        for (const [i, [method, tail, body]] of change({ at, shape }).entries()) await call("owner", label + ".change" + (i ? "-" + (i + 1) : ""), method, tail, { body });
        const after = await log("after", "10");
        await read("after", [...before.map(([day, entry]) => ["before-" + day, entry]), ...after.map(([day, entry]) => ["after-" + day, entry])]);
    };
    const own = (body) => ({ at }) => [["PUT", at + "/users/" + users.member + "/hourly-rate", body]];
    await measured("zero-from-now", (one) => own({ amount: 0, since: nowPlus(-2000) })(one));
    await measured("zero-without-since", own({ amount: 0 }));
    await measured("zero-from-the-past", own({ amount: 0, since }));
    await measured("null-in-the-list", ({ at }) => [["PATCH", at + "/memberships", { memberships: [{ userId: users.owner }, { userId: users.member, hourlyRate: null }] }]]);
    await measured("null-amount", own({ amount: null }));
    await measured("leave-and-join", ({ at }) => [true, false].map((remove) => ["POST", at + "/memberships", { userIds: [users.member], remove }]));
    await measured("zero-for-everybody", ({ at, shape }) => [["PUT", at, { ...shape, hourlyRate: { amount: 0, since: nowPlus(-2000) } }]], { own: 0 });
}

export const topics = {
    "person-rate-off": { description: "What an hour of the member is worth on a project after the member's own rate (80) is taken off, while the rate for everybody is 50: the rate 0 from now, without `since` and from a day in the past, null in the full list of members, null as the amount, and the member leaves the project and joins again. At last 0 as the rate for everybody. Entries from before and after the change, each with the detailed report.",
        run: personRateOff },
    "manager-in-project": { description: "Updates of a task that the owner made, by people who belong to its project: the name alone, with the caller as assignee, and with another estimate. The team manager in a public project, then the team manager and the member in a private one. Between them the owner sets an estimate in the public project, and the member and the team manager send the same estimate again. The owner reads the task after each.",
        run: managerInProject },
    "member-task-updates": { description: "A member's updates of a task that the owner made: the name alone, with the member as assignee, and with an estimate. Once in a public project without the member, and once in a public project that the member belongs to. The owner reads the task after each.",
        run: memberTasks },
    "manager-task-updates": { description: "A team manager's updates of a task that he made himself and of one that the owner made, both in a public project of the owner: the name alone, with himself as assignee, and with an estimate. A read follows each update that Clockify accepts.",
        run: managerTasks },
    "five-gaps": { description: "The list of tags with one and with two excluded-ids. A team manager's update of a task with an assignee and with an estimate, in a public project of the owner; the owner sends each request again. A member's expense on a private project that the member does not see. `found` counts the tags of a reply and says whether each of the two is in it.",
        run: fiveGaps },
    "manager-expenses": { description: managerExpenses.description, run: async (run) => managerExpenses.cases(run, await managerExpenses.prepare(run)) },
    "small-gaps": { description: "Small gaps of five areas: an admin finishes a task that has a budget, a plain date as a bound of the list of assignments, a shared report opened with an empty exportType, a category with a price only, and two spaces inside a new name.",
        run: smallGaps },
    "tag-spaces-at-the-end": { description: "A tab and a no-break space at the end of a tag name, two spaces in a row, and the same create again; one text with all of it for a client, a project, a task and an entry.",
        run: tagSpacesAtTheEnd },
    "tag-spaces": { description: "A tag name with a tab and one with a no-break space between two letters: the tag is made, read, and searched by the text as it was sent and as Clockify stored it.",
        run: tagSpaces },
    "task-delete-assigned": { description: "The deletion of a finished task that still has its assignee, as owner and as admin: the task is made with the test member as assignee, finished with every other value as it is stored, deleted and read.",
        run: deleteAssignedTask },
    "category-forms": { description: "An expense category with a price and without a unit, made and updated with the same body, and the list of categories with an order but without a column. The three names were made in another order than the alphabet.",
        run: categoryForms },
    "attendance-by-billable": { description: "The attendance report of a week filtered by billable: a day with nine billable hours, a day with other time, and a day with both and a break. The same report without the filter stands beside it.",
        run: attendanceByBillable },
    "invoice-date-bounds": { description: "The list of invoices filtered by the date of issue, with one time as both bounds: the time of the issue, a second before it and midnight of that day, and then a range of two seconds around it.",
        run: invoiceDateBounds },
    "update-part-of-a-second": { description: "Updates of one entry whose new start has a part of a second: an entry that has ended, with a whole end that is written with milliseconds, with an end that has a part and without an end, and a running timer without an end, which is then stopped. A read of the entry follows each write.",
        run: updateWithAPart },
    "estimate-types": { description: "What does Clockify keep of the first estimate of a new project? A time estimate with the type AUTO, without a type and without active, and a budget in the same forms, each on a project of its own. One project has a task with an estimate before the write, and one gets it after the write. A read of the project follows each write.",
        run: estimateTypes },
    "task-empty-lists": { description: "Updates of a task with empty lists of people and groups, and without both, as owner and as admin: a task that is assigned to the test member and a task without an assignee. Then the estimate and the budget as they are stored, and the whole body of an update of an assigned task and of one that finishes a task. A read of the task follows each write.",
        run: taskEmptyLists },
    "bulk-update-left-out": { description: "What does a bulk update of time entries do to a field that it leaves out? An entry with a task, two tags and a value of a custom field, without each of them in turn, and then with all of them after one tag was archived. A read of the entry stands before and after each update.",
        run: bulkUpdateLeftOut },
    "same-second": { description: "Two times of one second with parts of it. A timer of the owner and of the member that stops in the second in which it started, with a later part, with an earlier part and with none, and one second later with a smaller part. Then the same times in a new entry, in an update, in a bulk update and in an entry for another person, and updates that change only one of the two times. A read of the entry follows each write, and the detailed report of the owner follows each entry that has ended.",
        run: timesOfOneSecond },
    "group-without-client": { description: "The reports of a week with one entry on a project without a client and one on a project with a client: the summary by client, by client and project, and by project, the weekly report by client, and the detailed report.",
        run: groupWithoutClient },
    "estimate-left-out": { description: "What does the estimate of a project keep when an update leaves it out? A time estimate and a budget with their own resets, each sent without the other one, and beside one that the update makes inactive. A read of the project follows each update.",
        run: estimatesLeftOut },
    "link-parts": { description: "Which parts of a shared report does an update take? Each update of a summary changes one part of the stored report: its type, 26 parts of its filter, and the fields beside the filter. A read of the whole stored report follows each one.",
        run: linkParts },
    "everyday-gaps": { description: "Everyday requests that no other recording has: what a member and a team manager may set in a new project and a new task, the end of a task with a budget, a project that a person sees only through a user group, a hydrated project with an expense, custom fields as a text in the update of many entries, the people of a user group, a strict search for a client, and a new shared report with each part of the filter as a value and as null.",
        run: everydayGaps },
    "balances-that-expire": { description: "Requests of the member in a policy whose balances expire, with days for two years: which balance pays, what the lists say after each request, and a request for a year without a balance, with and without a negative balance.",
        run: expiringBalances },
    "own-group": { description: "A team manager takes himself and another person out of a user group. The owner sends each refused request again.",
        run: ownGroup },
    "other-types": { description: "A value of another JSON type in each field of a write or a filter: true and a number as text, a word instead of them, a number instead of a text, one ID instead of a list, a list of IDs instead of a filter, and a text instead of any other object. The requests are those of null-fields, and each is good except for that field. No name is sent as a number.",
        run: otherTypes },
    "empty-filters": { description: "Each query parameter of 31 lists and single reads, sent without a value, beside the same request without it. One record of each kind shows whether the empty filter counts: clients, projects, tasks, tags, time entries, expenses, invoices, groups, people, custom fields, holidays, time-off policies and balances, planned work, requests for approval, shared reports and webhooks.",
        run: emptyFilters },
    "offset-days": { description: "The list of holidays in a period with bounds whose offset moves them to another day, asked by the owner and by the member, and with a start after the end.",
        run: offsetDays },
    "invoiced-cases": { description: "Imported time and expenses of invoices: one of two entries taken off, a void invoice with an expense, an invoiced entry marked once more, a mark without an invoice, an empty receipt, and bounds with parts of a second.",
        run: invoicedCases },
    "pages-of-people": { description: "Do the pages of these lists hold each record exactly once? People in five sorts and by the filter of people, groups, categories, time-off policies, custom fields, running entries of four people, time off and balances of four people, shared reports, and requests for approval by status: the whole list and pages of two.",
        run: pagesOfPeople },
    "null-fields": { description: "null, and an empty list, in every field of a write or a filter that no recording sends so: time entries, projects, tasks, clients, custom fields, five reports, shared reports, invoices, holidays, policies, time off, balances, planned work, webhooks and groups. Each request is good except for that field.",
        run: nullValues },
    "empty-texts": { description: "An empty text, a blank one and null in the fields that an add-on may leave empty, for a new and for an existing record: time entries, clients, projects, tasks, tags, groups, categories, custom fields, webhooks, shared reports, invoices, items, payments, expenses, assignments, time off and balances. Also the filters of a report and of the list of entries.",
        run: emptyTexts },
    "page-sizes": { description: "Do the pages of a list hold each record exactly once? Seven time entries, tasks, projects, tags, clients, expenses, invoices and payments, of equal rank where Clockify allows it, in eleven lists: the whole list and pages of two. Two of the lists are reports.",
        run: pageSizes },
    "more-time-forms": { description: "The forms of a date and time that tools write, such as toISOString(), date-fns and an offset from Intl, in the operations whose recordings have only some of them: time entries, their list, five reports, the link of a report, expenses, invoices, payments, imports, the moment of a rate, time off, holidays, assignments, the list of approval requests, the lists of changes, and the deliveries of a webhook.",
        run: moreTimeForms },
    "assignments-order": { description: "The order of the list of assignments of two people in two projects: with one that began before the period, one that is made later, and one that is updated, then the documented sorts, pages of three, two and seven, each read twice, and pages in the order of the ID.",
        run: assignmentsOrder },
    "empty-names": { description: "An empty and a blank name for a new and for an existing project, task, custom field, holiday and time-off policy, and for a project from a template, each five times. Then an invoice with an empty currency, five times, and with other currencies than the one of the workspace.",
        run: emptyNames },
    "edges-of-a-period": { description: "The edges of a period in the schedule, as owner and as member: four published assignments of the member at the edges, the totals of a person, of people and of projects, the list of assignments, and a publication that ends on the day of a draft. Also the period with milliseconds and with an offset, more forms of a date and time and of a start time, most of them refused, and periods over ten days that hold an early and a late assignment each. The totals of a person cover whole weeks of the caller, so the last reads lie at the change of a week.",
        run: edgesOfAPeriod },
    "user-field-values": { description: "What a detailed report, an expense report and the link of a shared report say of a person's field: before the field exists, with a default of the workspace, with another default, without one, and while the field is not visible. Also the filter of a report by such a field. No value of one person is set, because it stands in the profile of that person.",
        run: personFieldsInReports },
    "tag-null": { description: "The update of a tag with archived: null, for a tag that is in use and for an archived one, each with a read after it.",
        run: tagWithNull },
    "many-holidays": { description: "The order of the list of holidays while it grows from 13 holidays of the run to 36, most of them on one of two days, with names that differ only by capital letters. The lists hold the one holiday of the workspace too, because the length of the list decides the order; its name, day and people are replaced, and its day stays the latest. idRanks gives the place of each holiday in the order of the real IDs.",
        run: manyHolidays },
    "time-forms": { description: "The forms of a date and time that the API documents: with an offset and with parts of a second, in the start and the end of a time entry, a timer, a scheduling assignment and a list, and in the dates of a rate, an invoice, a payment and an import. The clock time of an assignment with and without seconds.",
        run: timeForms },
};
