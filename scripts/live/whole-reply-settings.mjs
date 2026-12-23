// The states of settings-session.mjs: what Clockify answers while one setting of the workspace is changed.
//
// `change` says what a person sets in the web app. `wants` names the settings that differ then, with their value or a test of
// it, and `follows` the ones that may differ with them. prepare() makes the records while the settings are the baseline.
// cases() sends the requests that the setting decides; the setting stays changed as long as it runs. The roles without
// rights come first, because a request that Clockify accepts may use up its record.
import { ALL_ROLES, HOURS, PAGE, UNKNOWN, emptyRange, iso, noNotices, noTimers, nowPlus, oneOf, reportOf, span } from "./whole-reply-helpers.mjs";
import { asker, daysFrom, policyMaker, scope, submissions } from "./whole-reply-leave.mjs";

const DAY_MS = 24 * HOURS * 1000;
const LOWER_FIRST = ["member", "team_manager", "admin", "owner"];
const RUNNING = "/time-entries/status/in-progress";
const dayAfter = (day, days = 1) => iso(Date.parse(day) + days * DAY_MS).slice(0, 10);
/** The entries of one day, for a list. */
const onDay = (day, more) => ({ ...PAGE, start: day + "T00:00:00Z", end: dayAfter(day) + "T00:00:00Z", ...more });
const reports = { detailed: { detailedFilter: { page: 1, pageSize: 50 } }, summary: { summaryFilter: { groups: ["USER", "PROJECT", "TIMEENTRY"] } },
    weekly: { weeklyFilter: { group: "USER", subgroup: "TIME" } }, attendance: { attendanceFilter: { page: 1, pageSize: 50 } } };

/** The requests that both a preparation and the cases of a state need. */
function kit({ call, make, claim, name, users }) {
    return {
        entriesOf: (role) => "/user/" + users[role] + "/time-entries",
        /** The body of an entry of one hour. */
        work: (start, project, label, more) => ({ ...span(start, HOURS), projectId: project.id, description: name(label), billable: true, ...more }),
        spent: (role, date, { project, category }, label, more) => ({ amount: 12.5, date: date + "T00:00:00Z", notes: name(label), userId: users[role], categoryId: category.id, projectId: project.id, billable: true, ...more }),
        /** A create that Clockify may refuse. The script removes the record at the end. */
        async create(kind, role, label, tail, body, more) {
            const { status, data } = await call(role, label, "POST", tail, { body });
            if (status < 300 && data?.id) claim(kind, data.id, body?.name, more);
            return status < 300 ? data : undefined;
        },
        project: (label, more) => make("project", "owner", "project." + label, { name: name(label), isPublic: true, billable: true, ...more }),
        category: () => make("category", "owner", "category", { name: name("category") }),
        report: (role, label, kind, body) => call(role, "report." + kind + "." + label, "POST", "/reports/" + kind, { body: { ...body, ...reports[kind] }, all: true }),
        expenseReport: (role, label, body) => call(role, "report.expenses." + label, "POST", "/reports/expenses/detailed", { body: { ...body, page: 1, pageSize: 50 }, all: true }),
    };
}

/** What a person earns and costs in the lists of people. */
const ratesOf = (user) => ({ id: user.id, memberships: user.memberships?.map(({ membershipType, hourlyRate, costRate }) => ({ membershipType, hourlyRate, costRate })) });
/** The two lists of people, cut down to the rates of the run's four people. The rates of anybody else stay out of the file. */
async function peopleAndRates({ call, users }, role) {
    const cut = { all: true, keep: (list) => list.filter(({ id }) => Object.values(users).includes(id)).map(ratesOf) };
    await call(role, "people", "GET", "/users", { query: { ...PAGE, memberships: "WORKSPACE" }, ...cut });
    await call(role, "people.info", "POST", "/users/info", { body: { memberships: "WORKSPACE", pageSize: 200 }, ...cut });
}

/** Projects whose amounts a role may or may not see: each has one of them, and two are hard to reach. */
export async function projectsWithAmounts({ call, make, name, users }) {
    const since = "2016-01-01T00:00:00Z", project = (label, more) => make("project", "owner", "project." + label, { name: name(label), isPublic: true, billable: true, ...more }), made = {};
    made.budget = await project("budget");
    await call("owner", "budget.estimate", "PATCH", "/projects/" + made.budget.id + "/estimate", { body: { timeEstimate: { active: false }, budgetEstimate: { estimate: 100_000, type: "MANUAL", active: true } } });
    made["cost-rate"] = await project("cost-rate", { costRate: { amount: 2000, since } });
    made["member-cost"] = await project("member-cost");
    await call("owner", "member-cost.member", "POST", "/projects/" + made["member-cost"].id + "/memberships", { body: { userIds: [users.member], remove: false } });
    for (const [kind, amount] of [["cost", 1500], ["hourly", 6500]]) await call("owner", "member-cost.member." + kind, "PUT", "/projects/" + made["member-cost"].id + "/users/" + users.member + "/" + kind + "-rate", { body: { amount, since } });
    made.private = await project("private", { isPublic: false, costRate: { amount: 2100, since }, hourlyRate: { amount: 5100, since } });
    await call("owner", "private.people", "POST", "/projects/" + made.private.id + "/memberships", { body: { userIds: [users.member, users.team_manager], remove: false } });
    made.archived = await project("archived", { costRate: { amount: 2200, since }, hourlyRate: { amount: 5200, since } });
    await call("owner", "archived.archive", "PUT", "/projects/" + made.archived.id, { body: { name: made.archived.name, archived: true, billable: true, isPublic: true } });
    made.task = await make("task", "owner", "task.with-budget", { name: name("with-budget"), budgetEstimate: 900 }, { tail: "/projects/" + made.budget.id + "/tasks" });
    return made;
}

/** The rates and amounts that each role sees, while a setting says who sees them or whether tasks have some. */
const ratesWhile = (head) => ({
    ...head,
    async prepare(run) {
        const { call, make, quiet, undo, name, users, roster } = run, { work, project: projectOf } = kit(run), days = ["2016-07-05", "2016-07-12"];
        noNotices(roster);
        await emptyRange(quiet, "2016-07-04", 14, Object.values(users));
        const project = await projectOf("rates", { hourlyRate: { amount: 5000, since: "2016-01-01T00:00:00Z" }, costRate: { amount: 2000, since: "2016-01-01T00:00:00Z" } }), tail = "/projects/" + project.id + "/tasks";
        const task = await make("task", "owner", "task", { name: name("task") }, { tail }), bare = await make("task", "owner", "task.without-rate", { name: name("bare") }, { tail });
        const entries = {};
        for (const role of ALL_ROLES) {
            entries[role] = [];
            for (const taskId of [task.id, undefined]) entries[role].push((await make("entry", role, "entry", work(days[0] + "T08:00:00Z", project, role, { taskId }))).id);
        }
        const { data: request } = await call("member", "submit", "POST", "/approval-requests", { body: { periodStart: "2016-07-04T00:00:00Z", period: "WEEKLY" } });
        undo.push(() => quiet("member", "PATCH", "/approval-requests/" + request.id, { body: { state: "WITHDRAWN_SUBMISSION" } }));
        return { project, tail, task, bare, entries, days, amounts: await projectsWithAmounts(run) };
    },
    async cases(run, { project, tail, task, bare, entries, days, amounts: { task: withBudget, ...amounts } }) {
        const { call, users } = run, { create, entriesOf, report, work } = kit(run), since = "2016-01-01T00:00:00Z", at = tail + "/" + task.id;
        for (const [index, role] of LOWER_FIRST.entries()) {
            for (const kind of ["hourly", "cost"]) {
                const { status } = await call(role, "task-rate.set." + kind, "PUT", at + "/" + kind + "-rate", { body: { amount: (kind === "hourly" ? 7000 : 3000) + 100 * index, since } });
                if (status < 300) await call("owner", "task-rate.after." + kind, "GET", at);
            }
        }
        await call("owner", "task-rate.without-since", "PUT", tail + "/" + bare.id + "/hourly-rate", { body: { amount: 6000 } });
        for (const role of LOWER_FIRST) for (const [label, taskId] of [["task", task.id], ["other-task", bare.id], ["no-task", undefined]]) {
            await create("entry", role, "create." + label, "/time-entries", work(days[1] + "T08:00:00Z", project, "new-" + role, { taskId }));
        }
        for (const role of LOWER_FIRST) {
            const other = role === "member" ? "owner" : "member", hydrated = { hydrated: "true" };
            for (const [label, id] of Object.entries({ "own.task": entries[role][0], "own.no-task": entries[role][1], "other.task": entries[other][0] })) {
                await call(role, "entry." + label, "GET", "/time-entries/" + id);
                await call(role, "entry." + label + ".hydrated", "GET", "/time-entries/" + id, { query: hydrated });
            }
            await call(role, "entries.own", "GET", entriesOf(role), { query: onDay(days[0]) });
            await call(role, "entries.other.hydrated", "GET", entriesOf(other), { query: onDay(days[0], hydrated) });
            await call(role, "task", "GET", at);
            await call(role, "tasks", "GET", tail, { query: PAGE });
            await call(role, "project", "GET", "/projects/" + project.id);
            await call(role, "project.hydrated", "GET", "/projects/" + project.id, { query: hydrated });
            await call(role, "projects", "GET", "/projects", { query: { ...PAGE, name: project.name, ...hydrated } });
            for (const [label, { id }] of Object.entries(amounts)) await call(role, "amounts." + label, "GET", "/projects/" + id);
            await call(role, "amounts.list", "GET", "/projects", { query: { ...PAGE, name: run.name("") } });
            await call(role, "amounts.task", "GET", "/projects/" + amounts.budget.id + "/tasks/" + withBudget.id);
            await peopleAndRates(run, role);
            await call(role, "workspace", "GET", "", { all: true, keep: ({ id, hourlyRate, costRate, memberships }) => ({ id, hourlyRate, costRate, memberships: memberships.filter(({ userId }) => Object.values(users).includes(userId)).map(({ userId, membershipType, ...item }) => ({ userId, membershipType, hourlyRate: item.hourlyRate, costRate: item.costRate })) }) });
            await call(role, "requests.pending", "GET", "/approval-requests", { query: { ...PAGE, status: "PENDING" } });
            for (const amountShown of ["EARNED", "COST", "PROFIT"]) for (const kind of ["detailed", "summary", "weekly"]) {
                await report(role, amountShown, kind, { ...reportOf("2016-07-04", 7, oneOf(users.member, users.owner)), amountShown });
            }
        }
    },
});
const rates = ratesWhile({
    change: "everyone may see billable rates (\"Who can see billable rates\"), and tasks have rates (\"Task rates\" on)",
    wants: { onlyAdminsSeeBillableRates: false, taskRateEnabled: true }, follows: ["taskBillableEnabled"],
    description: "Rates of entries, tasks, projects and people for each role while everyone sees billable rates and tasks have rates.",
});
const taskRates = ratesWhile({
    change: "tasks have rates (\"Task rates\" on), and still only admins see billable rates",
    wants: { taskRateEnabled: true }, follows: ["taskBillableEnabled"],
    description: "Rates of entries, tasks, projects and people for each role while tasks have rates and only admins see billable rates.",
});

