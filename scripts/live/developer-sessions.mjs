#!/usr/bin/env node
// Twin-coverage sessions for the developer workspace: time off, reports and time entries,
// project templates, scheduling and holidays. Variant "a" feeds the derive pool and variant
// "b" (other dates, names and values) the held-out pool; run "b" with --quiet.
// No user is invited, time off needs no approval and publishing never notifies, so no email is sent.
import { createSession, DEVELOPER_WORKSPACE, save } from "./developer-recording.mjs";

const BOGUS = "5f0000000000000000000000";
const variants = {
    a: { year: 2021, month: "03", day: 8, hours: 2, alt: 3 },
    b: { year: 2020, month: "10", day: 12, hours: 4, alt: 1 },
};

function dates(v) {
    const d = (offset) => `${v.year}-${v.month}-${String(v.day + offset).padStart(2, "0")}`;
    return { d, at: (offset, hour) => `${d(offset)}T${String(hour).padStart(2, "0")}:00:00Z`,
        future: (offset) => `${v.year + 78}-${v.month}-${String(v.day + offset).padStart(2, "0")}` };
}

async function project(s, me, name, made, extra = {}) {
    const p = await s.send("POST", "/projects", { name, isPublic: false, billable: true, color: "#03A9F4", ...extra });
    if (p.status === 201) made.projects.push(p.data.id);
    return p.data?.id;
}

