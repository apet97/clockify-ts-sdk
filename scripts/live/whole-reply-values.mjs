// Topics of whole-reply-probe.mjs about values that the API documents and that no other topic sends, such as the forms of a date and time,
// and about small cases that the builders of the twin asked for.
import { HOURS, PAGE, emptyRange, iso, noNotices, noTimers, oneOf, reportOf, span } from "./whole-reply-helpers.mjs";
import { asker, daysFrom, policyBody, policyMaker } from "./whole-reply-leave.mjs";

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

export const topics = {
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