const isLockDate = (value) => typeof value === "string" && Date.parse(value) > Date.now() - 10 * DAY_MS && Date.parse(value) <= Date.now();
const lock = {
    change: "lock time entries before a date (\"Lock timesheets\"): any date from 9 days ago to today, no automatic lock",
    wants: { lockTimeEntries: isLockDate }, follows: ["lockTimeZone"],
    description: "Time entries, timers, expenses and an approval request before and after the lock date, for each role.",
    async prepare(run) {
        const { call, make, quiet, undo, name, users, roster } = run, { category, entriesOf, project: projectOf, spent, work } = kit(run);
        noNotices(roster);
        // A timer that runs for days would send an email to a person with this notice.
        if (roster.some(({ id, settings }) => Object.values(users).includes(id) && settings?.longRunning)) throw new Error("a person gets notices of long timers");
        await noTimers(quiet, users);
        const old = "2015-06-02", soon = nowPlus(3 * DAY_MS).slice(0, 10);
        for (const day of [old, soon]) await emptyRange(quiet, dayAfter(day, -1), 3, Object.values(users));
        const kinds = { project: await projectOf("lock"), category: await category() }, records = {};
        for (const role of LOWER_FIRST) {
            const own = records[role] = {};
            for (const [label, day] of Object.entries({ locked: old, lockedToo: old, open: soon, openToo: soon })) own[label] = (await make("entry", role, "entry." + label, work(day + "T08:00:00Z", kinds.project, label + "-" + role))).id;
            for (const [label, day] of Object.entries({ spentLocked: old, spentOpen: soon })) own[label] = (await make("expense", role, "expense." + label, spent(role, day, kinds, label + "-" + role))).id;
        }
        for (const role of LOWER_FIRST) records[role].timer = (await make("entry", role, "timer.start", { start: nowPlus(-12 * DAY_MS), projectId: kinds.project.id, description: name("timer-" + role) })).id;
        // A refused stop leaves the timer running until the lock is off.
        undo.push(async () => { for (const role of LOWER_FIRST) await quiet(role, "PATCH", entriesOf(role), { body: { end: nowPlus(0) } }); });
        await call("owner", "timers", "GET", RUNNING, { query: PAGE });
        return { ...kinds, records, old, soon };
    },
    async cases(run, { project, category, records, old, soon }, { lockTimeEntries }) {
        const { call, quiet, undo, users } = run, { create, entriesOf, expenseReport, report, spent, work } = kit(run);
        // A trial has no lock date.
        const cut = Date.parse(lockTimeEntries ?? nowPlus(-2 * DAY_MS)), hydrated = { hydrated: "true" };
        const locked = (label, more) => work(old + "T08:00:00Z", project, label, more), open = (label) => work(soon + "T08:00:00Z", project, label);
        const read = (role, label, id, query) => call(role, "read." + label, "GET", "/time-entries/" + id, { query });
        for (const role of LOWER_FIRST) {
            const own = records[role], at = entriesOf(role);
            for (const label of ["locked", "open", "timer"]) await read(role, label, own[label]);
            await read(role, "locked.hydrated", own.locked, hydrated);
            for (const [label, day] of Object.entries({ locked: old, open: soon })) for (const query of [undefined, hydrated]) await call(role, "list." + label + (query ? ".hydrated" : ""), "GET", at, { query: onDay(day, query) });
            await call(role, "batch", "POST", "/time-entries/batch", { body: { timeEntryIds: [own.locked, own.open] } });

            await create("entry", role, "create.locked", "/time-entries", locked("new-" + role));
            await create("entry", role, "create.open", "/time-entries", open("new-" + role));
            await create("entry", role, "create.over-the-lock", "/time-entries", { ...open("over-" + role), start: iso(cut - HOURS * 1000), end: iso(cut + HOURS * 1000) });
            for (const [label, user] of [["itself", role], ["member", "member"]]) if (label !== user || role !== "member") {
                await create("entry", role, "create-for." + label + ".locked", entriesOf(user), locked("for-" + label));
                await create("entry", role, "create-for." + label + ".open", entriesOf(user), open("for-" + label));
            }
            const update = (label, id, body) => call(role, "update." + label, "PUT", "/time-entries/" + id, { body });
            await update("locked", own.locked, locked("changed-" + role));
            await update("open", own.open, open("changed-" + role));
            await update("out-of-the-lock", own.locked, open("out-" + role));
            await update("into-the-lock", own.open, locked("in-" + role));
            for (const label of ["locked", "open"]) await read(role, label + ".after-moves", own[label]);
            await call(role, "bulk-update.both", "PUT", at, { body: [{ id: own.lockedToo, ...locked("bulk-" + role) }, { id: own.openToo, ...open("bulk-" + role) }] });
            for (const label of ["lockedToo", "openToo"]) await read(role, label + ".after-bulk-update", own[label]);
            await create("entry", role, "duplicate.locked", at + "/" + own.lockedToo + "/duplicate");
            await call(role, "bulk-delete.both", "DELETE", at, { query: [["time-entry-ids", own.lockedToo], ["time-entry-ids", own.openToo]] });
            for (const label of ["lockedToo", "openToo"]) await read(role, label + ".after-bulk-delete", own[label]);
            if (role !== "member") {
                await update("of-member.locked", records.member.locked, locked("by-" + role));
                await update("of-member.open", records.member.open, open("by-" + role));
            }

            // The timer started before the lock. Then a new one that starts before it.
            await call(role, "timer.stop", "PATCH", at, { body: { end: nowPlus(0) } });
            await read(role, "timer.after-stop", own.timer);
            const { end, ...start } = { ...open("late-" + role), start: iso(cut - HOURS * 1000) };
            await create("entry", role, "timer.start-before-the-lock", "/time-entries", start);
            await call(role, "timer.stop-again", "PATCH", at, { body: { end: nowPlus(0) } });
        }
        await call("owner", "timers.after", "GET", RUNNING, { query: PAGE });
        for (const invoiced of [true, false]) await call("owner", "invoiced." + invoiced, "PATCH", "/time-entries/invoiced", { body: { timeEntryIds: [records.member.locked], invoiced } });

        const kinds = { project, category };
        for (const role of LOWER_FIRST) {
            const { spentLocked, spentOpen } = records[role];
            for (const [label, id] of Object.entries({ locked: spentLocked, open: spentOpen })) await call(role, "expense.read." + label, "GET", "/expenses/" + id);
            await create("expense", role, "expense.create.locked", "/expenses", spent(role, old, kinds, "new-" + role));
            await create("expense", role, "expense.create.open", "/expenses", spent(role, soon, kinds, "new-" + role));
            const update = (label, id, day, changeFields) => call(role, "expense.update." + label, "PUT", "/expenses/" + id, { body: { ...spent(role, day, kinds, "changed-" + role), changeFields } });
            await update("locked", spentLocked, old, "NOTES");
            await update("open", spentOpen, soon, "NOTES");
            await update("into-the-lock", spentOpen, old, "DATE");
            await call(role, "expense.list", "GET", "/expenses", { query: PAGE });
        }
        const week = { periodStart: "2015-06-01T00:00:00Z", period: "WEEKLY" };
        const { data: request } = await call("member", "request.submit", "POST", "/approval-requests", { body: week });
        if (request?.id) undo.push(() => quiet("member", "PATCH", "/approval-requests/" + request.id, { body: { state: "WITHDRAWN_SUBMISSION" } }));
        for (const role of ["member", "owner"]) {
            await call(role, "request.list", "GET", "/approval-requests", { query: { ...PAGE, status: "PENDING" } });
            for (const [label, day] of Object.entries({ locked: old, open: soon })) {
                const range = reportOf(day, 1, oneOf(...Object.values(users)));
                await report(role, label, "detailed", range);
                await expenseReport(role, label, range);
            }
        }
        if (request?.id) await call("member", "request.withdraw", "PATCH", "/approval-requests/" + request.id, { body: { state: "WITHDRAWN_SUBMISSION" } });
        for (const role of LOWER_FIRST) {
            const own = records[role];
            for (const label of ["locked", "open"]) await call(role, "delete." + label, "DELETE", "/time-entries/" + own[label]);
            for (const [label, id] of Object.entries({ locked: own.spentLocked, open: own.spentOpen })) await call(role, "expense.delete." + label, "DELETE", "/expenses/" + id);
        }
    },
};