const sessions = {
    async timeoff(s, { me, tag, v, made }) {
        const { future } = dates(v);
        s.mark("policy-create");
        const body = { name: tag + "policy", allowHalfDay: true, allowNegativeBalance: true, everyoneIncludingNew: false,
            approve: { requiresApproval: false, specificMembers: false, teamManagers: false },
            users: { contains: "CONTAINS", ids: [me], status: "ACTIVE" },
            userGroups: { contains: "CONTAINS", ids: [], status: "ACTIVE" }, timeUnit: "DAYS", color: "#8BC34A" };
        const p = await s.send("POST", "/time-off/policies", body);
        if (p.status !== 201) throw new Error("policy_not_created");
        const pid = p.data.id;
        made.policies.push(pid);
        await s.send("POST", "/time-off/policies", { ...body, name: "" });
        s.mark("policy-read");
        await s.get("/time-off/policies/" + pid);
        await s.get("/time-off/policies/" + BOGUS);
        await s.get("/time-off/policies?status=ACTIVE&name=" + encodeURIComponent(tag));
        await s.get("/time-off/policies?status=ARCHIVED&page=1&page-size=1");
        s.mark("policy-update");
        await s.send("PUT", "/time-off/policies/" + pid, { ...body, name: tag + "policy-renamed", allowHalfDay: false });
        await s.send("PUT", "/time-off/policies/" + pid, { ...body, name: "" });
        s.mark("balance");
        await s.get("/time-off/balance/policy/" + pid);
        await s.get("/time-off/balance/policy/" + pid + "?page=1&page-size=5&sort=USER&sort-order=ASCENDING");
        await s.send("PATCH", "/time-off/balance/policy/" + pid, { userIds: [me], value: v.hours, note: tag });
        await s.get("/time-off/balance/policy/" + pid);
        await s.get("/time-off/balance/user/" + me);
        await s.send("PATCH", "/time-off/balance/policy/" + BOGUS, { userIds: [me], value: 1 });
        s.mark("request");
        const period = (a, b) => ({ timeOffPeriod: { period: { start: future(a) + "T00:00:00Z", end: future(b) + "T23:59:59Z" } }, note: tag });
        const r1 = await s.send("POST", `/time-off/policies/${pid}/requests`, period(0, 0));
        const r2 = await s.send("POST", `/time-off/policies/${pid}/users/${me}/requests`, period(2, 3));
        await s.send("POST", `/time-off/policies/${pid}/requests`, period(5, 4));
        await s.send("POST", `/time-off/policies/${BOGUS}/requests`, period(6, 6));
        s.mark("request-list");
        const window = { start: future(-1) + "T00:00:00Z", end: future(9) + "T00:00:00Z" };
        await s.send("POST", "/time-off/requests", { ...window, page: 1, pageSize: 50 });
        await s.send("POST", "/time-off/requests", { ...window, statuses: ["APPROVED"], users: [me], page: 1, pageSize: 1 });
        await s.send("POST", "/time-off/requests", { ...window, statuses: ["PENDING"] });
        await s.get("/time-off/balance/user/" + me);
        s.mark("request-status");
        if (r1.data?.id) await s.send("PATCH", `/time-off/policies/${pid}/requests/${r1.data.id}`, { status: "REJECTED", note: tag });
        await s.send("PATCH", `/time-off/policies/${pid}/requests/${BOGUS}`, { status: "APPROVED" });
        s.mark("request-delete");
        for (const r of [r1, r2]) if (r.data?.id) await s.send("DELETE", `/time-off/policies/${pid}/requests/${r.data.id}`);
        await s.send("DELETE", `/time-off/policies/${pid}/requests/${BOGUS}`);
        await s.send("POST", "/time-off/requests", { ...window });
        s.mark("policy-archive");
        await s.send("DELETE", "/time-off/policies/" + pid);
        await s.send("PATCH", "/time-off/policies/" + pid, { status: "ARCHIVED" });
        await s.get("/time-off/policies/" + pid);
        await s.send("PATCH", "/time-off/policies/" + pid, { status: "ACTIVE" });
        await s.send("PATCH", "/time-off/policies/" + pid, { status: "ARCHIVED" });
    },
    async reports(s, { me, tag, v, made }) {
        const { at, d } = dates(v);
        s.mark("report-setup");
        const pid = await project(s, me, tag + "report", made, { hourlyRate: { amount: 5000 } });
        const pid2 = await project(s, me, tag + "report-2", made, { billable: false });
        const entries = [[pid, 0, 9, 9 + v.hours, true, tag + "one"], [pid, 1, 10, 11, false, tag + "two"],
            [pid2, 1, 13, 13 + v.alt, false, tag + "three"], [pid, 3, 8, 9, true, tag + "four"]];
        for (const [projectId, day, from, to, billable, description] of entries) {
            const e = await s.send("POST", "/time-entries", { start: at(day, from), end: at(day, to), projectId, billable, description });
            if (e.status === 201) made.entries.push(e.data.id);
        }
        s.mark("entry-reads");
        const range = `start=${at(0, 0)}&end=${at(6, 0)}`;
        await s.get(`/user/${me}/time-entries?${range}`);
        await s.get(`/user/${me}/time-entries?${range}&project=${pid}`);
        await s.get(`/user/${me}/time-entries?${range}&page=1&page-size=2`);
        await s.get(`/user/${me}/time-entries?${range}&page=2&page-size=2`);
        await s.get(`/user/${me}/time-entries?${range}&hydrated=true&page-size=1`);
        await s.get(`/user/${me}/time-entries?${range}&description=${encodeURIComponent(tag + "two")}`);
        await s.get("/time-entries/" + made.entries[0]);
        await s.get("/time-entries/" + made.entries[0] + "?hydrated=true");
        await s.get("/time-entries/" + BOGUS);
        s.mark("entry-writes");
        await s.send("PUT", "/time-entries/" + made.entries[1], { start: at(1, 10), end: at(1, 12), projectId: pid, billable: true, description: tag + "two" });
        await s.send("PUT", "/time-entries/" + made.entries[1], { start: at(1, 12), end: at(1, 10), projectId: pid });
        await s.send("POST", "/time-entries", { start: at(2, 10), end: at(2, 9), projectId: pid });
        await s.send("POST", "/time-entries", { start: at(2, 10), end: at(2, 11), projectId: BOGUS });
        const filter = { dateRangeStart: at(0, 0), dateRangeEnd: at(6, 0), timeZone: "UTC", projects: { contains: "CONTAINS", ids: [pid, pid2], status: "ALL" } };
        s.mark("report-detailed");
        for (const extra of [{}, { amountShown: "HIDE_AMOUNT" }, { amountShown: "COST" }, { sortOrder: "ASCENDING" },
            { billable: true }, { billable: false }, { projects: { contains: "CONTAINS", ids: [pid2], status: "ALL" } }]) {
            await s.report("/reports/detailed", { ...filter, ...extra, detailedFilter: { page: 1, pageSize: 50, sortColumn: "DATE" } });
        }
        await s.report("/reports/detailed", { ...filter, detailedFilter: { page: 1, pageSize: 2 } });
        await s.report("/reports/detailed", { ...filter, detailedFilter: { page: 2, pageSize: 2 } });
        await s.report("/reports/detailed", { ...filter, dateRangeEnd: at(-3, 0), detailedFilter: { page: 1, pageSize: 50 } });
        s.mark("report-summary");
        for (const groups of [["PROJECT"], ["USER"], ["PROJECT", "USER"], ["USER", "PROJECT"], ["DATE"], ["PROJECT", "DATE"], ["CLIENT"], ["TAG"], ["PROJECT", "TIMEENTRY"]]) {
            await s.report("/reports/summary", { ...filter, summaryFilter: { groups } });
        }
        await s.report("/reports/summary", { ...filter, amountShown: "HIDE_AMOUNT", summaryFilter: { groups: ["PROJECT"] } });
        await s.report("/reports/summary", { ...filter, summaryFilter: { groups: ["PROJECT"], sortColumn: "DURATION" } });
        s.mark("report-weekly");
        for (const extra of [{ weeklyFilter: { group: "PROJECT", subgroup: "TIME" } }, { weeklyFilter: { group: "USER", subgroup: "TIME" } },
            { weeklyFilter: { group: "PROJECT", subgroup: "EARNED" } }, { weeklyFilter: { group: "USER", subgroup: "PROJECT" } }, { amountShown: "HIDE_AMOUNT", weeklyFilter: { group: "PROJECT", subgroup: "TIME" } }]) {
            await s.report("/reports/weekly", { ...filter, ...extra });
        }
        s.mark("report-attendance");
        const people = { users: { contains: "CONTAINS", ids: [me], status: "ALL" } };
        await s.report("/reports/attendance", { ...filter, ...people, attendanceFilter: { page: 1, pageSize: 50 } });
        await s.report("/reports/attendance", { ...filter, ...people, attendanceFilter: { page: 1, pageSize: 50, sortColumn: "DATE", sortOrder: "ASCENDING" } });
        await s.report("/reports/attendance", { ...filter, ...people, dateRangeEnd: at(-3, 0), attendanceFilter: { page: 1, pageSize: 50 } });
        s.mark("report-expense");
        await s.report("/reports/expenses/detailed", { dateRangeStart: at(0, 0), dateRangeEnd: at(6, 0), timeZone: "UTC", projects: filter.projects, detailedFilter: { page: 1, pageSize: 50 } });
        await s.report("/reports/expenses/detailed", { dateRangeStart: d(0) + "T00:00:00Z", dateRangeEnd: d(6) + "T00:00:00Z", timeZone: "UTC", users: people.users, page: 1, pageSize: 10 });
        s.mark("entry-delete");
        await s.send("DELETE", "/time-entries/" + made.entries.pop());
        await s.report("/reports/summary", { ...filter, summaryFilter: { groups: ["PROJECT"] } });
    },
    async templates(s, { me, tag, made }) {
        s.mark("template-setup");
        const pid = await project(s, me, tag + "template", made, { note: tag });
        await s.send("POST", `/projects/${pid}/tasks`, { name: tag + "task" });
        s.mark("template-mark");
        await s.send("PATCH", `/projects/${pid}/template`, { isTemplate: true });
        await s.get(`/projects/${pid}`);
        await s.get(`/projects?is-template=true&name=${encodeURIComponent(tag)}`);
        await s.get(`/projects?is-template=false&name=${encodeURIComponent(tag)}`);
        s.mark("template-create");
        const copy = await s.send("POST", "/projects/from-template", { templateProjectId: pid, name: tag + "from-template", isPublic: false, color: "#FF5722" });
        if (copy.data?.id) made.projects.push(copy.data.id);
        await s.send("POST", "/projects/from-template", { templateProjectId: pid, name: tag + "from-template" });
        await s.send("POST", "/projects/from-template", { templateProjectId: BOGUS, name: tag + "bogus" });
        if (copy.data?.id) {
            await s.get(`/projects/${copy.data.id}`);
            await s.get(`/projects/${copy.data.id}/tasks`);
        }
        s.mark("template-unmark");
        await s.send("PATCH", `/projects/${pid}/template`, { isTemplate: false });
        await s.send("PATCH", `/projects/${BOGUS}/template`, { isTemplate: true });
        await s.get(`/projects?is-template=true&name=${encodeURIComponent(tag)}`);
    },
    async scheduling(s, { me, tag, v, made }) {
        const { future } = dates(v);
        s.mark("assignment-setup");
        const pid = await project(s, me, tag + "schedule", made);
        const span = (a, b) => ({ start: future(a) + "T00:00:00Z", end: future(b) + "T23:59:59Z" });
        s.mark("assignment-create");
        const body = { userId: me, projectId: pid, ...span(0, 4), hoursPerDay: v.hours, includeNonWorkingDays: false, billable: true, note: tag,
            recurringAssignment: { repeat: false, weeks: 1 } };
        const a1 = await s.send("POST", "/scheduling/assignments/recurring", body);
        const a2 = await s.send("POST", "/scheduling/assignments/recurring", { ...body, ...span(7, 8), hoursPerDay: v.alt, recurringAssignment: { repeat: true, weeks: 2 } });
        for (const a of [a1, a2]) for (const item of [a.data].flat()) if (item?.id) made.assignments.push(item.id);
        await s.send("POST", "/scheduling/assignments/recurring", { ...body, ...span(4, 0) });
        await s.send("POST", "/scheduling/assignments/recurring", { ...body, projectId: BOGUS });
        s.mark("assignment-read");
        const q = `start=${future(-1)}T00:00:00Z&end=${future(20)}T00:00:00Z`;
        await s.get(`/scheduling/assignments/all?${q}`);
        await s.get(`/scheduling/assignments/all?${q}&page=1&page-size=1`);
        await s.get(`/scheduling/assignments/projects/totals/${pid}?${q}`);
        await s.send("POST", "/scheduling/assignments/projects/totals", { start: future(-1) + "T00:00:00Z", end: future(20) + "T00:00:00Z", search: tag, page: 1, pageSize: 10 });
        await s.get(`/scheduling/assignments/users/${me}/totals?${q}`);
        await s.send("POST", "/scheduling/assignments/user-filter/totals", { start: future(-1) + "T00:00:00Z", end: future(20) + "T00:00:00Z", userFilter: { contains: "CONTAINS", ids: [me], status: "ACTIVE" }, page: 1, pageSize: 10 });
        const first = [a1.data].flat()[0]?.id;
        if (first) {
            s.mark("assignment-update");
            await s.send("PATCH", `/scheduling/assignments/recurring/${first}`, { ...span(0, 3), hoursPerDay: v.alt, billable: false, note: tag, seriesUpdateOption: "THIS_ONE" });
            const c = await s.send("POST", `/scheduling/assignments/${first}/copy`, { userId: me, seriesUpdateOption: "THIS_ONE" });
            for (const item of [c.data].flat()) if (item?.id) made.assignments.push(item.id);
            await s.send("PUT", "/scheduling/assignments/publish", { ...span(-1, 20), notifyUsers: false, userFilter: { contains: "CONTAINS", ids: [me], status: "ACTIVE" } });
            const series = [a2.data].flat()[0]?.id;
            if (series) await s.send("PUT", `/scheduling/assignments/series/${series}`, { ...span(7, 9), repeat: true, weeks: 1 });
            await s.get(`/scheduling/assignments/all?${q}`);
        }
        await s.send("PATCH", `/scheduling/assignments/recurring/${BOGUS}`, { ...span(0, 1), hoursPerDay: 1, seriesUpdateOption: "THIS_ONE" });
        s.mark("assignment-delete");
        for (const id of [...made.assignments]) {
            const r = await s.send("DELETE", `/scheduling/assignments/recurring/${id}?seriesUpdateOption=ALL`);
            if (r.status < 300) made.assignments.splice(made.assignments.indexOf(id), 1);
        }
        await s.get(`/scheduling/assignments/all?${q}`);
    },
    async holidays(s, { me, tag, v, made }) {
        const { future } = dates(v);
        s.mark("holiday-create");
        const body = { name: tag + "holiday", datePeriod: { startDate: future(0), endDate: future(v.alt) }, occursAnnually: false,
            everyoneIncludingNew: false, users: { contains: "CONTAINS", ids: [me], status: "ACTIVE" },
            userGroups: { contains: "CONTAINS", ids: [], status: "ACTIVE" }, color: "#9C27B0",
            automaticTimeEntryCreation: { enabled: false, defaultEntities: {} } };
        const h = await s.send("POST", "/holidays", body);
        if (h.data?.id) made.holidays.push(h.data.id);
        const h2 = await s.send("POST", "/holidays", { ...body, name: tag + "annual", occursAnnually: true, datePeriod: { startDate: future(9), endDate: future(9) } });
        if (h2.data?.id) made.holidays.push(h2.data.id);
        await s.send("POST", "/holidays", { ...body, name: "" });
        await s.send("POST", "/holidays", { ...body, datePeriod: { startDate: future(5), endDate: future(1) } });
        s.mark("holiday-read");
        await s.get(`/holidays/in-period?assigned-to=${me}&start=${future(-1)}T00:00:00Z&end=${future(12)}T00:00:00Z`);
        await s.get(`/holidays/in-period?assigned-to=${me}&start=${future(20)}T00:00:00Z&end=${future(22)}T00:00:00Z`);
        await s.get(`/holidays/in-period?assigned-to=${BOGUS}&start=${future(-1)}T00:00:00Z&end=${future(12)}T00:00:00Z`);
        s.mark("holiday-update");
        if (h.data?.id) {
            await s.send("PUT", "/holidays/" + h.data.id, { ...body, name: tag + "holiday-moved", datePeriod: { startDate: future(1), endDate: future(1) } });
            await s.send("PUT", "/holidays/" + h.data.id, { ...body, name: "" });
        }
        await s.send("PUT", "/holidays/" + BOGUS, body);
        await s.get(`/holidays/in-period?assigned-to=${me}&start=${future(-1)}T00:00:00Z&end=${future(12)}T00:00:00Z`);
        s.mark("holiday-delete");
        for (const id of [...made.holidays]) {
            const r = await s.send("DELETE", "/holidays/" + id);
            if (r.status < 300) made.holidays.splice(made.holidays.indexOf(id), 1);
        }
        await s.send("DELETE", "/holidays/" + BOGUS);
        await s.get(`/holidays/in-period?assigned-to=${me}&start=${future(-1)}T00:00:00Z&end=${future(12)}T00:00:00Z`);
    },
};