const timeOff = {
    change: "switch the feature Time off off for the whole workspace",
    wants: { "timeOff.active": false },
    description: "Time-off policies, requests, balances and holidays for each role while time off is switched off.",
    async prepare(run) {
        const { call, make, quiet, undo, name, users, roster } = run, policy = policyMaker(run);
        noNotices(roster);
        const days = await policy("days"), spare = {}, requests = {}, holidays = {}, toDecide = {};
        for (const role of ["admin", "owner"]) spare[role] = await policy("spare-" + role);
        const pathOf = (id) => "/time-off/policies/" + days.id + "/requests/" + id;
        const submit = async (role, date) => {
            const { data } = await call(role, "submit", "POST", "/time-off/policies/" + days.id + "/requests", { body: { note: name(role), timeOffPeriod: daysFrom(date) } });
            undo.push(() => quiet("owner", "DELETE", pathOf(data.id)));
            return data.id;
        };
        for (const [index, role] of ALL_ROLES.entries()) {
            requests[role] = await submit(role, "2027-06-0" + (1 + index));
            toDecide[role] = await submit("member", "2027-06-" + (14 + index));
            holidays[role] = await make("holiday", "owner", "holiday", { name: name("day-" + role), datePeriod: { startDate: "2099-03-1" + index, endDate: "2099-03-1" + index }, occursAnnually: false, ...scope(users.member, users.owner) });
        }
        await call("owner", "grant", "POST", "/time-off/balance/assignment", { body: { note: name("grant"), userIds: [users.member], policyId: days.id, balance: 2 } });
        const { data: [grant] } = await call("owner", "grants", "GET", "/time-off/balance/assignment/user/" + users.member + "/policy/" + days.id);
        return { days, spare, requests, toDecide, holidays, grant };
    },
    async cases(run, { days, spare, requests, toDecide, holidays, grant }) {
        const { call, name, users } = run, { create } = kit(run);
        const june = { start: "2027-06-01T00:00:00Z", end: "2027-06-30T23:59:59Z", page: 1, pageSize: 50, statuses: ["ALL"] }, grants = "/time-off/balance/assignment";
        const policyOf = (label) => ({ name: name(label), timeUnit: "DAYS", allowHalfDay: false, allowNegativeBalance: true, approve: { requiresApproval: true, specificMembers: false, teamManagers: false, userIds: [] }, ...scope(users.member, users.owner) });
        const holidayOf = (label, day) => ({ name: name(label), datePeriod: { startDate: day, endDate: day }, occursAnnually: false, ...scope(users.member, users.owner) });
        for (const [index, role] of LOWER_FIRST.entries()) {
            const act = (label, method, tail, body, query) => call(role, label, method, tail, { body, query }), policy = "/time-off/policies/" + days.id;
            await act("policies.list", "GET", "/time-off/policies", undefined, { ...PAGE, status: "ALL" });
            await act("policies.get", "GET", policy);
            await create("policy", role, "policies.create", "/time-off/policies", policyOf("new-" + role));
            await act("policies.update", "PUT", policy, { ...policyOf("changed-" + role), ...scope(...ALL_ROLES.map((one) => users[one])) });
            const used = "/time-off/policies/" + (spare[role] ?? days).id;
            await act("policies.archive", "PATCH", used, { status: "ARCHIVED" });
            await act("policies.delete", "DELETE", used);

            await act("requests.list", "POST", "/time-off/requests", june);
            await create("request", role, "requests.submit", policy + "/requests", { note: name("new-" + role), timeOffPeriod: daysFrom("2027-06-" + (21 + index)) }, { policyId: days.id });
            await create("request", role, "requests.submit-for-user", policy + "/users/" + users.member + "/requests", { note: name("for-member"), timeOffPeriod: daysFrom("2027-07-0" + [1, 2, 5, 6][index]) }, { policyId: days.id });
            await act("requests.reject", "PATCH", policy + "/requests/" + toDecide[role], { status: "REJECTED" });
            await act("requests.withdraw", "DELETE", policy + "/requests/" + requests[role]);

            await act("balance.of-policy", "GET", "/time-off/balance/policy/" + days.id, undefined, PAGE);
            await act("balance.of-user", "GET", "/time-off/balance/user/" + users[role], undefined, PAGE);
            await act("balance.set", "PATCH", "/time-off/balance/policy/" + days.id, { note: name("set"), userIds: [users.member], value: 3 + index });
            await act("grants.list", "GET", grants + "/user/" + users.member + "/policy/" + days.id);
            await act("grants.create", "POST", grants, { note: name("grant-" + role), userIds: [users.owner], policyId: days.id, balance: 1 });
            await act("grants.change", "PUT", grants + "/" + grant.id + "/user/" + users.member + "/policy/" + days.id, { note: name("change"), balanceChange: 1 });

            await act("holidays.list", "GET", "/holidays");
            await act("holidays.in-period", "GET", "/holidays/in-period", undefined, { "assigned-to": users.member, start: "2099-03-01T00:00:00Z", end: "2099-03-31T23:59:59Z" });
            await create("holiday", role, "holidays.create", "/holidays", holidayOf("new-" + role, "2099-04-0" + (1 + index)));
            await act("holidays.update", "PUT", "/holidays/" + holidays[role].id, holidayOf("changed-" + role, "2099-03-2" + index));
            await act("holidays.delete", "DELETE", "/holidays/" + holidays[role].id);
        }
        // What Clockify looks at first: the switch, the record or the body.
        for (const role of ["member", "owner"]) {
            const never = "/time-off/policies/" + UNKNOWN;
            await call(role, "never.get", "GET", never);
            await call(role, "never.submit", "POST", never + "/requests", { body: { note: name("never"), timeOffPeriod: daysFrom("2027-06-28") } });
            await call(role, "never.balance", "GET", "/time-off/balance/policy/" + UNKNOWN, { query: PAGE });
            await call(role, "never.holiday", "DELETE", "/holidays/" + UNKNOWN);
            for (const [label, tail] of Object.entries({ policy: "/time-off/policies", request: "/time-off/policies/" + days.id + "/requests", grant: grants, holiday: "/holidays" })) await call(role, "empty." + label, "POST", tail, { body: {} });
            await call(role, "empty.requests-list", "POST", "/time-off/requests", { body: {} });
        }
        await call("admin", "grants.remove", "DELETE", grants + "/" + grant.id + "/user/" + users.member + "/policy/" + days.id, { body: { note: name("remove") } });
    },
};

const entries = {
    change: "only admins may see everybody's time entries (\"Who can see team's time entries\" or \"See time spent by everyone\")",
    wants: { onlyAdminsSeeAllTimeEntries: true },
    description: "Time entries, timers, reports and expenses of other people for each role while only admins see everybody's time.",
    async prepare(run) {
        const { make, quiet, name, users } = run, { category, project: projectOf, spent, work } = kit(run), day = "2016-06-14", start = "2016-06-13";
        await noTimers(quiet, users);
        await emptyRange(quiet, start, 7, Object.values(users));
        const kinds = { project: await projectOf("team"), category: await category() }, ids = {}, expense = {};
        const tag = await make("tag", "owner", "tag", { name: name("tag") });
        for (const role of ALL_ROLES) ids[role] = (await make("entry", role, "entry", work(day + "T08:00:00Z", kinds.project, role, { tagIds: [tag.id] }))).id;
        for (const role of ["member", "owner"]) expense[role] = (await make("expense", role, "expense", spent(role, day, kinds, role))).id;
        const timers = {};
        for (const role of ["member", "owner"]) timers[role] = (await make("entry", role, "timer.start", { start: nowPlus(-60_000), projectId: kinds.project.id, description: name("timer-" + role) })).id;
        return { ids, expense, timers, day, start };
    },
    async cases(run, { ids, expense, timers, day, start }) {
        const { call, users } = run, { entriesOf, expenseReport, report } = kit(run), hydrated = { hydrated: "true" };
        for (const role of LOWER_FIRST) {
            for (const other of role === "member" ? ["member", "owner", "team_manager"] : [role, "member", "owner"].filter((who, i, all) => all.indexOf(who) === i)) {
                const label = other === role ? "own" : "of-" + other;
                for (const query of [undefined, hydrated]) {
                    await call(role, "read." + label + (query ? ".hydrated" : ""), "GET", "/time-entries/" + ids[other], { query });
                    await call(role, "list." + label + (query ? ".hydrated" : ""), "GET", entriesOf(other), { query: onDay(day, query) });
                }
            }
            await call(role, "timers", "GET", RUNNING, { query: PAGE });
            await call(role, "read.timer-of-owner", "GET", "/time-entries/" + timers.owner);
            await call(role, "batch", "POST", "/time-entries/batch", { body: { timeEntryIds: [ids.member, ids.owner] } });
            for (const who of ["member", "owner"]) await call(role, "expense.of-" + who, "GET", "/expenses/" + expense[who]);
            await call(role, "expenses", "GET", "/expenses", { query: PAGE });
            for (const [label, filter] of Object.entries({ "no-filter": undefined, "of-both": oneOf(users.member, users.owner), "of-other": oneOf(role === "member" ? users.owner : users.member) })) {
                for (const kind of Object.keys(reports)) await report(role, label, kind, reportOf(start, 7, filter));
                await expenseReport(role, label, reportOf(start, 7, filter));
            }
        }
        // What Clockify looks at first: the right to see the entries, the person, or the form of the request.
        const wrong = { "start-date": { start: "2024-03-04" }, "end-date": { end: "2024-03-04" }, "page-zero": { page: "0" }, "page-text": { page: "zz" }, "page-size-zero": { "page-size": "0" }, "page-size-5001": { "page-size": "5001" } };
        for (const role of ["member", "team_manager"]) for (const [label, query] of Object.entries(wrong)) {
            await call(role, "wrong." + label + ".own", "GET", entriesOf(role), { query });
            await call(role, "wrong." + label + ".of-owner", "GET", entriesOf("owner"), { query });
        }
        for (const role of LOWER_FIRST) {
            await call(role, "never.list", "GET", "/user/" + UNKNOWN + "/time-entries", { query: onDay(day) });
            await call(role, "never.read", "GET", "/time-entries/" + UNKNOWN);
        }
        await call("member", "never.list.page-text", "GET", "/user/" + UNKNOWN + "/time-entries", { query: { page: "zz" } });
    },
};