async function cleanup(s, made) {
    s.mark("cleanup");
    let ok = true;
    const check = (r) => { if (r.status >= 300 && r.status !== 404) ok = false; };
    for (const id of made.assignments) check(await s.send("DELETE", `/scheduling/assignments/recurring/${id}?seriesUpdateOption=ALL`));
    for (const id of made.holidays) check(await s.send("DELETE", "/holidays/" + id));
    for (const id of made.entries) check(await s.send("DELETE", "/time-entries/" + id));
    for (const id of made.policies) {
        const current = await s.get("/time-off/policies/" + id);
        if (current.status === 200 && current.data?.status !== "ARCHIVED") await s.send("PATCH", "/time-off/policies/" + id, { status: "ARCHIVED" });
        if (current.status === 200) check(await s.send("DELETE", "/time-off/policies/" + id));
    }
    for (const id of made.projects) {
        await s.send("PUT", "/projects/" + id, { archived: true });
        check(await s.send("DELETE", "/projects/" + id));
    }
    return ok;
}

if (import.meta.url === `file://${process.argv[1]}`) {
    const [name, variant, flag] = process.argv.slice(2);
    const key = process.env.CLOCKIFY_DEV_API_KEY?.trim();
    if (!key || !sessions[name] || !variants[variant]) throw new Error("usage: developer-sessions.mjs <" + Object.keys(sessions).join("|") + "> <a|b> [--quiet]");
    const quiet = flag === "--quiet";
    const user = await fetch("https://developer.clockify.me/api/v1/user", { headers: { "X-Api-Key": key } }).then((r) => r.json());
    if (user?.activeWorkspace !== DEVELOPER_WORKSPACE && user?.defaultWorkspace !== DEVELOPER_WORKSPACE) throw new Error("unexpected_user_workspace");
    const me = user.id;
    const s = createSession({ key, feature: "developer-" + name, quiet });
    const made = { projects: [], entries: [], policies: [], assignments: [], holidays: [] };
    const tag = "zz-sdk-test-" + Date.now() + "-" + variant + "-";
    let ok = false, failure;
    try {
        await s.get("");
        await sessions[name](s, { me, tag, v: variants[variant], made });
    } catch (error) {
        failure = error;
    } finally {
        ok = await cleanup(s, made);
        const file = save(s.cassette(), variant, [key, me]);
        console.log(`Recorded ${s.cassette().rows.length} calls in ${file}; cleanup ${ok ? "complete" : "INCOMPLETE"}` +
            (failure ? "; stopped: " + String(failure.message).replace(/[a-f0-9]{24}/g, "<id>") : ""));
    }
}