/** The reports of time without amounts: while only admins see rates, a lower role may ask for them in no other way. */
const entryReports = {
    change: entries.change,
    wants: entries.wants,
    description: "Detailed, summary and weekly reports without amounts, and the time of a project and of a task, for each role while only admins see everybody's time.",
    async prepare(run) {
        const { make, quiet, name, users } = run, { project: projectOf, work } = kit(run);
        await emptyRange(quiet, "2016-06-20", 7, Object.values(users));
        const project = await projectOf("reports"), task = await make("task", "owner", "task", { name: name("task") }, { tail: "/projects/" + project.id + "/tasks" });
        for (const [index, role] of ALL_ROLES.entries()) await make("entry", role, "entry", work("2016-06-21T08:00:00Z", project, role, { ...span("2016-06-21T08:00:00Z", (index + 1) * HOURS), taskId: task.id }));
        return { project, task };
    },
    async cases(run, { project, task }) {
        const { call, users } = run, { report } = kit(run);
        for (const role of LOWER_FIRST) {
            const other = role === "member" ? "owner" : "member";
            for (const [label, filter] of Object.entries({ "no-filter": undefined, own: oneOf(users[role]), "of-other": oneOf(users[other]), "of-both": oneOf(users[role], users[other]) })) {
                for (const kind of ["detailed", "summary", "weekly"]) await report(role, label, kind, { ...reportOf("2016-06-20", 7, filter), amountShown: "HIDE_AMOUNT" });
            }
            await call(role, "report.summary.by-project", "POST", "/reports/summary", { body: { ...reportOf("2016-06-20", 7), amountShown: "HIDE_AMOUNT", summaryFilter: { groups: ["PROJECT"] } }, all: true });
            await call(role, "project", "GET", "/projects/" + project.id);
            await call(role, "task", "GET", "/projects/" + project.id + "/tasks/" + task.id);
        }
    },
};

const billable = {
    change: "only admins may change the billable status of an entry",
    wants: { onlyAdminsCanChangeBillableStatus: true },
    description: "The billable flag of time entries and expenses that each role makes and changes while only admins may change it.",
    async prepare(run) {
        const { make } = run, { category, project: projectOf, spent, work } = kit(run), day = "2017-03-07";
        const paid = await projectOf("paid"), free = await projectOf("free", { billable: false }), kinds = { project: paid, category: await category() }, records = {};
        for (const role of LOWER_FIRST) {
            const own = records[role] = {};
            for (const [label, project, flag] of [["paid", paid, true], ["paidToo", paid, true], ["free", free, false]]) own[label] = (await make("entry", role, "entry." + label, work(day + "T08:00:00Z", project, label + "-" + role, { billable: flag }))).id;
            own.spent = (await make("expense", role, "expense", spent(role, day, kinds, role))).id;
        }
        return { paid, free, kinds, records, day };
    },
    async cases(run, { paid, free, kinds, records, day }) {
        const { call } = run, { create, entriesOf, spent, work } = kit(run), start = day + "T10:00:00Z", flags = { true: true, false: false, absent: undefined };
        for (const role of LOWER_FIRST) {
            const own = records[role], at = entriesOf(role);
            for (const [name, project] of Object.entries({ paid, free })) for (const [label, flag] of Object.entries(flags)) await create("entry", role, "create." + name + "." + label, "/time-entries", work(start, project, "new-" + role, { billable: flag }));
            for (const [name, project, flag] of [["paid", paid, false], ["paid", paid, undefined], ["free", free, true]]) {
                await call(role, "update." + name + "." + (flag ?? "absent"), "PUT", "/time-entries/" + own[name], { body: work(start, project, "changed-" + role, { billable: flag }) });
                await call(role, "read." + name, "GET", "/time-entries/" + own[name]);
            }
            await call(role, "bulk-update.paid.false", "PUT", at, { body: [{ id: own.paidToo, ...work(start, paid, "bulk-" + role, { billable: false }) }] });
            await call(role, "read.after-bulk-update", "GET", "/time-entries/" + own.paidToo);
            await create("entry", role, "create-for.member.false", entriesOf("member"), work(start, paid, "for-member", { billable: false }));
            await create("expense", role, "expense.create.false", "/expenses", spent(role, day, kinds, "new-" + role, { billable: false }));
            await call(role, "expense.update.false", "PUT", "/expenses/" + own.spent, { body: { ...spent(role, day, kinds, role, { billable: false }), changeFields: "BILLABLE" } });
            await call(role, "expense.read", "GET", "/expenses/" + own.spent);
        }
    },
};

/** The reply to a member leaves the billable flag of an expense out while only admins may change it, so the owner reads what Clockify stored. */
const billableExpense = {
    change: billable.change,
    wants: billable.wants,
    description: "The billable flag that Clockify stores for the expenses of a member while only admins may change it: the replies to the owner and to the member.",
    async prepare(run) {
        const { quiet, users } = run, { category, project: projectOf } = kit(run), day = "2017-03-14";
        await emptyRange(quiet, day, 1, Object.values(users));
        return { paid: await projectOf("paid"), free: await projectOf("free", { billable: false }), category: await category(), day };
    },
    async cases(run, { paid, free, category, day }) {
        const { call, users } = run, { create, expenseReport, spent } = kit(run), ids = {}, stored = {};
        const body = (label, project, more) => spent("member", day, { project, category }, label, more), read = (label, id) => call("owner", label + ".read", "GET", "/expenses/" + id);
        for (const [label, project, flag] of [["paid.false", paid, false], ["paid.absent", paid, undefined], ["free.true", free, true], ["free.absent", free, undefined]]) {
            ids[label] = (await create("expense", "member", label, "/expenses", body(label, project, { billable: flag })))?.id;
            if (ids[label]) stored[label] = (await read(label, ids[label])).data?.billable;
        }
        for (const role of ["owner", "member"]) {
            await call(role, "list", "GET", "/expenses", { query: { ...PAGE, "user-id": users.member } });
            await expenseReport(role, "day", reportOf(day, 1, oneOf(users.member)));
        }
        // A change of the amount. Its body holds the opposite of the flag that Clockify stored.
        const id = ids["paid.false"];
        if (id) {
            await call("member", "paid.amount", "PUT", "/expenses/" + id, { body: { ...body("paid.false", paid, { amount: 20, billable: !stored["paid.false"] }), changeFields: "AMOUNT" } });
            await read("paid.amount", id);
        }
        // Which name has this setting in the copy of the workspace that an opened link holds?
        await openedLink(run, day, paid);
    },
};

/** An expense that is there already: the owner gives it another flag than its project has, and its member changes the amount or moves it to a project with the other flag. */
const billableChanges = {
    change: billable.change,
    wants: billable.wants,
    description: "The billable flag of a member's expense that is there already, while only admins may change it: after a change by the owner, after a new amount by the member, and in a project with the other flag. The owner reads each result.",
    async prepare(run) {
        const { quiet, users } = run, { category, project: projectOf } = kit(run), day = "2017-03-21";
        await emptyRange(quiet, day, 1, Object.values(users));
        return { paid: await projectOf("paid"), free: await projectOf("free", { billable: false }), category: await category(), day };
    },
    async cases(run, { paid, free, category, day }) {
        const { call } = run, { create, spent } = kit(run);
        for (const [name, project, other, flag] of [["paid", paid, free, true], ["free", free, paid, false]]) {
            const make = async (label) => (await create("expense", "member", label + ".create", "/expenses", spent("member", day, { project, category }, label, { billable: flag })))?.id;
            const change = async (role, label, id, at, more, changeFields) => {
                await call(role, label, "PUT", "/expenses/" + id, { body: { ...spent("member", day, { project: at, category }, label, more), changeFields } });
                await call("owner", label + ".read", "GET", "/expenses/" + id);
            };
            const [changed, moved, both] = [await make(name + ".changed"), await make(name + ".moved"), await make(name + ".changed-and-moved")];
            await change("owner", name + ".changed.owner-flag", changed, project, { billable: !flag }, "BILLABLE");
            await change("member", name + ".changed.member-amount", changed, project, { billable: flag, amount: 20 }, "AMOUNT");
            await change("member", name + ".moved.member-project", moved, other, { billable: flag }, "PROJECT");
            await change("owner", name + ".changed-and-moved.owner-flag", both, project, { billable: !flag }, "BILLABLE");
            await change("member", name + ".changed-and-moved.member-project", both, other, { billable: flag }, "PROJECT");
        }
    },
};

const costs = {
    change: "switch the cost rates off",
    wants: { isCostRateActive: false }, follows: ["schedulingSettings.canSeeBillableAndCostAmount"],
    description: "Cost rates of projects, their members and their tasks while cost rates are switched off.",
    async prepare(run) {
        const { call, make, quiet, name, users } = run, { project: projectOf, work } = kit(run);
        await emptyRange(quiet, "2017-04-03", 7, Object.values(users));
        const project = await projectOf("costs", { costRate: { amount: 2000, since: "2016-01-01T00:00:00Z" }, hourlyRate: { amount: 5000, since: "2016-01-01T00:00:00Z" } });
        const task = await make("task", "owner", "task", { name: name("task") }, { tail: "/projects/" + project.id + "/tasks" });
        await call("owner", "member", "POST", "/projects/" + project.id + "/memberships", { body: { userIds: [users.member], remove: false } });
        for (const role of ["member", "owner"]) await make("entry", role, "entry", work("2017-04-04T08:00:00Z", project, role));
        await call("owner", "project.before", "GET", "/projects/" + project.id, { query: { hydrated: "true" } });
        return { project, task };
    },
    async cases(run, { project, task }) {
        const { call, quiet, name, users } = run, { create, report } = kit(run), at = "/projects/" + project.id, { costRate: ofWorkspace } = (await quiet("owner", "GET", "")).data;
        const show = (role, label, id = project.id) => call(role, "project." + label, "GET", "/projects/" + id, { query: { hydrated: "true" } });
        for (const role of LOWER_FIRST) await show(role, "read");
        for (const role of ["admin", "owner"]) {
            for (const amount of [100, 0]) {
                const made = await create("project", role, "project.create.with-cost-" + amount, "/projects", { name: name("new-" + role + "-" + amount), isPublic: true, billable: true, costRate: { amount } });
                if (made) await show("owner", "after-create", made.id);
            }
            await call(role, "project.update.with-cost", "PUT", at, { body: { name: project.name, isPublic: true, billable: true, costRate: { amount: 300 } } });
            await show("owner", "after-update");
            await call(role, "member-cost.set", "PUT", at + "/users/" + users.member + "/cost-rate", { body: { amount: 400 } });
            await call(role, "member-hourly.set", "PUT", at + "/users/" + users.member + "/hourly-rate", { body: { amount: 4100 } });
            await call(role, "members.set", "PATCH", at + "/memberships", { body: { memberships: [{ userId: users.member, hourlyRate: { amount: 4200 }, costRate: { amount: 1500 } }] } });
            await call(role, "task-cost.set", "PUT", at + "/tasks/" + task.id + "/cost-rate", { body: { amount: 500 } });
            await show("owner", "after-rates");
            // An empty body changes nobody's rate. It shows whether the switch comes before the body.
            if (ofWorkspace?.amount === 0) await call(role, "workspace-cost.zero", "PUT", "/cost-rate", { body: { amount: 0 }, all: true, keep: ({ costRate }) => ({ costRate }) });
            for (const [label, tail] of Object.entries({ "person-cost": "/users/" + users[role] + "/cost-rate", "workspace-cost": "/cost-rate" })) await call(role, label + ".empty", "PUT", tail, { body: {} });
        }
        for (const role of LOWER_FIRST) {
            await peopleAndRates(run, role);
            for (const amountShown of ["EARNED", "COST", "PROFIT"]) for (const kind of ["detailed", "summary", "weekly"]) await report(role, amountShown, kind, { ...reportOf("2017-04-03", 7, oneOf(users.member, users.owner)), amountShown });
        }
    },
};

/**
 * Approval requests while the workspace approves by another period. One request for a week is still open when the setting
 * changes. The member is in UTC; in the owner's time zone summer time ends on 30 October 2016. Each person has an entry inside
 * each period and entries on both sides of its midnights, so that the list shows which ones a request covers.
 */
const approvalsBy = (period, words, { inside, next, others }) => ({
    change: "set the approval period to " + words,
    wants: { "approvalSettings.approvalPeriod": period }, follows: ["expenseApprovalSettings.approvalPeriod"],
    description: "Approval requests while the workspace approves by " + words + ": which days a request covers for two time zones, the other periods, a request for a week from before the change, and the list for each role. Each request was withdrawn.",
    async prepare(run) {
        const { make, quiet, users, roster } = run, { project: projectOf, work } = kit(run);
        noNotices(roster);
        await emptyRange(quiet, "2016-09-26", 70, Object.values(users));
        const project = await projectOf("period");
        for (const role of ["member", "owner"]) {
            for (const start of ["2016-09-28T08:00:00Z", "2016-10-04T08:00:00Z", "2016-10-19T08:00:00Z", "2016-11-03T08:00:00Z"]) await make("entry", role, "entry", work(start, project, start.slice(5, 10)));
            for (const start of ["2016-09-30T21:50:00Z", "2016-09-30T22:10:00Z", "2016-10-01T00:10:00Z", "2016-10-15T21:50:00Z", "2016-10-15T22:10:00Z", "2016-10-16T00:10:00Z", "2016-10-31T22:50:00Z", "2016-10-31T23:10:00Z", "2016-11-01T00:10:00Z"]) {
                await make("entry", role, "entry", work(start, project, "at-" + start.slice(5, 16).replace(":", "-"), span(start, 300)));
            }
        }
        return submissions(run).post("member", "before.week", "", { periodStart: "2016-10-17T00:00:00Z", period: "WEEKLY" });
    },
    async cases(run, week) {
        const { users } = run, { post, update, list } = submissions(run); // of this run object: it stops the requests at the limit
        const first = "2016-10-01T00:00:00Z", pending = { ...PAGE, status: "PENDING" }, body = (periodStart, more) => ({ periodStart, period, ...more });
        const withdraw = async (role, label, id) => { if (id) await update(role, "withdraw." + label, id, { state: "WITHDRAWN_SUBMISSION" }); };
        /** Submits, reads the list, and withdraws. */
        const once = async (role, label, tail, sent, of = role) => {
            const id = await post(role, "submit." + label, tail, sent, of);
            if (id) await list("owner", label, pending);
            await withdraw(of, label, id);
        };
        await list("owner", "with-the-week", pending);
        for (const other of others) await post("member", "submit." + other, "", { periodStart: "2016-10-03T00:00:00Z", period: other });
        await once("member", "over-the-week", "", body(first));
        await withdraw("member", "the-week", week);
        await once("member", "period-missing", "", { periodStart: first });
        // Without a type, a request also needs the expenses to be approved by the same period.
        for (const day of [inside, "2016-10-15", next, "2016-10-31"]) await once("member", "timesheet." + day.slice(5), "/TIMESHEET", body(day + "T00:00:00Z"));
        await once("member", "timesheet.period-missing", "/TIMESHEET", { periodStart: first });
        const id = await post("member", "submit", "", body(first));
        await post("member", "submit.again", "", body(first));
        for (const type of ["TIMESHEET", "EXPENSE"]) await post("member", "submit." + type, "/" + type, body(first));
        await post("member", "resubmit", "/resubmit-entries-for-approval", body(first, { type: "TIMESHEET" }));
        for (const role of LOWER_FIRST) await list(role, "pending", pending);
        await withdraw("member", "own", id);
        await once("admin", "for-the-member", "/users/" + users.member, body(first), "member");
        for (const start of [first, "2016-09-30T21:59:59Z", "2016-09-30T22:00:00Z", "2016-10-15T21:59:59Z", "2016-10-15T22:00:00Z", "2016-10-16T00:00:00Z", "2016-10-31T22:59:59Z", "2016-10-31T23:00:00Z"]) await once("owner", "owner-" + start.slice(5, 19).replaceAll(":", "-"), "/TIMESHEET", body(start));
        await once("admin", "for-the-owner", "/users/" + users.owner, body(first), "owner");
        await list("owner", "at-the-end", pending);
    },
});
const monthly = approvalsBy("MONTHLY", "the month", { inside: "2016-10-12", next: "2016-11-01", others: ["WEEKLY", "SEMI_MONTHLY"] });
const semiMonthly = approvalsBy("SEMI_MONTHLY", "half months", { inside: "2016-10-20", next: "2016-10-16", others: ["WEEKLY", "MONTHLY"] });

// Without `types` the list leaves out the requests for expenses.
const EVERY_PENDING = { ...PAGE, status: "PENDING", types: "TIMESHEET,EXPENSE,TIMESHEET_AND_EXPENSE" };
/**
 * More of the approval by the month, each state with other settings for the expenses. A change of a period withdraws the pending requests of everybody, so
 * a state stops while one waits. The entries and the expense are of the member: October 2016 has both, November an entry, and September nothing.
 */
const monthsWith = (settings, cases) => ({
    ...settings,
    async prepare(run) {
        const { make, quiet, users, roster } = run, { category, project: projectOf, spent, work } = kit(run);
        noNotices(roster);
        const { data: waiting } = await quiet("owner", "GET", "/approval-requests", { query: EVERY_PENDING });
        if (!Array.isArray(waiting) || waiting.length) throw new Error("an approval request is pending, and the change of the period would withdraw it");
        await emptyRange(quiet, "2016-09-01", 91, Object.values(users));
        const kinds = { project: await projectOf("month"), category: await category() };
        for (const start of ["2016-10-12T08:00:00Z", "2016-11-09T08:00:00Z"]) await make("entry", "member", "entry", work(start, kinds.project, start.slice(5, 10)));
        await make("expense", "member", "expense", spent("member", "2016-10-13", kinds, "in-october"));
        return kinds;
    },
    async cases(run, kinds) {
        const { post, update, list } = submissions(run), of = "/users/" + run.users.member; // of this run object: it stops the requests at the limit
        const withdraw = async (label, ...ids) => { for (const [index, id] of [...new Set(ids.filter(Boolean))].entries()) await update("member", "withdraw." + label + (index ? "." + (index + 1) : ""), id, { state: "WITHDRAWN_SUBMISSION" }); };
        const month = (start, more) => ({ periodStart: start + "T00:00:00Z", period: "MONTHLY", ...more });
        const send = (role, label, tail, body) => post(role, label, tail, body, "member"), pending = (label) => list("owner", label, EVERY_PENDING);
        /** Submits and withdraws. With `shown`, the owner lists the request between the two. */
        const once = async (role, label, tail, body, shown) => {
            const id = await send(role, "submit." + label, tail, body);
            if (id && shown) await pending(label);
            await withdraw(label, id);
        };
        await cases({ ...run, kinds, of, month, once, pending, send, withdraw, week: (start) => ({ periodStart: start + "T00:00:00Z", period: "WEEKLY" }) });
    },
});

const monthlyMore = monthsWith({
    change: "set the approval period of the time to the month, and leave the expenses at the week",
    wants: { "approvalSettings.approvalPeriod": "MONTHLY" },
    description: "Approval requests while the time is approved by the month and the expenses by the week: a request for the expenses of a week, an empty month, a second request for the time, and resubmissions. Each request was withdrawn.",
}, async ({ make, name, kinds, of, month, week, once, pending, send, withdraw }) => {
    await once("member", "expense.week", "/EXPENSE", week("2016-10-10"), true);
    await once("member", "expense.no-period", "/EXPENSE", { periodStart: "2016-10-10T00:00:00Z" });
    await once("member", "empty.timesheet", "/TIMESHEET", month("2016-09-01"));
    await once("member", "empty", "", month("2016-09-01"));
    // This request without a type passes the check of the period (live-approval-months.json row 93).
    await once("admin", "empty.for-the-member", of, month("2016-09-01"));
    const again = "/resubmit-entries-for-approval", first = await send("member", "submit", "/TIMESHEET", month("2016-10-01")), second = await send("member", "submit.again", "/TIMESHEET", month("2016-10-01"));
    await make("entry", "member", "entry.new", { ...span("2016-10-19T08:00:00Z", HOURS), projectId: kinds.project.id, description: name("new"), billable: true });
    const third = await send("member", "resubmit.new-entry", again, month("2016-10-01", { type: "TIMESHEET" }));
    const fourth = await send("member", "resubmit.expense", again, month("2016-10-01", { type: "EXPENSE" }));
    await pending("after-the-resubmission");
    await withdraw("own", first, second, third, fourth);
    await withdraw("resubmitted", await send("member", "resubmit.withdrawn", again, month("2016-10-01", { type: "TIMESHEET" })));
});

/** The requests of each form for a month, and with a week in place of the month. */
async function everyForm({ of, month, week, once, pending, send, withdraw }) {
    const both = of + "/TIMESHEET_AND_EXPENSE", october = month("2016-10-01");
    await once("member", "no-type", "", october, true);
    const time = await send("member", "submit.timesheet", "/TIMESHEET", october), expenses = await send("member", "submit.expense", "/EXPENSE", october);
    await pending("one-of-each");
    await withdraw("timesheet", time);
    await withdraw("expense", expenses);
    await once("admin", "both", both, october, true);
    await once("admin", "for-the-member", of, october);
    for (const [role, label, tail] of [["member", "no-type", ""], ["member", "timesheet", "/TIMESHEET"], ["member", "expense", "/EXPENSE"], ["admin", "both", both]]) await once(role, "week." + label, tail, week("2016-10-10"));
    await once("member", "empty", "", month("2016-09-01"));
}
const monthlyBoth = monthsWith({
    change: "set the approval period of the time and the one of the expenses to the month",
    wants: { "approvalSettings.approvalPeriod": "MONTHLY", "expenseApprovalSettings.approvalPeriod": "MONTHLY" },
    description: "Approval requests while the time and the expenses are both approved by the month: each form of a request, the same with a week, and an empty month. Each request was withdrawn.",
}, everyForm);
const monthlyNoExpenses = monthsWith({
    change: "set the approval period of the time to the month, and switch the approval of expenses off",
    wants: { "approvalSettings.approvalPeriod": "MONTHLY", "expenseApprovalSettings.approvalEnabled": false }, follows: ["expenseApprovalSettings.approvalPeriod", "expenseApprovalSettings.approvalRoles"],
    description: "Approval requests while the time is approved by the month and the expenses are not approved: each form of a request, the same with a week, and an empty month. Each request was withdrawn.",
}, everyForm);

const allAssignments = {
    change: "everyone may see all assignments in the schedule",
    wants: { "schedulingSettings.everyoneCanSeeAllAssignments": true },
    description: "Published and unpublished assignments of two people for each role while everyone sees all assignments.",
    async prepare(run) {
        const { call, make, quiet, users } = run, { project: projectOf } = kit(run), window = { start: "2098-06-01T00:00:00Z", end: "2098-06-30T23:59:59Z" };
        if ((await quiet("owner", "GET", "/scheduling/assignments/all", { query: window })).data.length) throw new Error("the period holds assignments already");
        const project = await projectOf("plan");
        const plan = (label, role, day) => make("assignment", "owner", "plan." + label, { userId: users[role], projectId: project.id, start: day + "T00:00:00Z", end: day + "T23:59:59Z", hoursPerDay: 4, includeNonWorkingDays: false, published: false });
        for (const role of ["member", "owner"]) await plan("published", role, "2098-06-03");
        await call("owner", "publish", "PUT", "/scheduling/assignments/publish", { body: { start: "2098-06-02T00:00:00Z", end: "2098-06-05T00:00:00Z", notifyUsers: false } });
        for (const role of ["member", "owner"]) await plan("unpublished", role, "2098-06-10");
        return { project, window };
    },
    async cases({ call, users }, { project, window }) {
        const base = "/scheduling/assignments";
        for (const role of LOWER_FIRST) {
            await call(role, "list", "GET", base + "/all", { query: { ...PAGE, ...window } });
            for (const who of ["member", "owner"]) await call(role, "person." + who, "GET", base + "/users/" + users[who] + "/totals", { query: window, all: true });
            await call(role, "people", "POST", base + "/user-filter/totals", { body: { ...window, userFilter: oneOf(users.member, users.owner) }, all: true });
            await call(role, "projects", "POST", base + "/projects/totals", { body: window });
            await call(role, "project", "GET", base + "/projects/totals/" + project.id, { query: window });
        }
    },
};

/** The IDs and names of the weeks in an attendance report. A person has a `userName` and holds the weeks, the days or nothing. A day has a `date`. */
export const weekNames = (report) => (report?.groupOne ?? []).flatMap((row) => row.userName ? row.children ?? [] : [row]).filter(({ date }) => !date).flatMap(({ _id, name }) => [_id, name]);

/** Nine hours of work of the member, so many days after Monday 1 May 2017. */
const workday = (run, project, days) => run.make("entry", "member", "entry", kit(run).work("2017-05-01", project, "day-" + days, span(dayAfter("2017-05-01", days) + "T08:00:00Z", 9 * HOURS)));

/** A report of attendance. The names of its weeks stay readable. */
async function attendanceReport({ call, readable }, role, label, range, filter) {
    const { data } = await call(role, "report.attendance." + label, "POST", "/reports/attendance", { body: { ...range, attendanceFilter: { page: 1, pageSize: 50, ...filter } }, all: true });
    readable(weekNames(data));
}

export const overtime = {
    change: "count overtime by the week",
    wants: { overtimeCalculationPeriod: "WEEKLY" },
    description: "The attendance report while overtime is counted by the week: a week with 45 hours, a part of it and two weeks, for one person, two people and everybody, in each grouping, and weeks with a day off, a holiday and a break. The link of a shared report holds a copy of the workspace: it is opened in the same state.",
    async prepare(run) {
        const { make, quiet, users, roster } = run, { project: projectOf, work } = kit(run);
        noNotices(roster);
        await emptyRange(quiet, "2017-05-01", 28, Object.values(users));
        const project = await projectOf("overtime");
        for (const days of [0, 1, 2, 3, 4]) await workday(run, project, days);
        await make("entry", "member", "entry", work("2017-05-08", project, "long-day", span("2017-05-08T08:00:00Z", 11 * HOURS)));
        return project;
    },
    async cases(run, project) {
        const { make, name, users } = run, member = oneOf(users.member), twoPeople = reportOf("2017-05-01", 14, oneOf(users.member, users.team_manager));
        const attendance = (...request) => attendanceReport(run, ...request);
        for (const role of ["owner", "member"]) for (const [label, start, days] of [["week", "2017-05-01", 7], ["two-weeks", "2017-05-01", 14], ["part-of-a-week", "2017-05-04", 3], ["next-week", "2017-05-08", 7]]) await attendance(role, label, reportOf(start, days, member));
        // Is there one row of a week for all people, or one for each?
        await attendance("owner", "two-people", twoPeople);
        await attendance("admin", "everybody", reportOf("2017-05-01", 14));
        await attendance("owner", "two-people-by-user", twoPeople, { groups: ["USER"] });
        await attendance("team_manager", "two-people", twoPeople);
        for (const groups of [["DATE"], ["USER", "DATE"], ["DATE", "USER"]]) await attendance("owner", "two-people-by-" + groups.join("-").toLowerCase(), twoPeople, { groups });
        await attendance("owner", "two-people-page-2-of-1", twoPeople, { page: 2, pageSize: 1 });
        await attendance("owner", "week-in-belgrade", { ...reportOf("2017-05-01", 7, member), timeZone: "Europe/Belgrade" });
        await attendance("owner", "seven-days-from-wednesday", reportOf("2017-05-03", 7, member));
        // A week with a day off, and one with a holiday and a break. They are made here, so that the rows above keep their numbers.
        for (const days of [14, 15, 16, 17, 21, 22, 23, 24]) await workday(run, project, days);
        await make("entry", "member", "entry.break", kit(run).work("2017-05-22T18:00:00Z", project, "break", { type: "BREAK", billable: false }));
        const policy = await policyMaker(run)("days", { approve: { requiresApproval: false, specificMembers: false, teamManagers: false, userIds: [] } });
        await asker(run)("member", "day-off", policy.id, daysFrom("2017-05-19"), true);
        await make("holiday", "owner", "holiday", { name: name("holiday"), datePeriod: { startDate: "2017-05-26", endDate: "2017-05-26" }, occursAnnually: false, ...scope(users.member) });
        for (const role of ["owner", "member"]) await attendance(role, "free-days", reportOf("2017-05-15", 14, member));
        // Does the copy of the workspace in an opened link follow the settings?
        await openedLink(run, "2017-05-01", project);
    },
};

/** The group WEEK of an attendance report in each place, for two people over three weeks, so that no count of people is a count of weeks. */
export async function weekGroups(run) {
    const { users } = run, range = reportOf("2017-05-01", 21, oneOf(users.member, users.team_manager));
    for (const groups of [["WEEK"], ["USER", "WEEK"], ["WEEK", "USER"], ["WEEK", "DATE"], ["DATE", "WEEK"], ["USER"]]) await attendanceReport(run, "owner", "three-weeks-by-" + groups.join("-").toLowerCase(), range, { groups });
}

/** The link of a shared report over two weeks holds a copy of the workspace. The workspace itself is read after it. */
async function openedLink(run, start, project) {
    const { call, name, users } = run, { create } = kit(run);
    const shared = await create("sharedReport", "owner", "shared.create", "/shared-reports", { name: name("shared"), type: "SUMMARY", isPublic: false, filter: { ...reportOf(start, 14), projects: oneOf(project.id), summaryFilter: { groups: ["PROJECT", "USER"] } } });
    if (shared) await call("owner", "shared.view", "GET", "/shared-reports/" + shared.id, { query: { exportType: "JSON" }, outside: true, all: true });
    await call("owner", "workspace", "GET", "", { all: true, keep: ({ memberships, ...rest }) => ({ ...rest, memberships: memberships.filter(({ userId }) => Object.values(users).includes(userId)) }) });
}

const overtimeGroups = {
    change: overtime.change,
    wants: overtime.wants,
    description: "The attendance report with the group WEEK, alone and with another group, while overtime is counted by the week.",
    prepare: overtime.prepare,
    cases: weekGroups,
};

/** The hours and days of work of people with own hours (member and owner) and without (admin and team manager), while the workspace has other ones. */
const hours = {
    change: "set the working days of the workspace to Monday to Thursday, and the hours of a working day to 6",
    wants: { workCapacity: "PT6H", workingDays: (days) => Array.isArray(days) && [...days].sort().join() === "MONDAY,THURSDAY,TUESDAY,WEDNESDAY" },
    description: "The hours and days of work of people with and without own ones in the schedule, in the report of attendance and in a request for time off, while the workspace works Monday to Thursday, 6 hours a day.",
    async prepare(run) {
        const { make, quiet, users } = run, { project: projectOf, work } = kit(run);
        noNotices(run.roster);
        await emptyRange(quiet, "2017-05-22", 14, Object.values(users));
        const project = await projectOf("hours"), policy = await policyMaker(run)("days", { allowHalfDay: true });
        for (const role of ALL_ROLES) await make("entry", role, "entry", work("2017-05-23T08:00:00Z", project, role, span("2017-05-23T08:00:00Z", 7 * HOURS)));
        for (const role of ALL_ROLES) await make("assignment", "owner", "plan." + role, { userId: users[role], projectId: project.id, start: "2099-08-03T00:00:00Z", end: "2099-08-07T23:59:59Z", hoursPerDay: 4, includeNonWorkingDays: false, published: false });
        return { project, policy };
    },
    async cases(run, { policy }) {
        const { call, users } = run, { report } = kit(run), window = { start: "2099-08-03T00:00:00Z", end: "2099-08-09T23:59:59Z" }, base = "/scheduling/assignments", ask = asker(run);
        for (const who of ALL_ROLES) {
            await call("owner", "profile.of-" + who, "GET", "/member-profile/" + users[who], { all: true });
            await call("owner", "person.of-" + who, "GET", base + "/users/" + users[who] + "/totals", { query: window, all: true });
            await call(who, "person.own", "GET", base + "/users/" + users[who] + "/totals", { query: window, all: true });
        }
        await call("owner", "people", "POST", base + "/user-filter/totals", { body: { ...window, userFilter: oneOf(...Object.values(users)) }, all: true });
        for (const who of ALL_ROLES) await report("owner", "of-" + who, "attendance", reportOf("2017-05-22", 7, oneOf(users[who])));
        for (const role of ["admin", "team_manager"]) await report(role, "own", "attendance", reportOf("2017-05-22", 7, oneOf(users[role])));
        // 14 September 2027 is a Tuesday, 17 September a Friday.
        for (const role of ALL_ROLES) {
            await ask(role, "tuesday", policy.id, daysFrom("2027-09-14"));
            await ask(role, "tuesday.first-half", policy.id, { ...daysFrom("2027-09-14"), isHalfDay: true, halfDayPeriod: "FIRST_HALF" });
            await ask(role, "friday", policy.id, daysFrom("2027-09-17"));
            await ask(role, "thursday-to-monday", policy.id, daysFrom("2027-09-16", 5));
        }
    },
};

/** The rights to plan and the time in a project, as the workspace has them at the moment. Each part of the file starts and ends with this row. */
const settingsNow = ({ call }, label) => call("owner", "settings." + label, "GET", "", { all: true, keep: ({ id, workspaceSettings: { canSeeTimeSheet, forceProjects, schedulingSettings } }) => ({ id, workspaceSettings: { canSeeTimeSheet, forceProjects, schedulingSettings } }) });

/**
 * Who may plan. The member and the team manager each have two weeks of 2033 with drafts for themselves and for the admin. Each creates, changes, repeats, copies
 * and deletes one of the own ones and one of the admin's, sends two wrong creates and one in a private project of other people, and publishes the two weeks. A refused request goes out once more as the owner:
 * only then does the refusal say something about the role. The publication never notifies anybody.
 */
const planningBy = (value, words) => ({
    change: "who can create and edit assignments: " + words, prefix: "zz-sdk-test-",
    wants: { "schedulingSettings.whoCanCreateAssignments": value },
    description: "Planned work of the member and of the team manager, for themselves and for another person, while " + words + " may plan: create, change, repeat, copy, delete and publish. Each refused request is sent again by the owner.",
    async prepare(run) {
        const { call, make, quiet, users, name, roster } = run, base = "/scheduling/assignments";
        noNotices(roster);
        const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true }), hidden = await make("project", "owner", "project.private", { name: name("private"), isPublic: false, billable: true });
        const weeks = { member: "2033-03-07", team_manager: "2033-04-04" }, drafts = {};
        for (const [role, monday] of Object.entries(weeks)) {
            const window = { start: monday + "T00:00:00Z", end: dayAfter(monday, 14) + "T00:00:00Z" };
            if ((await quiet("owner", "GET", base + "/all", { query: { ...PAGE, ...window } })).data.length) throw new Error("the period holds assignments already");
            const plan = (whose, use, days) => make("assignment", "owner", role + "." + whose + "." + use, { userId: users[whose === "own" ? role : "admin"], projectId: project.id, start: dayAfter(monday, days) + "T00:00:00Z", end: dayAfter(monday, days) + "T00:00:00Z", hoursPerDay: 2, note: name(whose + "-" + use), published: false });
            drafts[role] = { window, monday };
            for (const whose of ["own", "foreign"]) drafts[role][whose] = { change: await plan(whose, "to-change", 0), delete: await plan(whose, "to-delete", 1) };
            await call(role, role + ".list", "GET", base + "/all", { query: { ...PAGE, ...window } });
            await call(role, role + ".create.own", "POST", base + "/recurring", { body: { userId: users[role], projectId: project.id, start: dayAfter(monday, 2) + "T00:00:00Z", end: dayAfter(monday, 2) + "T00:00:00Z", hoursPerDay: 2, note: name("refused"), published: false } });
        }
        await settingsNow(run, "baseline");
        return { project, hidden, drafts };
    },
    async cases(run, { project, hidden, drafts }) {
        const { call, claim, users, name } = run, base = "/scheduling/assignments", known = new Set(Object.values(drafts).flatMap(({ own, foreign }) => [own, foreign].flatMap((one) => [one.change.id, one.delete.id])));
        const keep = (data) => { for (const item of [data ?? []].flat()) if (item?.id && !known.has(item.id)) { known.add(item.id); claim("assignment", item.id); } };
        /** As the role, and once more as the owner if Clockify refuses it. The result is true when the role itself could do it. */
        const attempt = async (role, label, method, tail, options) => {
            for (const [who, more] of [[role, ""], ["owner", ".as-owner"]]) {
                const { status, data } = await call(who, role + "." + label + more, method, base + tail, options);
                if (status >= 300) continue;
                if (method === "POST") keep(data);
                return who === role;
            }
        };
        await settingsNow(run, "during");
        for (const role of ["member", "team_manager"]) {
            const { window, monday, ...targets } = drafts[role], day = (days) => dayAfter(monday, days) + "T00:00:00Z", list = (who, label) => call(who, role + ".list." + label + (who === role ? "" : ".as-owner"), "GET", base + "/all", { query: { ...PAGE, ...window } });
            await list(role, "before");
            for (const [whose, person] of [["own", users[role]], ["foreign", users.admin]]) {
                const { change, delete: gone } = targets[whose], body = (label, more) => ({ userId: person, projectId: project.id, start: day(2), end: day(2), hoursPerDay: 2, note: name(label), published: false, ...more });
                await attempt(role, "create." + whose, "POST", "/recurring", { body: body("created") });
                await attempt(role, "create." + whose + ".without-project", "POST", "/recurring", { body: body("wrong", { projectId: undefined }) });
                await attempt(role, "create." + whose + ".never-project", "POST", "/recurring", { body: body("wrong", { projectId: UNKNOWN }) });
                await attempt(role, "create." + whose + ".private-project", "POST", "/recurring", { body: body("private", { projectId: hidden.id }) });
                await attempt(role, "change." + whose, "PATCH", "/recurring/" + change.id, { body: { start: day(0), end: day(0), hoursPerDay: 3, note: name("changed"), seriesUpdateOption: "THIS_ONE" } });
                await attempt(role, "repeat." + whose, "PUT", "/series/" + change.id, { body: { repeat: true, weeks: 2 } });
                await attempt(role, "copy." + whose, "POST", "/" + change.id + "/copy", { body: { userId: person === users.admin ? users[role] : users.admin, seriesUpdateOption: "THIS_ONE" } });
                if (whose === "own") await attempt(role, "copy.own.to-oneself", "POST", "/" + change.id + "/copy", { body: { userId: person, seriesUpdateOption: "THIS_ONE" } });
                await attempt(role, "delete." + whose, "DELETE", "/recurring/" + gone.id, { query: { seriesUpdateOption: "THIS_ONE" } });
            }
            // The two weeks hold nothing but assignments of this run: prepare() has read the period before it made the first one.
            // Only a published assignment is in the person's own list, so that list shows what a publication did. If the role may publish, the owner does it once more.
            for (const [label, body] of [["publish.own", { ...window, notifyUsers: false, userFilter: oneOf(users[role]) }], ["publish", { ...window, notifyUsers: false }]]) {
                const accepted = await attempt(role, label, "PUT", "/publish", { body });
                await list(role, "after-" + label);
                if (accepted && label === "publish") await call("owner", role + ".publish.owner-too", "PUT", base + "/publish", { body });
            }
            await list(role, "after");
            keep((await list("owner", "after")).data);
        }
        await settingsNow(run, "during.end");
    },
});
// Clockify calls "everyone" ANYONE. The name of the third value was not known before the first run, so its state takes each value but these two.
const whoPlans = planningBy((value) => !["ADMINS", "ANYONE"].includes(value), "admins and project managers"), everyonePlans = planningBy("ANYONE", "everyone");

/** Time without a project: a submitted week with one entry that has a project and one that has none, and the same two entries in the lists and reports. */
const noProject = {
    // The page offers the second switch only while the first one is off: a timesheet needs a project for each entry.
    change: "timesheet view off, then a time entry may be saved without a project (required fields: project off)", prefix: "zz-sdk-test-",
    wants: { canSeeTimeSheet: false, forceProjects: false },
    description: "A week of the member in 2033 with one finished entry in a project and one without, submitted for approval: the list of requests by type, the entries by ID and in the lists, and the reports. Then other forms of an entry without a project. No request is approved.",
    async prepare(run) {
        const { make, quiet, users, roster } = run, { project: projectOf } = kit(run);
        noNotices(roster);
        await noTimers(quiet, users);
        await emptyRange(quiet, "2033-05-02", 14, [users.member, users.owner]);
        const project = await projectOf("project"), task = await make("task", "owner", "task", { name: run.name("task") }, { tail: "/projects/" + project.id + "/tasks" });
        await settingsNow(run, "baseline");
        return { project, task };
    },
    async cases(run, { project, task }) {
        const { call, claim, users, name } = run, { entriesOf, work, create, report } = kit(run), { post, update, list } = submissions(run), monday = "2033-05-02", ALL_TYPES = "TIMESHEET,EXPENSE,TIMESHEET_AND_EXPENSE";
        const at = (days, hour) => dayAfter(monday, days) + "T" + String(hour).padStart(2, "0") + ":00:00Z", none = (start, label, more) => ({ ...work(start, project, label), projectId: undefined, ...more });
        await settingsNow(run, "during");
        const first = await create("entry", "member", "with-project", "/time-entries", { ...work(at(0, 8), project, "with-project"), taskId: task.id }), second = await create("entry", "member", "without-project", "/time-entries", none(at(1, 8), "without-project"));
        const shown = async (label) => {
            for (const [text, types] of [["no-types", undefined], ["TIMESHEET", "TIMESHEET"], ["EXPENSE", "EXPENSE"], ["TIMESHEET_AND_EXPENSE", "TIMESHEET_AND_EXPENSE"], ["all-types", ALL_TYPES]]) await list("owner", label + "." + text, { ...PAGE, status: "PENDING", ...(types && { types }) });
        };
        const id = await post("member", "submit", "", { periodStart: monday + "T00:00:00Z", period: "WEEKLY" });
        await shown("submitted");
        for (const role of ["admin", "member"]) await list(role, "submitted." + role, { ...PAGE, status: "PENDING", types: ALL_TYPES });
        const reads = async (label, role = "owner") => {
            for (const [text, entry] of [["with-project", first], ["without-project", second]]) if (entry) for (const hydrated of ["false", "true"]) await call(role, label + "." + text + (hydrated === "true" ? ".hydrated" : ""), "GET", "/time-entries/" + entry.id, { query: { hydrated } });
            await call(role, label + ".list", "GET", entriesOf("member"), { query: { ...PAGE, start: at(0, 0), end: at(7, 0) } });
            await call(role, label + ".list.hydrated", "GET", entriesOf("member"), { query: { ...PAGE, start: at(0, 0), end: at(7, 0), hydrated: "true" } });
        };
        await reads("submitted");
        await reads("submitted.member", "member");
        const range = reportOf(monday, 7, oneOf(users.member));
        for (const kind of ["detailed", "summary", "weekly", "attendance"]) await report("owner", "submitted", kind, range);
        for (const groups of [["PROJECT"], ["CLIENT", "PROJECT"], ["PROJECT", "TASK"], ["TASK"]]) await call("owner", "report.summary.by-" + groups.join("-"), "POST", "/reports/summary", { body: { ...range, summaryFilter: { groups } }, all: true });
        for (const [label, contains, ids] of [["only", "CONTAINS", [project.id]], ["all-but", "DOES_NOT_CONTAIN", [project.id]]]) await call("owner", "report.detailed.project-" + label, "POST", "/reports/detailed", { body: { ...range, projects: { contains, ids, status: "ALL" }, detailedFilter: { page: 1, pageSize: 50 } }, all: true });
        if (id) await update("member", "withdraw", id, { state: "WITHDRAWN_SUBMISSION" });
        await shown("withdrawn");

        // Other forms of an entry without a project, a week later, so that the submitted week holds two entries.
        for (const [label, more] of [["null", { projectId: null }], ["empty", { projectId: "" }], ["task-only", { taskId: task.id }], ["not-billable", { billable: false }]]) await create("entry", "member", "create." + label, "/time-entries", none(at(8, 8), label, more));
        await create("entry", "owner", "create.owner", "/time-entries", none(at(8, 8), "owner"));
        await create("entry", "owner", "create.for-the-member", entriesOf("member"), none(at(8, 9), "for-the-member"));
        const filled = await create("entry", "member", "filled", "/time-entries", { ...work(at(9, 8), project, "filled"), taskId: task.id });
        if (filled) for (const [label, body] of [["left-out", none(at(9, 8), "filled")], ["back", work(at(9, 8), project, "filled")], ["null", none(at(9, 8), "filled", { projectId: null })], ["back-again", work(at(9, 8), project, "filled")], ["empty", none(at(9, 8), "filled", { projectId: "" })], ["task-only", none(at(9, 8), "filled", { taskId: task.id })]]) {
            await call("member", "update." + label, "PUT", "/time-entries/" + filled.id, { body });
        }
        if (second) {
            await call("member", "bulk-update", "PUT", entriesOf("member"), { body: [{ ...none(at(1, 8), "without-project"), id: second.id }] });
            const { status, data } = await call("member", "duplicate", "POST", entriesOf("member") + "/" + second.id + "/duplicate");
            if (status < 300 && data?.id) claim("entry", data.id, data.description);
        }
        const timer = await create("entry", "member", "timer.start", "/time-entries", { start: at(10, 8), description: name("timer") });
        if (timer) {
            await call("member", "timer.running", "GET", RUNNING);
            await call("member", "timer.stop", "PATCH", entriesOf("member"), { body: { end: at(10, 9) } });
        }
        await call("owner", "second-week.list", "GET", entriesOf("member"), { query: { ...PAGE, start: at(7, 0), end: at(14, 0), hydrated: "true" } });
        await settingsNow(run, "during.end");
    },
};

/** In the order of their value for the open questions. */
const NOT_IN_MANAGER_EXPENSES = "The team manager manages two people of this workspace. Neither is a test account, so no request is about an expense of a person whom it manages. " +
    "Nothing is recorded with expensesEnabled false either: nobody knows what the web app does with the expenses that people have there while expenses are off.";
/**
 * What a team manager may do with expenses: with its own ones, and with those of the test member, whom it does not manage. After a refusal
 * the owner sends the same request, which shows that the expense exists. The topic manager-expenses sends the same while the setting is off.
 */
export const managerExpenses = {
    change: "Team managers may edit the time of their team: on.",
    wants: { canManagerEditUsersTime: true },
    description: "What a team manager may do with its own expenses and with those of the test member, whom it does not manage: create, read, list, change the notes and the amount, " +
        "move to the other person, and delete. After a refusal the owner sends the same request. " + NOT_IN_MANAGER_EXPENSES,
    async prepare(run) {
        const { quiet, users } = run, { category, create, project: projectOf, spent } = kit(run), day = "2017-03-28", made = {};
        await emptyRange(quiet, day, 1, Object.values(users));
        const at = { project: await projectOf("manager"), category: await category() };
        for (const holder of ["team_manager", "member"]) for (const use of ["changed", "moved", "deleted"])
            made[holder + "." + use] = (await create("expense", "owner", "made-by-owner." + holder + "." + use, "/expenses", spent(holder, day, at, holder + "-" + use))).id;
        return { at, day, made };
    },
    async cases(run, { at, day, made }) {
        const { call, users } = run, { create, spent } = kit(run), caller = "team_manager";
        const ask = async (label, method, tail, options, shows = () => true) => {
            const { status, data } = await call(caller, label, method, tail, options);
            if (status > 299 || !shows(JSON.stringify(data ?? null))) await call("owner", label + ".by-owner", method, tail, options);
        };
        for (const [who, holder, next] of [["own", caller, "member"], ["other", "member", caller]]) {
            const id = (use) => made[holder + "." + use], one = (use) => "/expenses/" + id(use);
            const change = (changeFields, person, label, more) => ({ body: { ...spent(person, day, at, label, more), changeFields } });
            await create("expense", caller, who + ".create", "/expenses", spent(holder, day, at, holder + "-new"));
            await ask(who + ".get", "GET", one("changed"));
            await ask(who + ".list", "GET", "/expenses", { query: { ...PAGE, "user-id": users[holder] } }, (text) => text.includes(id("changed")));
            await ask(who + ".notes", "PUT", one("changed"), change("NOTES", holder, holder + "-other-notes"));
            await ask(who + ".amount", "PUT", one("changed"), change("AMOUNT", holder, holder + "-other-notes", { amount: 20 }));
            await ask(who + ".move", "PUT", one("moved"), change("USER", next, holder + "-moved"));
            await call("owner", who + ".move.read", "GET", one("moved"));
            await ask(who + ".delete", "DELETE", one("deleted"));
        }
        await call(caller, "list.of-everybody", "GET", "/expenses", { query: PAGE });
    },
};

export const states = { "manager-expenses": managerExpenses, "who-plans": whoPlans, "everyone-plans": everyonePlans, "no-project": noProject, rates, lock, "time-off": timeOff, entries, monthly, billable, "billable-expense": billableExpense, "billable-changes": billableChanges, costs, "semi-monthly": semiMonthly, "monthly-more": monthlyMore, "monthly-both": monthlyBoth, "monthly-no-expenses": monthlyNoExpenses, "all-assignments": allAssignments, overtime, "overtime-groups": overtimeGroups, "task-rates": taskRates, hours, "entry-reports": entryReports };
