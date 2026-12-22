// Topics of whole-reply-probe.mjs about time off, balances, holidays and approval requests: each operation as every role,
// its refusals, and the read that shows a change. Nobody has notices on (noNotices), so no request sends an email.
import { ALL_ROLES, HOURS, PAGE, UNKNOWN, emptyRange, iso, noNotices, noTimers, nowPlus, oneOf, pause, reportOf, span } from "./whole-reply-helpers.mjs";

const DAY = 24 * HOURS;
const LOWER_ROLES = ["team_manager", "member"];
export const scope = (...ids) => ({ everyoneIncludingNew: false, users: oneOf(...ids) });
const later = (day, days) => iso(Date.parse(day) + days * DAY * 1000).slice(0, 10);
/** The period of a request in whole days. */
export const daysFrom = (start, days = 1) => ({ period: { start, end: later(start, days - 1), days } });

/** Makes time-off policies for the four people. */
export const policyBody = ({ name, users }, label, more) => ({ name: name(label), timeUnit: "DAYS", allowHalfDay: false, allowNegativeBalance: true,
    approve: { requiresApproval: true, specificMembers: false, teamManagers: false, userIds: [] }, ...scope(...ALL_ROLES.map((role) => users[role])), ...more });
export const policyMaker = (run) => (label, more) => run.make("policy", "owner", "policy." + label, policyBody(run, label, more));

/** Time-off requests in June and July 2027: a submission by and for each role, decisions, withdrawals, and the list. */
async function timeOffRequests(run) {
    const { call, quiet, undo, name, users, roster } = run, policy = policyMaker(run);
    noNotices(roster);
    const days = await policy("days", { allowHalfDay: true }), hours = await policy("hours", { timeUnit: "HOURS" });
    const strict = await policy("no-negative-balance", { allowNegativeBalance: false }), owners = await policy("owner-only", scope(users.owner));
    const limited = await policy("limited", { negativeBalance: { amount: 2, period: "YEAR", shouldReset: false, timeUnit: "DAYS" } }), archived = await policy("archived");
    await call("owner", "policy.archive", "PATCH", "/time-off/policies/" + archived.id, { body: { status: "ARCHIVED" } });
    const pathOf = (policyId, id) => "/time-off/policies/" + policyId + "/requests/" + id, open = new Map();
    undo.push(async () => { for (const [id, policyId] of open) await quiet("owner", "DELETE", pathOf(policyId, id)); });
    const send = async (role, label, policyId, user, body) => {
        const { data } = await call(role, (user ? "submit-for-user." : "submit.") + label, "POST", "/time-off/policies/" + policyId + (user ? "/users/" + user : "") + "/requests", { body });
        if (data?.id) open.set(data.id, policyId);
        return data?.id;
    };
    const submit = (role, label, { id }, timeOffPeriod, user) => send(role, label, id, user, { note: name(label), timeOffPeriod });

    const own = {};
    for (const [index, role] of ALL_ROLES.entries()) own[role] = await submit(role, "one-day", days, daysFrom("2027-06-0" + (1 + index)));
    await send("member", "without-note", days.id, undefined, { timeOffPeriod: daysFrom("2027-06-07") });
    const longer = await submit("member", "three-days", days, daysFrom("2027-06-14", 3));
    await submit("member", "over-a-weekend", days, daysFrom("2027-06-18", 4));
    const half = await submit("member", "half-day", days, { ...daysFrom("2027-06-09"), isHalfDay: true, halfDayPeriod: "FIRST_HALF" });
    const someHours = await submit("member", "hours", hours, { period: { start: "2027-06-10T08:00:00Z", end: "2027-06-10T10:30:00Z" } });
    await submit("member", "two-days-in-hours", hours, { period: { start: "2027-06-24T08:00:00Z", end: "2027-06-25T10:00:00Z" } });
    for (const [label, period] of Object.entries({
        "days-missing": { start: "2027-06-22", end: "2027-06-22" }, "days-zero": { start: "2027-06-22", end: "2027-06-22", days: 0 }, "days-wrong": { start: "2027-06-22", end: "2027-06-22", days: 2 },
        "end-missing": { start: "2027-06-23", days: 1 }, "end-before-start": { start: "2027-06-24", end: "2027-06-23", days: 1 }, "start-missing": { end: "2027-06-23", days: 1 },
        "no-date": { start: "zz", end: "zz", days: 1 }, "no-calendar-day": { start: "2027-06-31", end: "2027-06-31", days: 1 }, "saturday": { start: "2027-06-26", end: "2027-06-26", days: 1 },
        "same-day-again": { start: "2027-06-04", end: "2027-06-04", days: 1 }, "long-ago": { start: "2016-06-01", end: "2016-06-01", days: 1 },
    })) await submit("member", label, days, { period });
    await submit("member", "period-missing", days, {});
    await submit("member", "half-day-not-allowed", limited, { ...daysFrom("2027-06-28"), isHalfDay: true, halfDayPeriod: "FIRST_HALF" });
    await submit("member", "hours-in-days", days, { period: { start: "2027-06-28T08:00:00Z", end: "2027-06-28T10:00:00Z" } });
    await submit("member", "days-in-hours", hours, daysFrom("2027-06-28"));
    await submit("member", "no-balance", strict, daysFrom("2027-06-29"));
    await submit("member", "beyond-the-limit", limited, daysFrom("2027-06-29", 3));
    await submit("member", "within-the-limit", limited, daysFrom("2027-06-29", 2));
    await submit("member", "not-in-the-policy", owners, daysFrom("2027-06-30"));
    await submit("member", "archived-policy", archived, daysFrom("2027-06-30"));
    for (const role of ALL_ROLES) {
        await send(role, "empty", days.id, undefined, {});
        await submit(role, "never-policy", { id: UNKNOWN }, daysFrom("2027-06-30"));
    }

    const forMember = {};
    for (const [index, role] of ALL_ROLES.entries()) forMember[role] = await submit(role, "one-day", days, daysFrom("2027-07-0" + [1, 2, 5, 6][index]), users.member);
    await submit("owner", "itself", days, daysFrom("2027-07-07"), users.owner);
    await submit("admin", "of-team-manager", days, daysFrom("2027-07-08"), users.team_manager);
    await submit("owner", "not-in-the-policy", owners, daysFrom("2027-07-09"), users.member);
    await submit("owner", "archived-policy", archived, daysFrom("2027-07-09"), users.member);
    await submit("owner", "saturday", days, daysFrom("2027-07-10"), users.member);
    await submit("owner", "days-missing", days, { period: { start: "2027-07-12", end: "2027-07-12" } }, users.member);
    await submit("owner", "hours", hours, { period: { start: "2027-07-13T08:00:00Z", end: "2027-07-13T10:30:00Z" } }, users.member);
    await submit("owner", "no-balance", strict, daysFrom("2027-07-14"), users.member);
    for (const role of ALL_ROLES) {
        await send(role, "empty", days.id, users.member, {});
        await submit(role, "never-policy", { id: UNKNOWN }, daysFrom("2027-07-09"), users.member);
        await submit(role, "never-user", days, daysFrom("2027-07-09"), UNKNOWN);
    }

    const window = { start: "2027-06-01T00:00:00Z", end: "2027-07-31T23:59:59Z", page: 1, pageSize: 50 };
    const list = (role, label, body) => call(role, "list." + label, "POST", "/time-off/requests", { body });
    for (const role of ALL_ROLES) {
        await list(role, "all", { ...window, statuses: ["ALL"] });
        await list(role, "of-member", { ...window, statuses: ["PENDING"], users: [users.member] });
    }
    for (const [label, body] of Object.entries({
        "no-status": window, "two-statuses": { ...window, statuses: ["PENDING", "APPROVED"] }, "status-unknown": { ...window, statuses: ["ZZ"] }, "statuses-empty": { ...window, statuses: [] },
        "page-1-of-2": { ...window, pageSize: 2 }, "page-2-of-2": { ...window, page: 2, pageSize: 2 }, "page-99": { ...window, page: 99 }, "page-zero": { ...window, page: 0 },
        "page-size-zero": { ...window, pageSize: 0 }, "page-size-201": { ...window, pageSize: 201 }, "no-page": { start: window.start, end: window.end }, "users-empty": { ...window, users: [] },
        "users-never": { ...window, users: [UNKNOWN] }, "start-only": { ...window, end: undefined }, "end-only": { ...window, start: undefined }, "end-before-start": { ...window, start: window.end, end: window.start },
        "bounds-as-days": { ...window, start: "2027-06-01", end: "2027-07-31" }, "part-of-a-request": { ...window, start: "2027-06-15T00:00:00Z", end: "2027-06-15T23:59:59Z" },
    })) await list("owner", label, body);

    const decide = (role, label, id, body, policyId = days.id) => call(role, "decide." + label, "PATCH", pathOf(policyId, id), { body });
    const all = (label) => list("owner", label, { ...window, statuses: ["ALL"] });
    for (const role of LOWER_ROLES) await decide(role, "approve-of-member", own.member, { status: "APPROVED" });
    await decide("admin", "approve", own.member, { status: "APPROVED", note: name("yes") });
    await decide("owner", "reject", own.team_manager, { status: "REJECTED", note: name("no") });
    await decide("owner", "approve-own", own.owner, { status: "APPROVED" });
    await all("after-decisions");
    for (const statuses of [["APPROVED"], ["REJECTED"]]) await list("owner", statuses[0].toLowerCase(), { ...window, statuses });
    await decide("owner", "approve-again", own.member, { status: "APPROVED" });
    await decide("owner", "reject-approved", own.member, { status: "REJECTED", note: name("changed") });
    await decide("owner", "approve-rejected", own.team_manager, { status: "APPROVED" });
    await decide("owner", "to-pending", own.admin, { status: "PENDING" });
    await decide("owner", "status-unknown", own.admin, { status: "ZZ" });
    await decide("owner", "empty", own.admin, {});
    await decide("owner", "other-policy", own.admin, { status: "APPROVED" }, hours.id);
    for (const role of ALL_ROLES) await decide(role, "never", UNKNOWN, { status: "APPROVED" });
    await decide("owner", "no-id", "zz", { status: "APPROVED" });
    await all("after-more-decisions");

    const withdraw = (role, label, id, policyId = days.id) => call(role, "withdraw." + label, "DELETE", pathOf(policyId, id));
    await withdraw("member", "of-admin", own.admin);
    await withdraw("team_manager", "of-member", longer);
    for (const [role, label, id, policyId] of [["member", "own", longer], ["admin", "of-member", someHours, hours.id], ["owner", "of-member", half], ["admin", "own", own.admin]]) {
        await withdraw(role, label, id, policyId);
        await withdraw(role, label + ".again", id, policyId);
    }
    await withdraw("team_manager", "own", await submit("team_manager", "to-withdraw", days, daysFrom("2027-07-19")));
    const states = [["approved", "APPROVED"], ["rejected", "REJECTED"]];
    for (const [index, [label, status]] of states.entries()) {
        const id = await submit("member", "to-be-" + label, days, daysFrom("2027-07-2" + (1 + index)));
        await decide("owner", label, id, { status });
        for (const role of ["member", "owner"]) await withdraw(role, label, id);
    }
    await withdraw("owner", "other-policy", forMember.owner, hours.id);
    for (const role of ALL_ROLES) await withdraw(role, "never", UNKNOWN);
    await withdraw("owner", "no-id", "zz");
    await all("after-withdrawals");
}

/** Smaller questions about time off. Each record can be deleted, and the owner removes each request at once. */
async function timeOffCases(run) {
    const { call, claim, name, users, roster } = run, policy = policyMaker(run), ask = asker(run), policies = "/time-off/policies", grants = "/time-off/balance/assignment";
    noNotices(roster);
    /** A create that Clockify may refuse. */
    const create = async (kind, label, tail, body) => {
        const { data } = await call("owner", label, "POST", tail, { body });
        if (data?.id) claim(kind, data.id, body.name);
        return data;
    };
    const balancesOf = async (label, { id }) => {
        await call("owner", label + ".of-policy", "GET", "/time-off/balance/policy/" + id, { query: PAGE });
        for (const role of ["owner", "member"]) await call(role, label + ".of-member", "GET", "/time-off/balance/user/" + users.member, { query: PAGE });
        await call("owner", label + ".grants", "GET", grants + "/user/" + users.member + "/policy/" + id);
    };
    const set = (label, { id }, value) => call("owner", label, "PATCH", "/time-off/balance/policy/" + id, { body: { note: name("set"), userIds: [users.member], value } });
    const grant = (label, { id }, balance, more) => call("owner", label, "POST", grants, { body: { note: name(label), userIds: [users.member], policyId: id, balance, ...more } });

    // Names that differ only by capital letters. No sort has the order in which they are made. Equal names stand in the order of their IDs, and an ID is
    // larger than one from an earlier second only. So each record gets a second of its own.
    const words = ["beta", "alpha", "Beta", "ALPHA", "Alpha", "ALPHb"], day = { startDate: "2018-08-17", endDate: "2018-08-17" };
    for (const word of words) await pause(1_000).then(() => create("policy", "names.policy." + word, policies, policyBody(run, word)));
    for (const word of words) await pause(1_000).then(() => create("holiday", "names.holiday." + word, "/holidays", { name: name(word), datePeriod: day, occursAnnually: false, ...scope(users.member) }));
    await call("owner", "names.policies", "GET", policies, { query: PAGE });
    await call("owner", "names.holidays", "GET", "/holidays");
    await call("owner", "names.holidays-in-period", "GET", "/holidays/in-period", { query: { "assigned-to": users.member, start: "2018-08-01T00:00:00Z", end: "2018-08-31T23:59:59Z" } });

    // The balances of a policy before and after it is archived, beside an active one.
    const kept = await policy("active"), old = await policy("archived");
    for (const one of [kept, old]) await set("archived.set", one, 3);
    await balancesOf("archived.before", old);
    await call("owner", "archived.archive", "PATCH", policies + "/" + old.id, { body: { status: "ARCHIVED" } });
    await balancesOf("archived.after", old);
    await set("archived.set-after", old, 2);
    await grant("archived.grant-after", old, 2);
    await balancesOf("archived.after-changes", old);

    // More than one balance that expires.
    const expiring = await policy("expiring", { hasExpiration: true }), year = { dateRange: { start: "2027-01-01", end: "2027-12-31" } };
    await grant("expiring.first", expiring, 2, year);
    for (const [label, balance, dateRange] of [["same-dates", 1.5, year.dateRange], ["other-dates", 4, { start: "2028-01-01", end: "2028-06-30" }], ["one-day", 1, { start: "2027-03-01", end: "2027-03-01" }]]) {
        await grant("expiring." + label, expiring, balance, { dateRange });
        await call("owner", "expiring." + label + ".grants", "GET", grants + "/user/" + users.member + "/policy/" + expiring.id);
    }
    await balancesOf("expiring", expiring);
    await set("expiring.set", expiring, 1);
    await balancesOf("expiring.after-set", expiring);

    // Hours off that do not start at a whole minute.
    const hours = await policy("hours", { timeUnit: "HOURS" }), wednesday = "2027-06-09T";
    for (const [label, tail] of [["seconds", ":30Z"], ["milliseconds", ":00.500Z"]]) await ask("member", "hours." + label, hours.id, { period: { start: wednesday + "09:00" + tail, end: wednesday + "11:00" + tail } });

    // A policy for a user who does not exist, alone and beside a member.
    for (const [label, ids] of [["unknown-user", [UNKNOWN]], ["unknown-user-and-member", [users.member, UNKNOWN]]]) {
        const made = await create("policy", label, policies, policyBody(run, label, scope(...ids)));
        if (made?.id) await call("owner", label + ".read", "GET", policies + "/" + made.id);
    }
}

/** The balances of time-off policies: reads by policy and by person, a new value, and assignments of a balance. */
async function balances(run) {
    const { call, quiet, undo, name, users, roster } = run, policy = policyMaker(run);
    noNotices(roster);
    const yearly = await policy("yearly", { automaticAccrual: { amount: 12, period: "YEAR", timeUnit: "DAYS" } }), hourly = await policy("hourly", { timeUnit: "HOURS", allowNegativeBalance: false });
    const limited = await policy("limited", { negativeBalance: { amount: 5, period: "YEAR", shouldReset: false, timeUnit: "DAYS" } }), expiring = await policy("expiring", { hasExpiration: true });
    const ofPolicy = (role, label, id, query = PAGE) => call(role, "policy." + label, "GET", "/time-off/balance/policy/" + id, { query });
    const ofUser = (role, label, id, query = PAGE) => call(role, "user." + label, "GET", "/time-off/balance/user/" + id, { query });
    for (const [label, { id }] of Object.entries({ yearly, hourly, limited, expiring })) await ofPolicy("owner", "new." + label, id);

    const set = (role, label, { id }, body) => call(role, "set." + label, "PATCH", "/time-off/balance/policy/" + id, { body });
    for (const [index, role] of ALL_ROLES.entries()) await set("owner", "one-person", yearly, { note: name("set"), userIds: [users[role]], value: [3, 1, 4, 2][index] });
    await ofPolicy("owner", "after-set", yearly.id);
    await set("admin", "two-people", hourly, { note: name("set"), userIds: [users.owner, users.member], value: 7.5 });
    await ofPolicy("owner", "after-set.hourly", hourly.id);
    for (const [label, body] of Object.entries({ negative: { value: -2 }, zero: { value: 0 }, "too-much": { value: 10001 }, "value-missing": { value: undefined }, "note-missing": { note: undefined },
        "nobody": { userIds: [] }, "users-missing": { userIds: undefined }, "never-user": { userIds: [UNKNOWN] } })) await set("owner", label, limited, { note: name("set"), userIds: [users.member], value: 1, ...body });
    await set("owner", "empty", limited, {});
    for (const role of ALL_ROLES) await set(role, "never-policy", { id: UNKNOWN }, { note: name("set"), userIds: [users.member], value: 1 });
    for (const role of LOWER_ROLES) await set(role, "own", yearly, { note: name("set"), userIds: [users[role]], value: 1 });
    await ofPolicy("owner", "after-refusals", limited.id);

    for (const role of ALL_ROLES) {
        await ofPolicy(role, "read", yearly.id);
        await ofPolicy(role, "never", UNKNOWN);
        await ofUser(role, "own", users[role]);
        await ofUser(role, "of-member", users.member);
        await ofUser(role, "never", UNKNOWN);
    }
    const queries = { "no-query": undefined, "page-1-of-2": { page: 1, "page-size": 2 }, "page-2-of-2": { page: 2, "page-size": 2 }, "page-99": { page: 99 }, "page-zero": { page: 0 }, "page-text": { page: "zz" }, "page-size-zero": { "page-size": 0 }, "page-size-201": { "page-size": 201 }, "sort-unknown": { sort: "ZZ" } };
    for (const sort of ["USER", "POLICY", "USED", "BALANCE", "TOTAL"]) for (const order of ["ASCENDING", "DESCENDING"]) queries[sort + "." + order] = { ...PAGE, sort, "sort-order": order };
    for (const [label, query] of Object.entries(queries)) {
        await ofPolicy("owner", label, yearly.id, query ?? {});
        await ofUser("owner", label, users.member, query ?? {});
    }

    const grants = "/time-off/balance/assignment";
    const grant = (role, label, body) => call(role, "grant." + label, "POST", grants, { body: { note: name(label), userIds: [users.member], policyId: limited.id, balance: 2, ...body } });
    const list = (role, label, user = users.member, policyId = limited.id) => call(role, "grants." + label, "GET", grants + "/user/" + user + "/policy/" + policyId);
    await list("owner", "none");
    await grant("owner", "one-person", {});
    await list("owner", "after-one-person");
    await grant("admin", "two-people", { balance: 1.5, userIds: [users.member, users.owner] });
    await grant("owner", "note-missing", { note: undefined });
    for (const role of ALL_ROLES) {
        await list(role, "read");
        await list(role, "own", users[role]);
        await list(role, "never-policy", users.member, UNKNOWN);
        await list(role, "never-user", UNKNOWN);
    }
    for (const role of LOWER_ROLES) await grant(role, "refused", {});
    for (const [label, body] of Object.entries({ zero: { balance: 0 }, negative: { balance: -1 }, "too-much": { balance: 10001 }, "balance-missing": { balance: undefined }, "balance-text": { balance: "zz" },
        "nobody": { userIds: [] }, "users-missing": { userIds: undefined }, "never-user": { userIds: [UNKNOWN] }, "policy-missing": { policyId: undefined }, "never-policy": { policyId: UNKNOWN },
        "dates-without-expiry": { dateRange: { start: "2027-01-01", end: "2027-12-31" } }, "expiry-without-dates": { policyId: expiring.id }, "expiry": { policyId: expiring.id, dateRange: { start: "2027-01-01", end: "2027-12-31" } },
        "expiry-end-before-start": { policyId: expiring.id, dateRange: { start: "2027-12-31", end: "2027-01-01" } }, "expiry-no-dates": { policyId: expiring.id, dateRange: { start: "zz", end: "zz" } } })) await grant("owner", label, body);
    await list("owner", "after-refusals");
    await list("owner", "expiry", users.member, expiring.id);
    await ofUser("owner", "after-grants", users.member);

    const idsOf = async (policyId) => (await quiet("owner", "GET", grants + "/user/" + users.member + "/policy/" + policyId)).data.map(({ id }) => id);
    const [first, second] = await idsOf(limited.id), [dated] = await idsOf(expiring.id);
    const at = (id, policyId = limited.id, user = users.member) => grants + "/" + id + "/user/" + user + "/policy/" + policyId;
    const change = (role, label, path, body) => call(role, "change." + label, "PUT", path, { body: { note: name(label), balanceChange: 2, ...body } });
    for (const role of LOWER_ROLES) await change(role, "refused", at(first));
    for (const [role, label, body] of [["owner", "more", {}], ["admin", "less", { balanceChange: -1 }], ["owner", "nothing", { balanceChange: 0 }], ["owner", "note-missing", { note: undefined }], ["owner", "change-missing", { balanceChange: undefined }]]) {
        await change(role, label, at(first), body);
        await list("owner", "after-" + label);
    }
    await change("owner", "too-much", at(first), { balanceChange: 10001 });
    await change("owner", "below-zero", at(first), { balanceChange: -100 });
    await change("owner", "dates-without-expiry", at(first), { dateRange: { start: "2027-01-01", end: "2027-12-31" } });
    await change("owner", "no-dates", at(first), { dateRange: { start: "zz", end: "zz" } });
    if (dated) {
        await change("owner", "expiry", at(dated, expiring.id), { dateRange: { start: "2027-02-01", end: "2027-11-30" } });
        await list("owner", "after-expiry", users.member, expiring.id);
    }
    await change("owner", "other-user", at(first, limited.id, users.owner));
    await change("owner", "other-policy", at(first, yearly.id));
    for (const role of ALL_ROLES) await change(role, "never", at(UNKNOWN));
    await list("owner", "after-changes");

    const remove = (role, label, path, body = { note: name("remove") }) => call(role, "remove." + label, "DELETE", path, { body });
    for (const role of LOWER_ROLES) await remove(role, "refused", at(first));
    await call("owner", "remove.no-body", "DELETE", at(first));
    await remove("owner", "note-missing", at(first), {});
    await list("owner", "after-note-missing");
    await remove("owner", "other-user", at(second, limited.id, users.owner));
    await remove("admin", "one", at(second));
    await remove("admin", "again", at(second));
    await remove("owner", "one", at(first));
    for (const role of ALL_ROLES) await remove(role, "never", at(UNKNOWN));
    await list("owner", "after-removal");
    await ofUser("owner", "after-removal", users.member);

    // An approved day is used; a rejected one is not.
    const { data: { id } } = await call("member", "request", "POST", "/time-off/policies/" + yearly.id + "/requests", { body: { note: name("used"), timeOffPeriod: daysFrom("2027-08-03") } });
    const path = "/time-off/policies/" + yearly.id + "/requests/" + id;
    undo.push(() => quiet("owner", "PATCH", path, { body: { status: "REJECTED" } }));
    await ofUser("owner", "requested", users.member);
    await call("owner", "request.approve", "PATCH", path, { body: { status: "APPROVED" } });
    await ofUser("owner", "approved", users.member);
    await ofPolicy("owner", "approved", yearly.id);
    for (const sort of ["USED", "BALANCE"]) await ofPolicy("owner", "approved." + sort, yearly.id, { ...PAGE, sort, "sort-order": "DESCENDING" });
    await call("owner", "request.reject", "PATCH", path, { body: { status: "REJECTED" } });
    await ofUser("owner", "rejected", users.member);
}

/** Holidays: a creation, an update and a deletion by each role, the lists, and the list of a period. No holiday makes time entries. */
async function holidays({ call, make, claim, name, users }) {
    const group = await make("group", "owner", "group", { name: name("group") });
    await call("owner", "group.member", "POST", "/user-groups/" + group.id + "/users", { body: { userId: users.team_manager } });
    const on = (startDate, endDate = startDate) => ({ datePeriod: { startDate, endDate } });
    const bodyOf = (label, more) => ({ name: name(label), ...on("2099-03-09"), occursAnnually: false, ...scope(users.member, users.owner), ...more });
    const list = (role, label, query) => call(role, "list." + label, "GET", "/holidays", { query });
    const create = async (role, label, more) => {
        const { data } = await call(role, "create." + label, "POST", "/holidays", { body: bodyOf(label, more) });
        if (data?.id) claim("holiday", data.id, data.name);
        return data;
    };
    const year = new Date().getUTCFullYear(), groups = { ids: [group.id], contains: "CONTAINS", status: "ALL" };
    const single = await create("owner", "single");
    await list("owner", "after-one");
    const two = await create("admin", "two-days", { ...on("2099-03-11", "2099-03-12"), color: "#4CAF50" });
    for (const role of LOWER_ROLES) await create(role, "refused");
    await create("owner", "yearly-this-year", { ...on(year + "-12-30"), occursAnnually: true });
    await create("owner", "yearly-next-year", { ...on(year + 1 + "-03-09"), occursAnnually: true });
    await create("owner", "yearly-long-ago", { ...on("2016-03-09"), occursAnnually: true });
    await create("owner", "yearly-2099", { ...on("2099-05-04"), occursAnnually: true });
    await create("owner", "leap-day", { ...on("2028-02-29"), occursAnnually: true });
    await create("owner", "everyone", { ...on("2099-03-16"), everyoneIncludingNew: true, users: undefined });
    await create("owner", "for-a-group", { ...on("2099-03-17"), users: undefined, userGroups: groups });
    await create("owner", "without-flags", { ...on("2099-03-18"), occursAnnually: undefined, everyoneIncludingNew: undefined });
    await create("owner", "entries-off", { ...on("2099-03-19"), automaticTimeEntryCreation: { enabled: false, defaultEntities: { projectId: null, taskId: null } } });
    for (const [label, more] of Object.entries({ "name-missing": { name: undefined }, "name-empty": { name: "" }, "name-1": { name: "z" }, "name-101": { name: name("z".repeat(101)).slice(0, 101) }, "name-in-use": { name: single.name },
        "nobody": { users: { ids: [], contains: "CONTAINS", status: "ALL" } }, "nobody-missing": { users: undefined }, "never-user": scope(UNKNOWN), "never-group": { users: undefined, userGroups: { ...groups, ids: [UNKNOWN] } },
        "period-missing": { datePeriod: undefined }, "end-missing": { datePeriod: { startDate: "2099-03-20" } }, "end-before-start": on("2099-03-21", "2099-03-20"), "no-date": on("zz"), "no-calendar-day": on("2099-02-30") })) await create("owner", label, more);
    await call("owner", "create.empty", "POST", "/holidays", { body: {} });

    for (const role of ALL_ROLES) {
        await list(role, "read");
        for (const who of ["member", "team_manager"]) await list(role, "assigned-to." + who, { "assigned-to": users[who] });
    }
    for (const [label, query] of Object.entries({ "never-user": { "assigned-to": UNKNOWN }, "no-id": { "assigned-to": "zz" }, "page-1-of-2": { page: 1, "page-size": 2 }, "page-2-of-2": { page: 2, "page-size": 2 } })) await list("owner", label, query);
    const inPeriod = (role, label, query) => call(role, "in-period." + label, "GET", "/holidays/in-period", { query });
    const march = { start: "2099-03-01T00:00:00Z", end: "2099-03-31T23:59:59Z" };
    for (const role of ALL_ROLES) for (const who of ["member", "owner", "team_manager"]) await inPeriod(role, "of-" + who, { ...march, "assigned-to": users[who] });
    for (const [label, query] of Object.entries({ "start-missing": { start: undefined }, "end-missing": { end: undefined }, "end-before-start": { start: march.end, end: march.start }, "one-day": { start: "2099-03-12T00:00:00Z", end: "2099-03-12T23:59:59Z" },
        "within-a-day": { start: "2099-03-12T10:00:00Z", end: "2099-03-12T11:00:00Z" }, "two-years": { start: "2098-01-01T00:00:00Z" }, "bounds-as-days": { start: "2099-03-01", end: "2099-03-31" }, "no-date": { start: "zz" },
        "never-user": { "assigned-to": UNKNOWN }, "no-id": { "assigned-to": "zz" }, "user-missing": { "assigned-to": undefined }, "yearly-later": { start: "2098-03-01T00:00:00Z", end: "2098-05-31T23:59:59Z" }, "leap-day-in-another-year": { start: "2029-02-01T00:00:00Z", end: "2029-03-02T23:59:59Z" } })) {
        await inPeriod("owner", label, Object.fromEntries(Object.entries({ ...march, "assigned-to": users.member, ...query }).filter(([, value]) => value !== undefined)));
    }

    const update = (role, label, id, more) => call(role, "update." + label, "PUT", "/holidays/" + id, { body: bodyOf(label, more) });
    for (const role of LOWER_ROLES) await update(role, "refused", single.id);
    await update("owner", "renamed", single.id);
    await list("owner", "after-renamed");
    await update("admin", "other-days", single.id, { ...on("2099-04-06", "2099-04-07"), occursAnnually: true, color: "#FF5722" });
    await list("owner", "after-other-days");
    await update("owner", "to-a-group", single.id, { users: undefined, userGroups: groups });
    await update("owner", "to-everyone", single.id, { users: undefined, everyoneIncludingNew: true });
    await list("owner", "after-to-everyone");
    for (const [label, more] of Object.entries({ "name-missing": { name: undefined }, "name-1": { name: "z" }, "name-51": { name: name("z".repeat(51)).slice(0, 51) }, "name-in-use": { name: two.name }, "own-name": { name: two.name },
        "nobody": { users: { ids: [], contains: "CONTAINS", status: "ALL" } }, "nobody-missing": { users: undefined }, "never-user": scope(UNKNOWN), "period-missing": { datePeriod: undefined }, "end-missing": { datePeriod: { startDate: "2099-03-20" } },
        "end-before-start": on("2099-03-21", "2099-03-20"), "no-date": on("zz"), "without-flags": { occursAnnually: undefined, everyoneIncludingNew: undefined } })) await update("owner", label, label === "own-name" ? two.id : single.id, more);
    await call("owner", "update.empty", "PUT", "/holidays/" + single.id, { body: {} });
    for (const role of ALL_ROLES) await update(role, "never", UNKNOWN);
    await update("owner", "no-id", "zz");
    await list("owner", "after-updates");

    const remove = (role, label, id) => call(role, "delete." + label, "DELETE", "/holidays/" + id);
    for (const role of LOWER_ROLES) await remove(role, "refused", single.id);
    await remove("admin", "one", two.id);
    await remove("admin", "again", two.id);
    await remove("owner", "one", single.id);
    await list("owner", "after-delete");
    for (const role of ALL_ROLES) await remove(role, "never", UNKNOWN);
    await remove("owner", "no-id", "zz");
}

/** Submissions, their changes and their list. A submission that is still open at the end is withdrawn: then it is in no list. */
export function submissions({ call, claim, quiet, undo }) {
    const open = new Map(), base = "/approval-requests";
    undo.push(async () => { for (const [id, role] of open) await quiet(role, "PATCH", base + "/" + id, { body: { state: "WITHDRAWN_SUBMISSION" } }); });
    return {
        /** `of` is the person whose period it is: the request belongs to that person. */
        async post(role, label, tail, body, of = role) {
            const { data } = await call(role, label, "POST", base + tail, { body });
            if (data?.id && data.status) {
                if (!open.has(data.id)) claim("approval", data.id); // the list may show it without a record of the run
                open.set(data.id, of);
            }
            return data?.id;
        },
        async update(role, label, id, body) {
            const answer = await call(role, label, "PATCH", base + "/" + id, { body });
            if (/^(?:WITHDRAWN_SUBMISSION|REJECTED)$/.test(answer.data?.status?.state)) open.delete(id);
            return answer;
        },
        list: (role, label, query) => call(role, "list." + label, "GET", base, { query }),
    };
}

/**
 * Which days a weekly approval request covers. The person's own week start and time zone may decide it, and of the people of
 * the recorder only the owner has a time zone other than UTC and a week that does not start on Monday (rows `person`). So the
 * owner and the member each submit the week of each day, and a request is withdrawn before the next one.
 */
async function approvalWeeks(run) {
    const { call, make, quiet, name, users, roster } = run, { post, update, list } = submissions(run), people = ["owner", "member"];
    noNotices(roster);
    for (const [from, days] of [["2016-07-25", 15], ["2016-10-24", 42]]) await emptyRange(quiet, from, days, people.map((role) => users[role]));
    for (const role of people) {
        await call(role, "person", "GET", "/user", { outside: true, all: true });
        await call(role, "person.profile", "GET", "/member-profile/" + users[role], { all: true });
    }
    const project = await make("project", "owner", "project", { name: name("weeks"), isPublic: true, billable: true });
    const work = (role, start, seconds = HOURS) => make("entry", role, "entry", { ...span(start, seconds), projectId: project.id, description: name(start.slice(5, 16).replace(":", "-")), billable: true });
    const day = (start, days) => iso(Date.parse(start) + days * DAY * 1000);
    /** Submits, reads the request with its entries, and withdraws it. */
    const submit = async (role, label, periodStart, by = role) => {
        const id = await post(by, "submit." + label, by === role ? "" : "/users/" + users[role], { periodStart, period: "WEEKLY" }, role);
        if (!id) return;
        await list("owner", label, { ...PAGE, status: "PENDING" });
        await update(role, "withdraw." + label, id, { state: "WITHDRAWN_SUBMISSION" });
    };

    // An entry on the Tuesday only, and the starts around it. live-approval-requests.json (row 9) has a refusal of this week.
    await work("owner", "2016-08-02T08:00:00Z");
    for (const start of ["2016-07-27", "2016-08-01", "2016-08-02", "2016-08-03"]) await submit("owner", "tuesday-only." + start, start + "T00:00:00Z");

    // Two weeks with an entry at noon of each day, and entries on both sides of the owner's midnight and of midnight UTC.
    const monday = "2016-11-14T00:00:00Z", noon = "2016-11-08T12:00:00Z";
    for (const role of people) {
        for (let index = 0; index < 16; index++) await work(role, day(noon, index));
        for (const start of ["2016-11-13T22:50:00Z", "2016-11-13T23:10:00Z", "2016-11-14T00:10:00Z", "2016-11-15T22:50:00Z", "2016-11-15T23:10:00Z", "2016-11-16T00:10:00Z"]) await work(role, start, 300);
        for (let index = 0; index < 7; index++) await submit(role, "day-" + day(monday, index).slice(0, 10), day(monday, index));
        for (const start of ["2016-11-13T22:59:59Z", "2016-11-13T23:00:00Z", "2016-11-15T22:59:59Z", "2016-11-15T23:00:00Z", "2016-11-16T15:30:00Z"]) await submit(role, "instant-" + start.slice(5, 19).replaceAll(":", "-"), start);
    }
    // One person submits for the other: whose week and whose time zone is it?
    await submit("member", "by-the-owner", day(monday, 2), "owner");
    await submit("owner", "by-the-admin", day(monday, 2), "admin");

    // The week in which summer time ends (30 October 2016 in the owner's time zone).
    for (const start of ["2016-10-26T12:00:00Z", "2016-10-31T12:00:00Z"]) await work("owner", start);
    for (const start of ["2016-10-25T22:00:00Z", "2016-10-26T00:00:00Z", "2016-10-31T00:00:00Z"]) await submit("owner", "summer-time-ends." + start.slice(5, 13), start);
    await list("owner", "at-the-end", { ...PAGE, status: "PENDING" });
}

/**
 * live-approval-weeks.json shows that a request takes the person's week that begins between the Sunday and the Saturday around
 * `periodStart`. This topic asks whose Sunday that is: the person's or the one of UTC. The refusal of a resubmission names the
 * period that Clockify worked out, so most of it needs no records.
 */
async function approvalWeekEdges(run) {
    const { call, make, quiet, name, users, roster } = run, { post, update } = submissions(run);
    noNotices(roster);
    for (const [from, days] of [["2016-08-01", 21], ["2016-11-14", 21]]) await emptyRange(quiet, from, days, [users.owner, users.member]);
    const edges = ["2016-08-06T21:59:59Z", "2016-08-06T22:00:00Z", "2016-08-06T23:59:59Z", "2016-08-07T00:00:00Z", "2016-08-07T21:59:59Z", "2016-11-19T22:59:59Z", "2016-11-19T23:00:00Z", "2016-11-19T23:59:59Z", "2016-11-20T00:00:00Z", "2016-11-20T22:59:59Z"];
    const at = (start) => start.slice(5, 19).replaceAll(":", "-"), body = (periodStart) => ({ periodStart, period: "WEEKLY", type: "TIMESHEET" }), resubmit = "/resubmit-entries-for-approval";
    for (const role of ["owner", "member"]) for (const start of edges) await post(role, "resubmit.nothing." + at(start), resubmit, body(start));
    for (const [role, who] of [["owner", "member"], ["admin", "owner"]]) await post(role, "resubmit.nothing.for-" + who, "/users/" + users[who] + resubmit, body("2016-11-19T23:00:00Z"), who);

    const project = await make("project", "owner", "project", { name: name("edges"), isPublic: true, billable: true });
    for (const start of ["2016-08-04T12:00:00Z", "2016-08-11T12:00:00Z", "2016-11-17T12:00:00Z", "2016-11-24T12:00:00Z"]) await make("entry", "owner", "entry", { ...span(start, HOURS), projectId: project.id, description: name(start.slice(5, 10)), billable: true });
    for (const start of edges.filter((_, index) => index % 5 < 4)) {
        const id = await post("owner", "submit." + at(start), "", { periodStart: start, period: "WEEKLY" });
        if (id) await update("owner", "withdraw." + at(start), id, { state: "WITHDRAWN_SUBMISSION" });
    }
}

/** How many hours the clocks of a time zone are ahead of UTC at a moment. */
const aheadOf = (zone, at) => Math.round((Date.parse(new Date(at).toLocaleString("sv-SE", { timeZone: zone }).replace(" ", "T") + "Z") - Date.parse(at)) / 360_000) / 10;

/** The columns of an approval request without its times: their form, and the hours between the decision and the text of its columns. */
export function clockOf(row, decidedAt) {
    const form = (text) => (typeof text === "string" ? text.replace(/\d/g, "0") : text), [, one, two, year] = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(row.approvalDate ?? "") ?? [];
    const [, hour, rest, half] = /^(\d\d)(:\d\d(?::\d\d)?) ?([AP]M)?$/.exec(row.approvalTime ?? "") ?? [], hours24 = half ? Number(hour) % 12 + (half === "PM" ? 12 : 0) : Number(hour);
    // The order of day and month follows a format, so the one that is nearer to the decision counts.
    const near = [[two, one], [one, two]].map(([month, day]) => (Date.parse(year + "-" + month + "-" + day + "T" + String(hours24).padStart(2, "0") + rest + "Z") - Date.parse(decidedAt)) / 3_600_000)
        .filter(Number.isFinite).sort((a, b) => Math.abs(a) - Math.abs(b))[0];
    return { approvalStatus: row.approvalStatus, ...Object.fromEntries(["approvalSubmissionDate", "approvalSubmissionTime", "approvalDate", "approvalTime"].map((key) => [key, form(row[key])])), hoursAfterTheDecision: near === undefined ? null : Math.round(near * 100) / 100 };
}

/**
 * What the detailed report says about an approval request: in whose time zone and in which form its dates and times are, and
 * what a decision leaves of the ones of the submission. The owner's zone is Europe/Belgrade, the zone of the others is UTC.
 */
async function approvalColumns(run) {
    const { call, make, quiet, name, users, roster, zones } = run, { post, update } = submissions(run), detailed = { detailedFilter: { page: 1, pageSize: 50 } };
    noNotices(roster);
    const show = async (label, start, days, who, options, callers = ["owner", "admin"]) => {
        for (const [form, more] of Object.entries({ utc: {}, "new-york": { timeZone: "America/New_York" }, "twelve-hours": { dateFormat: "MM/DD/YYYY", timeFormat: "HOUR12" } })) {
            for (const role of callers) await call(role, label + "." + form, "POST", "/reports/detailed", { body: { ...reportOf(start, days, oneOf(users[who])), ...detailed, ...more }, all: true, ...options });
        }
    };

    // An approved week of the owner that the workspace had before. Of its times, only the distance to the decision is kept.
    const { data: approved } = await quiet("owner", "GET", "/approval-requests", { query: { ...PAGE, status: "APPROVED" } });
    const { approvalRequest: request } = approved.find(({ approvalRequest, entries }) => approvalRequest.owner.userId === users.owner && entries.length) ?? {};
    if (!request) throw new Error("the owner has no approved week");
    const kept = ({ timeentries }) => ({ timeentries: timeentries.filter(({ approvalRequestId }) => approvalRequestId === request.id).slice(0, 2).map((row) => ({ ...clockOf(row, request.status.updatedAt), ownersClockIsAhead: aheadOf(zones.owner, request.status.updatedAt) })) });
    await show("already-approved", request.dateRange.start.slice(0, 10), 8, "owner", { keep: kept, more: { existing: true } });

    // A week of the member and one of the owner, five seconds between the submission and the decision, or the withdrawal.
    await emptyRange(quiet, "2016-12-05", 21, [users.member, users.owner]);
    const project = await make("project", "owner", "project", { name: name("columns"), isPublic: true, billable: true });
    const work = (role, start, text) => make("entry", role, text + ".entry", { ...span(start, 2 * HOURS), projectId: project.id, description: name(text), billable: true });
    for (const [label, who, day, periodStart, decide, state] of [["rejected", "member", "2016-12-06", "2016-12-05T00:00:00Z", "owner", "REJECTED"], ["withdrawn", "member", "2016-12-13", "2016-12-12T00:00:00Z", "member", "WITHDRAWN_SUBMISSION"],
        ["owners-rejected", "owner", "2016-12-15", "2016-12-13T23:00:00Z", "admin", "REJECTED"]]) {
        await work(who, day + "T08:00:00Z", label);
        const id = await post(who, label + ".submit", "/TIMESHEET", { periodStart, period: "WEEKLY" });
        if (!id) continue;
        await show(label + ".submitted", day, 1, who);
        await pause(5_000);
        await update(decide, label + ".decide", id, { state, ...(state === "REJECTED" && { note: name("no") }) });
        await show(label + ".decided", day, 1, who);
    }

    // The member's week of 2 March 2015 has a withdrawn approval (live-approval-again.json, row 1), the week of 16 March has no request.
    await emptyRange(quiet, "2015-03-02", 21, [users.member]);
    for (const [text, start] of [["withdrawn-approval", "2015-03-03T08:00:00Z"], ["no-request", "2015-03-17T08:00:00Z"]]) await work("member", start, text);
    for (const approvalState of [undefined, "APPROVED", "UNAPPROVED", "ALL"]) {
        await call("owner", "withdrawn-approval.detailed." + (approvalState ?? "no-filter"), "POST", "/reports/detailed", { body: { ...reportOf("2015-03-02", 21, oneOf(users.member)), ...detailed, ...(approvalState && { approvalState }) }, all: true });
    }
}

/**
 * Approval requests for weeks of 2016 that hold only entries and expenses of this run. Nothing is approved: an approval
 * that is withdrawn stays in the list for good. A withdrawn or rejected submission is in no list.
 */
async function approvalRequests(run) {
    const { call, make, quiet, name, users, roster } = run;
    noNotices(roster);
    const monday = (week) => iso(Date.parse("2016-08-01T00:00:00Z") + 7 * week * DAY * 1000), base = "/approval-requests";
    const project = await make("project", "owner", "project", { name: name("approval"), isPublic: true, billable: true, hourlyRate: { amount: 4000, since: "2016-01-01T00:00:00Z" } });
    const task = await make("task", "owner", "task", { name: name("task") }, { tail: "/projects/" + project.id + "/tasks" }), tag = await make("tag", "owner", "tag", { name: name("tag") });
    const category = await make("category", "owner", "category", { name: name("category") });
    const work = (role, week, text = "work", more) => make("entry", role, "entry", { ...span(iso(Date.parse(monday(week)) + (DAY + 8 * HOURS) * 1000), 2 * HOURS), projectId: project.id, description: name(text), billable: true, ...more });
    const spend = (week) => make("expense", "member", "expense", { amount: 12.5, date: monday(week), notes: name("spent"), userId: users.member, categoryId: category.id, projectId: project.id, billable: true });
    const week = (index, more) => ({ periodStart: monday(index), period: "WEEKLY", ...more });
    const { post, update, list } = submissions(run);

    // Week 0: each person submits its own week. The member's one also holds an expense, a task and a tag.
    const own = {};
    for (const role of ALL_ROLES) await work(role, 0, "work-" + role, role === "member" ? { taskId: task.id, tagIds: [tag.id] } : {});
    await spend(0);
    for (const role of ALL_ROLES) own[role] = await post(role, "submit", "", week(0));
    for (const role of ALL_ROLES) {
        await post(role, "submit.again", "", week(0));
        await list(role, "pending", { ...PAGE, status: "PENDING" });
    }
    for (const [label, query] of Object.entries({ "no-status": PAGE, "no-query": undefined, "page-1-of-2": { status: "PENDING", page: 1, "page-size": 2 }, "page-2-of-2": { status: "PENDING", page: 2, "page-size": 2 }, "page-zero": { status: "PENDING", page: 0 },
        "page-99": { status: "PENDING", page: 99 }, "page-size-zero": { status: "PENDING", "page-size": 0 }, "page-size-201": { status: "PENDING", "page-size": 201 }, "status-unknown": { status: "ZZ" }, "status-rejected": { status: "REJECTED" }, "status-withdrawn-submission": { status: "WITHDRAWN_SUBMISSION" },
        "types-timesheet": [["status", "PENDING"], ["types", "TIMESHEET"]], "types-expense": [["status", "PENDING"], ["types", "EXPENSE"]], "types-unknown": [["status", "PENDING"], ["types", "ZZ"]], "sort-unknown": { status: "PENDING", "sort-column": "ZZ" } })) await list("owner", label, query);
    for (const column of ["ID", "USER_ID", "START", "UPDATED_AT"]) for (const order of ["ASCENDING", "DESCENDING"]) await list("owner", "sort." + column + "." + order, { ...PAGE, status: "PENDING", "sort-column": column, "sort-order": order });

    // Refused submissions.
    for (const [label, body] of Object.entries({ "empty-week": week(40), "empty": {}, "period-missing": { periodStart: monday(1) }, "period-unknown": week(1, { period: "ZZ" }), "period-monthly": week(1, { period: "MONTHLY" }), "start-text": week(1, { periodStart: "zz" }), "start-as-day": week(1, { periodStart: monday(1).slice(0, 10) }) })) {
        await post("member", "submit." + label, "", body);
        await post("member", "submit-with-type." + label, "/TIMESHEET", body);
        await post("owner", "submit-for-user." + label, "/users/" + users.member, body, "member");
        await post("owner", "submit-for-user-with-type." + label, "/users/" + users.member + "/TIMESHEET", body, "member");
    }
    await work("member", 1);
    await post("member", "submit.start-on-wednesday", "", week(1, { periodStart: iso(Date.parse(monday(1)) + 2 * DAY * 1000) }));

    // Weeks 2 to 9: with a type, for another person, or both.
    for (const index of [2, 3, 4, 5, 6, 7, 8, 9]) await work("member", index);
    for (const index of [2, 3, 4, 8, 9]) await spend(index);
    const typed = {};
    for (const [index, type] of [[2, "TIMESHEET"], [2, "EXPENSE"], [3, "TIMESHEET_AND_EXPENSE"]]) typed[type] = await post("member", "submit-with-type." + type, "/" + type, week(index));
    await post("member", "submit-with-type.again", "/TIMESHEET", week(2));
    await post("member", "submit-with-type.unknown", "/ZZ", week(4));
    const given = { owner: await post("owner", "submit-for-user", "/users/" + users.member, week(4), "member"), admin: await post("admin", "submit-for-user", "/users/" + users.member, week(5), "member") };
    for (const role of LOWER_ROLES) await post(role, "submit-for-user", "/users/" + users.member, week(6), "member");
    await post("owner", "submit-for-user.never", "/users/" + UNKNOWN, week(6));
    given.typed = await post("owner", "submit-for-user-with-type.TIMESHEET", "/users/" + users.member + "/TIMESHEET", week(6), "member");
    await post("admin", "submit-for-user-with-type.TIMESHEET", "/users/" + users.member + "/TIMESHEET", week(7), "member");
    await post("owner", "submit-for-user-with-type.EXPENSE", "/users/" + users.member + "/EXPENSE", week(8), "member");
    await post("owner", "submit-for-user-with-type.TIMESHEET_AND_EXPENSE", "/users/" + users.member + "/TIMESHEET_AND_EXPENSE", week(9), "member");
    for (const role of LOWER_ROLES) await post(role, "submit-for-user-with-type.TIMESHEET", "/users/" + users.member + "/TIMESHEET", week(8), "member");
    await post("owner", "submit-for-user-with-type.never", "/users/" + UNKNOWN + "/TIMESHEET", week(6));
    await post("owner", "submit-for-user-with-type.unknown", "/users/" + users.member + "/ZZ", week(6), "member");
    await list("owner", "all-pending", { ...PAGE, status: "PENDING" });

    // Decisions, and what is refused.
    const note = name("note");
    for (const role of LOWER_ROLES) await update(role, "update.reject-of-member", own.member, { state: "REJECTED", note });
    await update("member", "update.withdraw-of-owner", own.owner, { state: "WITHDRAWN_SUBMISSION" });
    await update("owner", "update.withdraw-of-member", own.member, { state: "WITHDRAWN_SUBMISSION" });
    await update("owner", "update.pending", own.owner, { state: "PENDING" });
    await update("owner", "update.state-unknown", own.owner, { state: "ZZ" });
    await update("owner", "update.empty", own.owner, {});
    for (const role of ALL_ROLES) await update(role, "update.never", UNKNOWN, { state: "REJECTED" });
    await update("owner", "update.no-id", "zz", { state: "REJECTED" });
    await update("member", "update.withdraw", own.member, { state: "WITHDRAWN_SUBMISSION", note });
    await update("member", "update.withdraw-again", own.member, { state: "WITHDRAWN_SUBMISSION" });
    await update("owner", "update.reject-withdrawn", own.member, { state: "REJECTED" });
    await update("owner", "update.reject", own.admin, { state: "REJECTED", note });
    await update("admin", "update.reject", own.team_manager, { state: "REJECTED", note });
    await update("owner", "update.reject-again", own.admin, { state: "REJECTED" });
    await update("owner", "update.pending-again", own.admin, { state: "PENDING" });
    await update("owner", "update.withdraw-own", own.owner, { state: "WITHDRAWN_SUBMISSION" });
    await list("owner", "after-decisions", { ...PAGE, status: "PENDING" });

    // A second submission: after a withdrawal, after a rejection, while the request waits, and without a request.
    const again = week(0, { type: "TIMESHEET" }), resubmit = "/resubmit-entries-for-approval", ofMember = "/users/" + users.member + resubmit;
    for (const role of ALL_ROLES) await post(role, "resubmit." + (role === "member" || role === "owner" ? "withdrawn" : "rejected"), resubmit, again);
    await list("owner", "after-resubmission", { ...PAGE, status: "PENDING" });
    await work("member", 0, "later", span(iso(Date.parse(monday(0)) + (3 * DAY + 8 * HOURS) * 1000), HOURS));
    await post("member", "resubmit.while-pending", resubmit, again);
    await post("member", "resubmit.never-submitted", resubmit, week(40, { type: "TIMESHEET" }));
    await post("member", "resubmit.expense", resubmit, week(2, { type: "EXPENSE" }));
    for (const [label, body] of Object.entries({ "type-missing": week(0), "type-unknown": week(0, { type: "ZZ" }), "empty": {}, "start-missing": { period: "WEEKLY", type: "TIMESHEET" }, "period-missing": { periodStart: monday(0), type: "TIMESHEET" } })) {
        await post("member", "resubmit." + label, resubmit, body);
        await post("owner", "resubmit-for-user." + label, ofMember, body, "member");
    }
    for (const role of ALL_ROLES) await post(role, "resubmit-for-user.while-pending", ofMember, week(5, { type: "TIMESHEET" }), "member");
    for (const [role, id] of [["owner", given.owner], ["admin", given.typed]]) {
        await update("owner", "update.reject-of-member", id, { state: "REJECTED", note });
        await post(role, "resubmit-for-user.rejected", ofMember, week(role === "owner" ? 4 : 6, { type: "TIMESHEET" }), "member");
    }
    await post("owner", "resubmit-for-user.never-submitted", ofMember, week(40, { type: "TIMESHEET" }), "member");
    await post("owner", "resubmit-for-user.never", "/users/" + UNKNOWN + resubmit, week(0, { type: "TIMESHEET" }));
    await list("owner", "at-the-end", { ...PAGE, status: "PENDING" });
}

/**
 * A second submission of a week whose approval was withdrawn. It works on such a request that an earlier run left behind, and
 * shows whether the week can leave the list of withdrawn approvals again: the member withdraws each new submission.
 */
async function approvalAgain({ call, claim, make, quiet, undo, name, users, roster }) {
    noNotices(roster);
    const base = "/approval-requests", start = "2015-03-02T00:00:00Z", week = { periodStart: start, period: "WEEKLY" };
    const { data } = await quiet("owner", "GET", base, { query: { ...PAGE, status: "WITHDRAWN_APPROVAL" } });
    const found = data.filter(({ approvalRequest: { owner, dateRange } }) => owner.userId === users.member && dateRange.start === start);
    if (found.length !== 1) throw new Error("expected one request of that week, found " + found.length);
    const { id } = found[0].approvalRequest, open = new Set();
    claim("approval", id);
    undo.push(async () => { for (const left of open) await quiet("member", "PATCH", base + "/" + left, { body: { state: "WITHDRAWN_SUBMISSION" } }); });
    const lists = async (label) => { for (const status of ["PENDING", "WITHDRAWN_APPROVAL"]) await call("owner", label + ".list." + status, "GET", base, { query: { ...PAGE, status } }); };
    await lists("before");
    const project = await make("project", "owner", "project", { name: name("approval"), isPublic: true, billable: true });
    await make("entry", "member", "entry", { ...span("2015-03-03T08:00:00Z", 2 * HOURS), projectId: project.id, description: name("work"), billable: true });
    for (const [label, tail, body] of [["resubmit", "/resubmit-entries-for-approval", { ...week, type: "TIMESHEET" }], ["submit", "", week]]) {
        const { data: request } = await call("member", label, "POST", base + tail, { body });
        if (request?.status?.state !== "PENDING") continue;
        open.add(request.id);
        console.log(label + (request.id === id ? " opened the same request again" : " made a new request"));
        await lists(label);
        const { status } = await call("member", label + ".withdraw", "PATCH", base + "/" + request.id, { body: { state: "WITHDRAWN_SUBMISSION" } });
        if (status === 200) open.delete(request.id);
        await lists(label + ".withdraw");
        if (request.id === id) return;
    }
}

/** Time-off policies: each operation as every role, what a change does, and what is refused. */
async function policies(run) {
    const { call, claim, name, users } = run, policy = policyMaker(run), at = "/time-off/policies";
    const one = await policy("one", { color: "#4CAF50" }), two = await policy("two");
    const bodyOf = (label, more) => ({ name: name(label), timeUnit: "DAYS", allowHalfDay: false, allowNegativeBalance: true, approve: { requiresApproval: true, specificMembers: false, teamManagers: false, userIds: [] }, ...scope(users.member, users.owner), ...more });
    const show = (label, id = one.id) => call("owner", label + ".after", "GET", at + "/" + id);
    for (const role of ALL_ROLES) {
        await call(role, "list", "GET", at, { query: PAGE });
        for (const status of ["ALL", "ACTIVE", "ARCHIVED"]) await call(role, "list." + status, "GET", at, { query: { ...PAGE, status } });
        await call(role, "read", "GET", at + "/" + one.id);
        await call(role, "read.never", "GET", at + "/" + UNKNOWN);
    }
    for (const [label, query] of Object.entries({ "page-1-of-1": { page: 1, "page-size": 1 }, "page-2-of-1": { page: 2, "page-size": 1 }, "page-zero": { page: 0 }, "page-text": { page: "zz" }, "page-size-201": { "page-size": 201 }, "name": { name: name("two") }, "status-unknown": { status: "ZZ" } })) await call("owner", "list." + label, "GET", at, { query });
    const update = async (role, label, body, id = one.id) => {
        const { status } = await call(role, "update." + label, "PUT", at + "/" + id, { body });
        if (status < 300) await show("update." + label, id);
    };
    for (const role of LOWER_ROLES) await update(role, "refused", bodyOf("one"));
    await update("owner", "renamed", bodyOf("one-b"));
    await update("admin", "other-people", bodyOf("one-b", scope(users.member, users.team_manager)));
    await update("owner", "half-days", bodyOf("one-b", { allowHalfDay: true, color: "#FF5722" }));
    await update("owner", "accrual", bodyOf("one-b", { automaticAccrual: { amount: 12, period: "YEAR", timeUnit: "DAYS" } }));
    for (const [label, more] of Object.entries({ "with-archived": { archived: true }, "hours": { timeUnit: "HOURS" }, "name-missing": { name: undefined }, "name-empty": { name: "" }, "name-in-use": { name: two.name }, "approve-missing": { approve: undefined },
        nobody: { users: oneOf() }, "nobody-missing": { users: undefined }, "never-user": scope(UNKNOWN) })) await update("owner", label, bodyOf("one-c", more));
    await update("owner", "empty", {});
    for (const role of ALL_ROLES) await update(role, "never", bodyOf("one"), UNKNOWN);
    // Without its unit: once with the member and the owner on it, once with only a name and its approval, which names nobody.
    for (const [label, body] of Object.entries({ "unit-missing": bodyOf("no-unit", { timeUnit: undefined }), "only-name-and-approve": { name: name("bare"), approve: bodyOf("x").approve } })) {
        const { status, data } = await call("owner", "create." + label, "POST", at, { body });
        if (status < 300) claim("policy", data.id, body.name);
    }

    const status = async (role, value, id = one.id, label = value) => {
        const answer = await call(role, "status." + label, "PATCH", at + "/" + id, { body: { status: value } });
        if (answer.status < 300) await show("status." + label, id);
    };
    for (const role of LOWER_ROLES) await status(role, "ARCHIVED");
    for (const value of ["PAUSED", "ZZ", undefined]) await status("owner", value, one.id, value ?? "missing");
    for (const role of ALL_ROLES) await status(role, "ARCHIVED", UNKNOWN, "never");
    const remove = (role, label, id = one.id) => call(role, "delete." + label, "DELETE", at + "/" + id);
    for (const role of [...LOWER_ROLES, "admin", "owner"]) await remove(role, "active");
    for (const [role, value] of [["admin", "ARCHIVED"], ["owner", "ARCHIVED"], ["owner", "ACTIVE"], ["owner", "ARCHIVED"]]) await status(role, value);
    for (const role of [...LOWER_ROLES, "owner"]) await remove(role, "archived");
    for (const role of ALL_ROLES) await remove(role, "never", UNKNOWN);
    await show("delete");
    const { data } = await call("owner", "create.same-name", "POST", at, { body: bodyOf("two") });
    if (data?.id) claim("policy", data.id, data.name);
}

/** The part of a holiday that makes time entries, given in pieces while it stays switched off. */
async function holidayParts({ call, claim, name, users }) {
    const bodyOf = (label, automaticTimeEntryCreation) => ({ name: name(label), datePeriod: { startDate: "2099-05-11", endDate: "2099-05-11" }, occursAnnually: false, ...scope(users.member), ...(automaticTimeEntryCreation !== undefined && { automaticTimeEntryCreation }) });
    const parts = { off: { enabled: false }, null: null, empty: {}, "no-project": { enabled: false, defaultEntities: {} }, nulls: { enabled: false, defaultEntities: { projectId: null, taskId: null } } };
    let first;
    for (const [label, part] of Object.entries({ absent: undefined, ...parts })) {
        const { data } = await call("owner", "create." + label, "POST", "/holidays", { body: bodyOf(label, part) });
        if (data?.id) claim("holiday", data.id, data.name);
        first ??= data;
    }
    for (const [label, part] of Object.entries(parts)) await call("owner", "update." + label, "PUT", "/holidays/" + first.id, { body: bodyOf("absent", part) });
    await call("owner", "list", "GET", "/holidays");
}

/** Sends requests for time off. Each one is deleted before the next one comes, unless it `stays`, so none stands in the way of another. */
export function asker({ call, quiet, undo, name }) {
    const open = new Set();
    undo.push(async () => { for (const path of open) await quiet("owner", "DELETE", path); });
    return async (role, label, policyId, timeOffPeriod, stays = false) => {
        const requests = "/time-off/policies/" + policyId + "/requests", { data } = await call(role, label, "POST", requests, { body: { note: name(label), timeOffPeriod } });
        if (!data?.id) return undefined;
        const path = requests + "/" + data.id;
        open.add(path);
        if (stays) return path;
        await call("owner", label + ".remove", "DELETE", path);
        open.delete(path);
        return undefined;
    };
}

/** Time off: a holiday inside a request, half days, hours over several days, an archived policy in the list, other people's requests, and holidays at the edge of a period. */
async function timeOffDetails(run) {
    const { call, make, name, users, roster } = run, policy = policyMaker(run), ask = asker(run), two = ["member", "owner"];
    noNotices(roster);
    const days = await policy("days", { allowHalfDay: true }), hours = await policy("hours", { timeUnit: "HOURS" }), archived = await policy("archived");
    await call("owner", "policy.archive", "PATCH", "/time-off/policies/" + archived.id, { body: { status: "ARCHIVED" } });
    for (const role of ALL_ROLES) for (const [label, query] of Object.entries({ "no-status": PAGE, ALL: { ...PAGE, status: "ALL" }, ARCHIVED: { ...PAGE, status: "ARCHIVED" } })) {
        await call(role, "policies." + label, "GET", "/time-off/policies", { query });
    }

    const clock = (start, end) => ({ period: { start, end } }), half = (start, more, length) => ({ ...daysFrom(start, length), isHalfDay: true, ...more });
    const holiday = (label, startDate, endDate = startDate, more) => make("holiday", "owner", "holiday." + label, { name: name(label), datePeriod: { startDate, endDate }, occursAnnually: false, ...scope(users.member, users.owner), ...more });
    await holiday("wednesday", "2027-09-08");
    for (const role of two) {
        for (const [label, period] of Object.entries({ "week-around": daysFrom("2027-09-06", 5), alone: daysFrom("2027-09-08"), "first-day": daysFrom("2027-09-08", 2), "last-day": daysFrom("2027-09-07", 2), "half-day": half("2027-09-08", { halfDayPeriod: "FIRST_HALF" }) })) await ask(role, "holiday." + label, days.id, period);
        for (const [label, start, end] of [["hours", "2027-09-08T09:00:00Z", "2027-09-08T12:00:00Z"], ["hours-around", "2027-09-07T09:00:00Z", "2027-09-09T12:00:00Z"]]) await ask(role, "holiday." + label, hours.id, clock(start, end));
        for (const [label, period] of Object.entries({ "first-half": half("2027-09-13", { halfDayPeriod: "FIRST_HALF" }), "second-half": half("2027-09-13", { halfDayPeriod: "SECOND_HALF" }), "period-missing": half("2027-09-13"), "period-unknown": half("2027-09-13", { halfDayPeriod: "ZZ" }),
            "two-days": half("2027-09-13", { halfDayPeriod: "FIRST_HALF" }, 2), "a-whole-day-with-a-period": { ...daysFrom("2027-09-13"), isHalfDay: false, halfDayPeriod: "SECOND_HALF" } })) await ask(role, "half-day." + label, days.id, period);
        for (const [label, start, end] of [["three-days", "2027-09-14T09:00:00Z", "2027-09-16T13:30:00Z"], ["over-midnight", "2027-09-20T20:00:00Z", "2027-09-21T06:00:00Z"], ["over-a-weekend", "2027-09-24T09:00:00Z", "2027-09-27T11:00:00Z"], ["long-day", "2027-09-28T06:00:00Z", "2027-09-28T22:00:00Z"],
            ["two-hours", "2027-09-28T06:00:00Z", "2027-09-28T08:00:00Z"], ["whole-day", "2027-09-28T00:00:00Z", "2027-09-28T23:59:59Z"]]) await ask(role, "hours." + label, hours.id, clock(start, end));
    }

    await ask("owner", "own", days.id, daysFrom("2027-10-11"), true);
    await ask("member", "own", days.id, daysFrom("2027-10-12"), true);
    const group = await make("group", "owner", "group", { name: name("group") });
    await call("owner", "group.member", "POST", "/user-groups/" + group.id + "/users", { body: { userId: users.member } });
    const year = { statuses: ["ALL"], page: 1, pageSize: 200, start: "2027-01-01T00:00:00Z", end: "2027-12-31T23:59:59Z" }, list = (role, label, body) => call(role, "list." + label, "POST", "/time-off/requests", { body });
    for (const role of ALL_ROLES) {
        for (const [label, more] of Object.entries({ everybody: {}, "of-owner": { users: [users.owner] }, "of-both": { users: [users.owner, users.member] }, "of-group": { userGroups: [group.id] }, "of-group-and-owner": { userGroups: [group.id], users: [users.owner] } })) await list(role, label, { ...year, ...more });
        await list(role, "no-body");
    }

    const inPeriod = (label, who, start, end) => call("owner", "in-period." + label + ".of-" + who, "GET", "/holidays/in-period", { query: { "assigned-to": users[who], start, end } });
    await holiday("edge", "2027-10-06");
    for (const who of two) for (const [label, start, end] of [["day-in-utc", "2027-10-06T00:00:00Z", "2027-10-06T23:59:59Z"], ["day-in-belgrade", "2027-10-05T22:00:00Z", "2027-10-06T21:59:59Z"], ["day-after-in-belgrade", "2027-10-06T22:00:00Z", "2027-10-07T21:59:59Z"],
        ["day-before-in-belgrade", "2027-10-04T22:00:00Z", "2027-10-05T21:59:59Z"], ["day-after-in-utc", "2027-10-07T00:00:00Z", "2027-10-07T23:59:59Z"], ["day-before-in-utc", "2027-10-05T00:00:00Z", "2027-10-05T23:59:59Z"]]) await inPeriod(label, who, start, end);
    await holiday("turn-of-the-year", "2027-12-30", "2028-01-02", { occursAnnually: true });
    await call("owner", "holidays", "GET", "/holidays");
    for (const [label, start, end] of [["december-2026", "2026-12-01T00:00:00Z", "2026-12-31T23:59:59Z"], ["january-2027", "2027-01-01T00:00:00Z", "2027-01-31T23:59:59Z"], ["december-2027", "2027-12-01T00:00:00Z", "2027-12-31T23:59:59Z"], ["january-2028", "2028-01-01T00:00:00Z", "2028-01-31T23:59:59Z"],
        ["both-months", "2027-12-01T00:00:00Z", "2028-01-31T23:59:59Z"], ["january-2029", "2029-01-01T00:00:00Z", "2029-01-31T23:59:59Z"]]) await inPeriod(label, "member", start, end);
}

// An approved request belongs to the workspace, so its file gets the form of each field and no text, number or time of it.
const words = new Set(["state", "type", "currency", "startOfWeek", "approvalStatus", "detailedApprovalStatus", "sourceType"]);
function formOfItem(value, key) {
    if (Array.isArray(value)) return value.slice(0, 1).map((item) => formOfItem(item, key));
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, formOfItem(item, name)]));
    if (typeof value === "number") return Math.sign(value);
    if (typeof value !== "string" || value === "" || value === "PT0S" || words.has(key) || /^[0-9a-f]{24}$/.test(value)) return value;
    return /^\d{4}-\d\d-\d\dT/.test(value) ? value.replace(/\d/g, "0") : "redacted";
}

/** Two approved items of the workspace: one with entries and one with expenses. */
async function approvedForm({ call }) {
    const approved = (rows) => [rows.find(({ entries }) => entries.length), rows.find(({ expenses }) => expenses.length)].filter(Boolean).map((item) => formOfItem(item));
    await call("owner", "approved-before", "GET", "/approval-requests", { query: { ...PAGE, status: "APPROVED" }, all: true, keep: approved, more: { existing: true } });
}

/** Whose day decides if a holiday is in a period: callers in three time zones ask for a person in UTC and for one in Belgrade. */
async function holidayDays({ call, make, name, users }) {
    await make("holiday", "owner", "holiday", { name: name("holiday"), datePeriod: { startDate: "2027-10-06", endDate: "2027-10-06" }, occursAnnually: false, ...scope(...Object.values(users)) });
    const periods = { "day-in-utc": ["2027-10-06T00:00:00Z", "2027-10-06T23:59:59Z"], "day-before-in-utc": ["2027-10-05T00:00:00Z", "2027-10-05T23:59:59Z"], "day-after-in-utc": ["2027-10-07T00:00:00Z", "2027-10-07T23:59:59Z"], "day-before-in-belgrade": ["2027-10-04T22:00:00Z", "2027-10-05T21:59:59Z"], "day-after-in-belgrade": ["2027-10-06T22:00:00Z", "2027-10-07T21:59:59Z"],
        "day-before-in-new-york": ["2027-10-05T04:00:00Z", "2027-10-06T03:59:59Z"], "day-after-in-new-york": ["2027-10-07T04:00:00Z", "2027-10-08T03:59:59Z"], "last-second-in-new-york": ["2027-10-07T03:59:58Z", "2027-10-07T03:59:59Z"] };
    for (const role of ALL_ROLES) for (const who of [...new Set([role, "member", "owner"])]) for (const [label, [start, end]] of Object.entries(periods)) {
        await call(role, "in-period." + label + ".of-" + who, "GET", "/holidays/in-period", { query: { "assigned-to": users[who], start, end } });
    }
}

/** Approval requests of the member, each withdrawn or rejected again: what an item holds, the filters of the list, a second type beside the first, and a week after its rejection. */
async function approvalDetails(run) {
    const { call, make, quiet, name, users, roster } = run, { post, update, list } = submissions(run), pending = { ...PAGE, status: "PENDING" }, day = (from, days) => iso(Date.parse(from) + days * DAY * 1000);
    noNotices(roster);
    await approvedForm(run);

    // Neither the admin nor the team manager has a week start in the profile. The refusal names the week.
    for (const role of ["admin", "team_manager"]) {
        await call("owner", "week-start.profile-of-" + role, "GET", "/member-profile/" + users[role], { all: true });
        await post(role, "week-start.resubmit", "/resubmit-entries-for-approval", { periodStart: "2016-11-16T00:00:00Z", period: "WEEKLY", type: "TIMESHEET" });
    }

    const weeks = ["2017-01-09", "2017-01-16", "2017-01-23"].map((from) => from + "T00:00:00Z"), body = (periodStart) => ({ periodStart, period: "WEEKLY" });
    await emptyRange(quiet, weeks[0].slice(0, 10), 21, [users.member]);
    const client = await make("client", "owner", "client", { name: name("client") }), tag = await make("tag", "owner", "tag", { name: name("tag") }), field = await make("field", "owner", "field", { name: name("field"), type: "TXT", entityType: "TIMEENTRY", status: "VISIBLE" });
    const project = await make("project", "owner", "project", { name: name("details"), clientId: client.id, isPublic: true, billable: true, hourlyRate: { amount: 4000, since: "2016-01-01T00:00:00Z" } });
    const task = await make("task", "owner", "task", { name: name("task") }, { tail: "/projects/" + project.id + "/tasks" });
    const plain = await make("category", "owner", "category", { name: name("plain") }), priced = await make("category", "owner", "category.priced", { name: name("priced"), hasUnitPrice: true, priceInCents: 250, unit: "zz-km" });
    const work = (week, days, text, seconds, more) => make("entry", "member", "entry." + text, { ...span(day(week, days).replace("T00:", "T08:"), seconds), projectId: project.id, description: name(text), billable: true, ...more });
    const spent = (week, days, text, amount, category, more) => make("expense", "member", "expense." + text, { amount, date: day(week, days), notes: name(text), userId: users.member, categoryId: category.id, projectId: project.id, billable: true, ...more });
    const report = (label, week) => call("owner", "report." + label, "POST", "/reports/detailed", { body: { ...reportOf(week.slice(0, 10), 7, oneOf(users.member)), detailedFilter: { page: 1, pageSize: 50 } }, all: true });
    const types = (label) => Promise.resolve().then(async () => { for (const type of [undefined, "TIMESHEET", "EXPENSE"]) await list("owner", label + "." + (type ?? "no-type"), { ...pending, ...(type && { types: type }) }); });

    const [first, second, third] = weeks, minute = HOURS / 60;
    await work(first, 1, "forty-minutes", 40 * minute);
    await work(first, 2, "twenty-minutes", 20 * minute, { taskId: task.id, tagIds: [tag.id] });
    await work(first, 3, "with-a-value", HOURS, { customFields: [{ customFieldId: field.id, value: name("value") }] });
    await work(first, 4, "break", 30 * minute, { type: "BREAK", billable: false });
    await spent(first, 1, "priced", 12, priced);
    await spent(first, 2, "receipt", 12.5, plain, { file: { name: "zz-receipt.png", type: "image/png", base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" } });
    const sheet = await post("member", "submit.TIMESHEET", "/TIMESHEET", body(first));
    await types("one-type");
    const costs = await post("member", "submit.EXPENSE", "/EXPENSE", body(first));
    await types("two-types");
    for (const [label, query] of Object.entries({ "types-twice": [["status", "PENDING"], ["types", "TIMESHEET"], ["types", "EXPENSE"]], "types-with-comma": { status: "PENDING", types: "TIMESHEET,EXPENSE" }, "column-only": { status: "PENDING", "sort-column": "ID" }, "order-only": { status: "PENDING", "sort-order": "ASCENDING" },
        "order-unknown": { status: "PENDING", "sort-column": "ID", "sort-order": "ZZ" }, "column-unknown": { status: "PENDING", "sort-column": "ZZ" }, "page-minus-one": { status: "PENDING", page: "-1" } })) await list("owner", label, query);
    for (const role of ["member", "team_manager", "owner"]) await list(role, "types-unknown", { status: "PENDING", types: "ZZ" });
    const both = await post("member", "submit.no-type-beside-both", "", body(first));
    await types("after-no-type");
    await work(first, 4, "after-the-submission", HOURS);
    await types("after-a-new-entry");
    await report("after-a-new-entry", first);
    await post("member", "resubmit", "/resubmit-entries-for-approval", { ...body(first), type: "TIMESHEET" });
    await types("after-the-resubmission");
    await report("after-the-resubmission", first);
    for (const [label, id] of [["TIMESHEET", sheet], ["EXPENSE", costs], ["no-type", both]]) if (id) await update("member", "withdraw." + label, id, { state: "WITHDRAWN_SUBMISSION" });
    await types("after-the-withdrawal");
    await report("after-the-withdrawal", first);

    await work(second, 1, "second", HOURS);
    await spent(second, 1, "second", 20, plain);
    const made = [["no-type", await post("member", "reverse.no-type", "", body(second))]];
    for (const type of ["TIMESHEET", "EXPENSE"]) made.push([type, await post("member", "reverse." + type, "/" + type, body(second))]);
    await types("reverse");
    for (const [label, id] of made) if (id) await update("member", "reverse.withdraw." + label, id, { state: "WITHDRAWN_SUBMISSION" });

    await work(third, 1, "third", HOURS);
    await spent(third, 1, "third", 30, plain);
    const reject = async (label, id) => { if (id) await update("owner", label, id, { state: "REJECTED", note: name("no") }); };
    const refused = await post("member", "rejected.submit", "", body(third));
    await reject("rejected.reject", refused);
    await update("member", "rejected.withdraw", refused, { state: "WITHDRAWN_SUBMISSION" });
    await post("member", "rejected.resubmit", "/resubmit-entries-for-approval", { ...body(third), type: "TIMESHEET" });
    for (const [label, tail] of [["no-type", ""], ["TIMESHEET", "/TIMESHEET"], ["EXPENSE", "/EXPENSE"]]) {
        const id = await post("member", "rejected.again." + label, tail, body(third));
        await types("rejected.again." + label);
        await reject("rejected.again." + label + ".reject", id);
    }
}

/** Time off, second part: requests that touch a weekend, forms of times, half days of people without own hours, an approved request of a past day, and the part of a holiday about automatic entries. */
async function timeOffMore(run) {
    const { call, claim, name, users, roster } = run, policy = policyMaker(run), ask = asker(run);
    noNotices(roster);
    const days = await policy("days", { allowHalfDay: true }), hours = await policy("hours", { timeUnit: "HOURS" });
    for (const role of ["member", "owner"]) {
        for (const [label, period] of Object.entries({ "friday-and-saturday": daysFrom("2027-09-17", 2), saturday: daysFrom("2027-09-18"), "saturday-to-monday": daysFrom("2027-09-18", 3), "sunday-and-monday": daysFrom("2027-09-19", 2) })) await ask(role, "weekend." + label, days.id, period);
        for (const [label, start, end, more] of [["milliseconds", "2027-09-15T09:00:00.000Z", "2027-09-15T11:00:00.000Z"], ["offset", "2027-09-15T09:00:00+02:00", "2027-09-15T11:00:00+02:00"], ["twenty-minutes", "2027-09-15T09:00:00Z", "2027-09-15T09:20:00Z"], ["thirty-minutes", "2027-09-15T09:00:00Z", "2027-09-15T09:30:00Z"],
            ["days-with-times", "2027-09-15T09:00:00Z", "2027-09-15T11:00:00Z", { days: 1 }], ["two-days-with-times", "2027-09-15T09:00:00Z", "2027-09-16T11:00:00Z", { days: 2 }],
            // A request over several days seems to mean the same hours on each day, in the person's time zone. These could prove it wrong.
            ["same-time-next-day", "2027-09-14T09:00:00Z", "2027-09-15T09:00:00Z"], ["two-long-days", "2027-09-14T08:00:00Z", "2027-09-15T21:30:00Z"], ["to-midnight-in-utc", "2027-09-28T20:00:00Z", "2027-09-29T00:00:00Z"], ["over-midnight-in-belgrade", "2027-09-28T20:00:00Z", "2027-09-28T23:00:00Z"], ["over-midnight-in-utc", "2027-09-27T22:30:00Z", "2027-09-28T02:00:00Z"]]) {
            await ask(role, "hours." + label, hours.id, { period: { start, end, ...more } });
        }
    }
    for (const role of ["admin", "team_manager"]) for (const halfDayPeriod of ["FIRST_HALF", "SECOND_HALF"]) await ask(role, "half-day." + halfDayPeriod, days.id, { ...daysFrom("2027-09-13"), isHalfDay: true, halfDayPeriod });

    // An approved request, in a policy that makes no entries: its day has passed, is today, or is still to come.
    for (const [when, day] of [["past", "2018-09-19"], ["today", iso(Date.now()).slice(0, 10)], ["future", "2027-09-22"]]) {
        const path = await ask("member", when + ".request", days.id, daysFrom(day), true);
        if (!path) continue;
        await call("owner", when + ".approve", "PATCH", path, { body: { status: "APPROVED", note: name("yes") } });
        for (const role of ["member", "owner"]) await call(role, when + ".withdraw", "DELETE", path);
    }

    const holiday = { datePeriod: { startDate: "2027-09-08", endDate: "2027-09-08" }, occursAnnually: false, ...scope(users.member) };
    for (const [label, automaticTimeEntryCreation] of [["false", false], ["true", true], ["on-without-project", { enabled: true, defaultEntities: {} }], ["on-with-null", { enabled: true, defaultEntities: { projectId: null, taskId: null } }]]) {
        const { data } = await call("owner", "holiday.automatic-" + label, "POST", "/holidays", { body: { name: name(label), ...holiday, automaticTimeEntryCreation } });
        if (data?.id) claim("holiday", data.id, data.name);
    }
}

/** The report of attendance over two weeks of the member with each kind of day off, and over today with the automatic entry of a holiday. */
async function attendanceDays(run) {
    const { call, make, claim, quiet, until, name, users, roster } = run, policy = policyMaker(run), ask = asker(run), direct = { approve: { requiresApproval: false, specificMembers: false, teamManagers: false, userIds: [] } };
    noNotices(roster);
    const from = "2018-09-10", day = (n) => iso(Date.parse(from) + n * DAY * 1000).slice(0, 10), today = iso(Date.now()).slice(0, 10);
    for (const [start, length] of [[from, 14], [today, 1]]) await emptyRange(quiet, start, length, [users.member]);
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true });
    const days = await policy("days", { allowHalfDay: true, ...direct }), hours = await policy("hours", { timeUnit: "HOURS", ...direct }), decided = await policy("needs-approval");
    const morning = (n) => ({ period: { start: day(n) + "T09:00:00Z", end: day(n) + "T12:00:00Z" } }), work = (n, length) => make("entry", "member", "entry", { ...span(day(n) + "T13:00:00Z", length * HOURS), projectId: project.id, description: name("work"), billable: true });
    const holiday = (label, date, more) => make("holiday", "owner", "holiday." + label, { name: name(label), datePeriod: { startDate: date, endDate: date }, occursAnnually: false, ...scope(users.member), ...more }), entries = { automaticTimeEntryCreation: { enabled: true, defaultEntities: { projectId: project.id, taskId: null } } };
    await ask("member", "monday.whole-day", days.id, daysFrom(day(0)), true);
    await ask("member", "tuesday.half-day", days.id, { ...daysFrom(day(1)), isHalfDay: true, halfDayPeriod: "FIRST_HALF" }, true);
    await ask("member", "wednesday.hours", hours.id, morning(2), true);
    await ask("member", "thursday.whole-day-with-work", days.id, daysFrom(day(3)), true);
    await work(3, 2);
    await ask("member", "friday-to-monday", days.id, daysFrom(day(4), 4), true);
    await holiday("second-tuesday", day(8));
    await holiday("second-wednesday-with-entries", day(9), entries);
    await ask("member", "second-thursday.hours-with-work", hours.id, morning(10), true);
    await work(10, 5);
    await ask("member", "second-friday.undecided", decided.id, daysFrom(day(11)), true);
    const report = (role, label, start, length, more) => call(role, "attendance." + label, "POST", "/reports/attendance", { body: { ...reportOf(start, length, oneOf(users.member)), attendanceFilter: { page: 1, pageSize: 50, ...more } }, all: true });
    for (const [label, more] of Object.entries({ "two-weeks": {}, "has-time-off": { hasTimeOff: true }, "has-no-time-off": { hasTimeOff: false }, "by-user": { groups: ["USER"] }, "by-date": { groups: ["DATE"] } })) await report("owner", label, from, 14, more);
    await report("member", "two-weeks", from, 14);

    // Clockify makes the entry of a holiday only when the holiday is today.
    await holiday("today", today, entries);
    const ours = (list) => list.filter(({ projectId }) => projectId === project.id), tail = "/user/" + users.member + "/time-entries", query = { ...PAGE, start: today + "T00:00:00Z", end: today + "T23:59:59Z" };
    await until("owner", "today.entries", "GET", tail, { query }, (list) => ours(list).length > 0, { sinceMs: Date.now(), forMs: 30_000, everyMs: 1_000 });
    for (const entry of ours((await quiet("owner", "GET", tail, { query })).data)) claim("entry", entry.id);
    await report("owner", "today", today, 1);
}

/** More of the attendance report: days off in another time zone, two kinds of time off on one day, a filter by project, work beside an automatic entry, and an entry at the end of a weekly report. */
async function attendanceMore(run) {
    const { call, make, claim, quiet, until, name, users, roster } = run, policy = policyMaker(run), ask = asker(run), direct = { approve: { requiresApproval: false, specificMembers: false, teamManagers: false, userIds: [] } };
    noNotices(roster);
    const today = iso(Date.now()).slice(0, 10), people = ["owner", "member"];
    for (const [start, length] of [["2018-09-24", 56], [today, 1]]) await emptyRange(quiet, start, length, people.map((role) => users[role]));
    const project = (label) => make("project", "owner", "project." + label, { name: name(label), isPublic: true, billable: true }), first = await project("first"), second = await project("second");
    const days = await policy("days", { allowHalfDay: true, ...direct }), hours = await policy("hours", { timeUnit: "HOURS", ...direct });
    const between = (start, end) => ({ period: { start, end } }), work = (role, start, length, { id } = first) => make("entry", role, "entry", { ...span(start, length * HOURS), projectId: id, description: name("work"), billable: true });
    const holiday = (role, date, more) => make("holiday", "owner", "holiday." + date, { name: name(role + "-" + date), datePeriod: { startDate: date, endDate: date }, occursAnnually: false, ...scope(users[role]), ...more });
    const report = (role, label, kind, body) => call(role, kind + "." + label, "POST", "/reports/" + kind, { body, all: true });
    const attendance = (role, label, start, length, who, filter = {}, more = {}) => report(role, label, "attendance", { ...reportOf(start, length, oneOf(users[who])), ...more, attendanceFilter: { page: 1, pageSize: 50, ...filter } });

    // The same days off for the owner, who lives in Belgrade (two hours before UTC then), and for the member, who lives in UTC
    // like the admin. Who asks for the report may matter, and so may the time zone of the report.
    for (const role of people) {
        await ask(role, "zones.tuesday.whole-day", days.id, daysFrom("2018-10-02"), true);
        await holiday(role, "2018-10-04");
        await work(role, "2018-10-05T22:30:00Z", 1);
        await ask(role, "zones.wednesday.after-midnight-in-belgrade", hours.id, between("2018-10-09T22:00:00Z", "2018-10-09T23:00:00Z"), true);
        await ask(role, "zones.friday.over-midnight-in-belgrade", hours.id, between("2018-10-12T21:30:00Z", "2018-10-12T22:30:00Z"), true);
        for (const by of role === "member" ? ["owner", "admin", "member"] : ["owner", "admin"]) for (const timeZone of ["UTC", "Europe/Belgrade", ...(by === "admin" ? ["America/New_York"] : [])]) {
            await attendance(by, "zones.of-" + role + ".by-" + by + "." + timeZone, "2018-10-01", 14, role, {}, { timeZone });
        }
    }

    // Two hours and one hour in two projects on one day, an hour in the second one on the next day, and a project without time.
    const empty = await project("without-time"), only = (ids, contains = "CONTAINS") => ({ projects: { ids, contains, status: "ALL" } });
    await work("member", "2018-10-30T09:00:00Z", 2);
    await work("member", "2018-10-30T13:00:00Z", 1, second);
    await work("member", "2018-10-31T13:00:00Z", 1, second);
    for (const [label, filter] of Object.entries({ "no-filter": {}, first: only([first.id]), second: only([second.id]), "not-the-first": only([first.id], "DOES_NOT_CONTAIN"), "without-time": only([empty.id]), never: only([UNKNOWN]) })) {
        await attendance("owner", "projects." + label, "2018-10-29", 7, "member", {}, filter);
    }

    await holiday("member", "2018-10-16");
    await ask("member", "monday-to-wednesday", days.id, daysFrom("2018-10-15", 3), true);
    await ask("member", "thursday.half-day", days.id, { ...daysFrom("2018-10-18"), isHalfDay: true, halfDayPeriod: "FIRST_HALF" }, true);
    await ask("member", "thursday.hours", hours.id, between("2018-10-18T13:00:00Z", "2018-10-18T15:00:00Z"), true);
    await ask("member", "friday.nine-hours", hours.id, between("2018-10-19T09:00:00Z", "2018-10-19T18:00:00Z"), true);
    await ask("member", "saturday.hours", hours.id, between("2018-10-20T10:00:00Z", "2018-10-20T12:00:00Z"), true);
    await ask("member", "monday-and-tuesday.half-days", days.id, { ...daysFrom("2018-10-22", 2), isHalfDay: true, halfDayPeriod: "FIRST_HALF" }, true);
    await work("member", "2018-10-24T09:00:00Z", 5);
    for (const [label, filter] of Object.entries({ "two-weeks": {}, "by-user.has-time-off": { groups: ["USER"], hasTimeOff: true }, "by-user.has-no-time-off": { groups: ["USER"], hasTimeOff: false }, "by-date.has-time-off": { groups: ["DATE"], hasTimeOff: true } })) await attendance("owner", label, "2018-10-15", 14, "member", filter);
    await attendance("member", "has-time-off", "2018-10-15", 14, "member", { hasTimeOff: true });

    // The weekly report takes an end at midnight of the eighth day. An entry starts at that moment.
    await work("member", "2018-11-07T09:00:00Z", 2);
    await work("member", "2018-11-12T00:00:00Z", 1);
    const eight = { ...reportOf("2018-11-05", 7, oneOf(users.member)), dateRangeEnd: "2018-11-12T00:00:00.000Z" };
    for (const [kind, filter] of [["weekly", { weeklyFilter: { group: "USER", subgroup: "TIME" } }], ["summary", { summaryFilter: { groups: ["USER", "PROJECT", "TIMEENTRY"] } }], ["detailed", { detailedFilter: { page: 1, pageSize: 50 } }]]) await report("owner", "end-at-midnight", kind, { ...eight, ...filter });

    // Clockify makes the entry of a holiday only when the holiday is today.
    await holiday("member", today, { automaticTimeEntryCreation: { enabled: true, defaultEntities: { projectId: first.id, taskId: null } } });
    const ours = (list) => list.filter(({ projectId }) => projectId === first.id), tail = "/user/" + users.member + "/time-entries", query = { ...PAGE, start: today + "T00:00:00Z", end: today + "T23:59:59Z" };
    await until("owner", "today.entries", "GET", tail, { query }, (list) => ours(list).length > 0, { sinceMs: Date.now(), forMs: 30_000, everyMs: 1_000 });
    for (const entry of ours((await quiet("owner", "GET", tail, { query })).data)) claim("entry", entry.id);
    await work("member", today + "T17:00:00Z", 1);
    await attendance("owner", "today.with-work-after-the-holiday-entry", today, 1, "member");
    await work("member", today + "T07:00:00Z", 1);
    await attendance("owner", "today.with-work-before-and-after", today, 1, "member");
}

/** The time entries that Clockify makes for time off of other kinds than one whole day: several days, half a day, hours, today, a day with work, and a person in another time zone. */
async function automaticDays(run) {
    const { call, make, claim, quiet, until, name, users, roster } = run, policy = policyMaker(run);
    noNotices(roster);
    const date = (days) => iso(Date.now() + days * DAY * 1000).slice(0, 10), HALF = { isHalfDay: true, halfDayPeriod: "FIRST_HALF" };
    for (const [start, length] of [["2018-11-12", 28], [date(-1), 3]]) await emptyRange(quiet, start, length, [users.owner, users.member]);
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true });
    const direct = { approve: { requiresApproval: false, specificMembers: false, teamManagers: false, userIds: [] }, automaticTimeEntryCreation: { enabled: true, defaultEntities: { projectId: project.id, taskId: null } } };
    const days = await policy("days", { allowHalfDay: true, ...direct }), hours = await policy("hours", { timeUnit: "HOURS", ...direct });
    const between = (start, end) => ({ period: { start, end } });
    /** Asks for the time off and reads the entries from the day before it to the day after it, at once and two seconds after the first one came. */
    const off = async (role, label, { id }, timeOffPeriod, by) => {
        const { status, receivedMs } = await call(by ?? role, label, "POST", "/time-off/policies/" + id + (by ? "/users/" + users[role] : "") + "/requests", { body: { note: name(label), timeOffPeriod } });
        if (status >= 300) return;
        const { start, end } = timeOffPeriod.period, edge = (at, days) => iso(Date.parse(at.slice(0, 10)) + days * DAY * 1000).slice(0, 10), tail = "/user/" + users[role] + "/time-entries";
        const query = { ...PAGE, start: edge(start, -1) + "T00:00:00Z", end: edge(end, 1) + "T23:59:59Z" }, ours = (list) => list.filter(({ projectId, type }) => projectId === project.id && type !== "REGULAR");
        await until("owner", label + ".entries", "GET", tail, { query }, (list) => ours(list).length > 0, { sinceMs: receivedMs, forMs: 15_000, everyMs: 500 });
        await pause(2_000);
        const { data } = await call("owner", label + ".entries-later", "GET", tail, { query });
        for (const entry of ours(data)) claim("entry", entry.id);
    };
    await off("member", "friday-to-monday", days, daysFrom("2018-11-16", 4));
    await off("member", "first-half", days, { ...daysFrom("2018-11-21"), ...HALF });
    await off("member", "second-half", days, { ...daysFrom("2018-11-22"), ...HALF, halfDayPeriod: "SECOND_HALF" });
    await off("member", "hours", hours, between("2018-11-23T10:00:00Z", "2018-11-23T12:00:00Z"));
    await make("entry", "member", "entry", { ...span("2018-11-26T08:00:00Z", 2 * HOURS), projectId: project.id, description: name("work"), billable: true });
    await off("member", "day-with-work", days, daysFrom("2018-11-26"));
    await make("holiday", "owner", "holiday", { name: name("holiday"), datePeriod: { startDate: "2018-11-28", endDate: "2018-11-28" }, occursAnnually: false, ...scope(users.member) });
    await off("member", "around-a-holiday", days, daysFrom("2018-11-27", 3));
    await off("member", "two-half-days", days, { ...daysFrom("2018-12-03", 2), ...HALF });
    await off("member", "hours-over-two-days", hours, between("2018-12-05T09:00:00Z", "2018-12-06T11:00:00Z"));
    await off("member", "today", days, daysFrom(date(0)));
    // The owner lives in Belgrade, one hour before UTC on the days in November.
    await off("owner", "owner.day", days, daysFrom("2018-11-21"), "owner");
    await off("owner", "owner.first-half", days, { ...daysFrom("2018-11-22"), ...HALF });
    await off("owner", "owner.hours-after-midnight", hours, between("2018-11-22T23:00:00Z", "2018-11-23T01:00:00Z"));
    await off("owner", "owner.yesterday-to-tomorrow", days, daysFrom(date(-1), 3));

    for (const [label, start, length] of [["weeks", "2018-11-12", 28], ["now", date(-1), 3]]) {
        await call("owner", "detailed." + label, "POST", "/reports/detailed", { body: { ...reportOf(start, length, oneOf(users.owner, users.member)), detailedFilter: { page: 1, pageSize: 50 } }, all: true });
        // The owner has another request for one of the days around today.
        for (const role of label === "now" ? ["member"] : ["member", "owner"]) await call("owner", "attendance." + label + ".of-" + role, "POST", "/reports/attendance", { body: { ...reportOf(start, length, oneOf(users[role])), attendanceFilter: { page: 1, pageSize: 50 } }, all: true });
    }
}

/** A running timer of the member in this week: whether a submission takes it, when the list of requests shows it, and what a stop changes. */
async function runningInRequest(run) {
    const { call, make, claim, quiet, name, users, roster } = run, { post, update, list } = submissions(run), timers = "/user/" + users.member + "/time-entries", again = "/resubmit-entries-for-approval";
    const now = Date.now(), monday = iso(now - (new Date(now).getUTCDay() + 6) % 7 * DAY * 1000).slice(0, 10), every = { ...PAGE, status: "PENDING", types: "TIMESHEET,EXPENSE,TIMESHEET_AND_EXPENSE" };
    noNotices(roster);
    await noTimers(quiet, users);
    await emptyRange(quiet, monday, 7, [users.member]);
    const { data: open } = await quiet("owner", "GET", "/approval-requests", { query: every });
    if (open.some(({ approvalRequest: { owner, dateRange } }) => owner.userId === users.member && Date.parse(dateRange.end) > Date.parse(monday))) throw new Error("the member has a request for this week already");
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true });
    const at = (seconds) => iso(Math.floor(Date.now() / 1000 + seconds) * 1000), week = { periodStart: monday + "T00:00:00Z", period: "WEEKLY" }, pending = (label) => list("owner", label, every);
    const start = async (label, from) => { const { status, data } = await call("member", "start." + label, "POST", timers, { body: { start: from, projectId: project.id, description: name(label), billable: true } }); if (status < 300) claim("entry", data.id); };
    const stop = (label) => call("member", "stop." + label, "PATCH", timers, { body: { end: at(0) } });

    await start("first", at(-600));
    let id = await post("member", "submit.only-a-timer", "/TIMESHEET", week);
    await pending("submit.only-a-timer");
    await make("entry", "member", "entry.ended", { ...span(monday + "T08:00:00Z", HOURS), projectId: project.id, description: name("ended"), billable: true });
    id = await post("member", "submit.with-an-ended-entry", "/TIMESHEET", week) ?? id;
    await pending("submit.with-an-ended-entry");
    await call("owner", "report.while-it-runs", "POST", "/reports/detailed", { body: { ...reportOf(monday, 7, oneOf(users.member)), detailedFilter: { page: 1, pageSize: 50 } }, all: true });
    await stop("first");
    await pending("stop.first");
    id = await post("member", "resubmit.after-the-stop", again, { ...week, type: "TIMESHEET" }) ?? id;
    await pending("resubmit.after-the-stop");
    await start("second", at(0));
    await pending("start.second");
    id = await post("member", "resubmit.while-the-second-runs", again, { ...week, type: "TIMESHEET" }) ?? id;
    await pending("resubmit.while-the-second-runs");
    await pause(1_500);
    await stop("second");
    await pending("stop.second");
    if (id) await update("member", "withdraw", id, { state: "WITHDRAWN_SUBMISSION" });
    await pending("withdraw");
}

/** Copies, lists by ID, invoiced marks and bulk deletions of entries that Clockify made for a day off or a holiday, what the person of the day off may change, and the type in a request. */
async function dayOffWrites(run) {
    const { call, make, claim, quiet, until, name, users, roster } = run, policy = policyMaker(run), start = "2018-12-10", today = iso(Date.now()).slice(0, 10);
    noNotices(roster);
    await emptyRange(quiet, start, 14, [users.owner, users.member, users.team_manager]);
    await emptyRange(quiet, today, 1, [users.member]);
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true }), withEntries = { automaticTimeEntryCreation: { enabled: true, defaultEntities: { projectId: project.id, taskId: null } } };
    const days = await policy("days", { approve: { requiresApproval: false, specificMembers: false, teamManagers: false, userIds: [] }, ...withEntries });
    const of = (role) => "/user/" + users[role] + "/time-entries", ours = (list) => list.filter(({ projectId }) => projectId === project.id);
    /** The entries that Clockify made from `from` on, oldest first. */
    const made = async (role, label, from, length, count, sinceMs, forMs = 15_000) => {
        const query = { ...PAGE, start: from + "T00:00:00Z", end: iso(Date.parse(from) + length * DAY * 1000 - 1_000).slice(0, 19) + "Z" };
        const { data } = await until("owner", label + ".entries", "GET", of(role), { query }, (list) => ours(list).length >= count, { sinceMs, forMs, everyMs: 500 }) ?? {};
        const list = ours(data ?? []).sort((a, b) => a.timeInterval.start < b.timeInterval.start ? -1 : 1);
        for (const entry of list) claim("entry", entry.id);
        return list;
    };
    const read = (label, { id }) => call("owner", label + ".read", "GET", "/time-entries/" + id);
    const copy = async (role, label, { id }) => {
        const { data } = await call(role, label + ".copy.by-" + role, "POST", of("member") + "/" + id + "/duplicate");
        if (data?.id) { claim("entry", data.id); await read(label + ".copy.by-" + role, data); }
    };
    /** What question 99 asks about one entry of the member. */
    const requests = async (label, entry, second) => {
        for (const role of ["owner", "member"]) await copy(role, label, entry);
        for (const role of ["owner", "member"]) await call(role, label + ".by-id", "POST", "/time-entries/batch", { body: { timeEntryIds: [entry.id] } });
        for (const invoiced of [true, false]) { await call("owner", label + ".invoiced-" + invoiced, "PATCH", "/time-entries/invoiced", { body: { timeEntryIds: [entry.id], invoiced } }); await read(label + ".invoiced-" + invoiced, entry); }
        await call("member", label + ".bulk-delete.by-member", "DELETE", of("member"), { query: [["time-entry-ids", entry.id]] });
        await read(label + ".bulk-delete.by-member", entry);
        await call("owner", label + ".bulk-delete.by-owner", "DELETE", of("member"), { query: [["time-entry-ids", (second ?? entry).id]] });
        await read(label + ".bulk-delete.by-owner", second ?? entry);
    };
    const { receivedMs } = await call("member", "day-off.request", "POST", "/time-off/policies/" + days.id + "/requests", { body: { note: name("days"), timeOffPeriod: daysFrom(start, 5) } });
    const off = await made("member", "day-off", start, 7, 5, receivedMs);
    if (off.length >= 2) await requests("day-off", off[0], off[1]);

    // The team manager's own day off.
    const asked = await call("team_manager", "own.request", "POST", "/time-off/policies/" + days.id + "/requests", { body: { note: name("own"), timeOffPeriod: daysFrom(start, 2) } });
    const [first, second] = await made("team_manager", "own", start, 7, 2, asked.receivedMs), span8 = (entry, label) => ({ start: entry.timeInterval.start, end: entry.timeInterval.end, projectId: project.id, description: name(label), billable: true });
    if (first && second) {
        await call("team_manager", "own.update", "PUT", "/time-entries/" + first.id, { body: span8(first, "own-changed") });
        await read("own.update", first);
        await call("team_manager", "own.bulk-update", "PUT", of("team_manager"), { body: [{ id: first.id, ...span8(first, "own-changed-in-a-list") }] });
        await read("own.bulk-update", first);
        await call("team_manager", "own.delete", "DELETE", "/time-entries/" + first.id);
        await read("own.delete", first);
        await call("team_manager", "own.bulk-delete", "DELETE", of("team_manager"), { query: [["time-entry-ids", second.id]] });
        await read("own.bulk-delete", second);
    }

    // The type of an entry in a request.
    let hour = 0;
    for (const role of ["owner", "member"]) {
        const body = (label) => ({ ...span("2018-12-19T" + String(hour++).padStart(2, "0") + ":00:00Z", HOURS / 2), projectId: project.id, description: name(label), billable: true });
        for (const type of ["TIME_OFF", "HOLIDAY"]) {
            const { data } = await call(role, "type.create." + type, "POST", "/time-entries", { body: { ...body(type), type } });
            if (data?.id) { claim("entry", data.id); await read("type.create." + type, data); }
            const plain = await make("entry", role, "type.plain", body("plain"));
            await call(role, "type.update." + type, "PUT", "/time-entries/" + plain.id, { body: { ...body("changed"), type } });
            await read("type.update." + type, plain);
        }
    }

    // A holiday of today for the member alone.
    const since = Date.now();
    await make("holiday", "owner", "holiday", { name: name("holiday"), datePeriod: { startDate: today, endDate: today }, occursAnnually: false, ...scope(users.member), ...withEntries });
    const [festive] = await made("member", "holiday", today, 1, 1, since, 60_000);
    if (festive) await requests("holiday", festive);
}

/** Whole replies for the roles below the owner: submissions and resubmissions, changed records, the detailed report, the managers, and a decision by a person that a policy names. */
async function otherRoles(run) {
    const { call, make, quiet, until, name, users, roster } = run, { post, update } = submissions(run), policy = policyMaker(run), ask = asker(run), start = "2017-09-04";
    noNotices(roster);
    await emptyRange(quiet, start, 14, Object.values(users));
    const client = await make("client", "owner", "client", { name: name("client") }), project = await make("project", "owner", "project", { name: name("project"), clientId: client.id, isPublic: true, billable: true });
    const task = await make("task", "owner", "task", { name: name("task") }, { tail: "/projects/" + project.id + "/tasks" }), tag = await make("tag", "owner", "tag", { name: name("tag") });
    for (const role of ALL_ROLES) {
        // The owner's week starts on Wednesday, in Belgrade; the others' on Monday, in UTC.
        const periodStart = role === "owner" ? "2017-09-05T22:00:00Z" : start + "T00:00:00Z", body = { periodStart, period: "WEEKLY" };
        const work = (label, from) => make("entry", role, label, { ...span(from, HOURS), projectId: project.id, taskId: task.id, tagIds: [tag.id], description: name(label), billable: true });
        await work("first", "2017-09-07T08:00:00Z");
        const id = await post(role, "submit", "/TIMESHEET", body);
        await work("second", "2017-09-07T10:00:00Z");
        await post(role, "resubmit", "/resubmit-entries-for-approval", { ...body, type: "TIMESHEET" });
        await call(role, "detailed", "POST", "/reports/detailed", { body: { ...reportOf(start, 7, oneOf(users[role])), detailedFilter: { page: 1, pageSize: 50 } }, all: true });
        if (id) await update(role, "withdraw", id, { state: "WITHDRAWN_SUBMISSION" });
    }
    const people = roster.map(({ id }) => id).filter((id) => !Object.values(users).includes(id));
    for (const [i, id] of people.entries()) await call("admin", "managers.of-person-" + (i + 1), "GET", "/users/" + id + "/managers", { query: PAGE, all: true });

    // Clockify leaves a record out of the updated and the deleted list when the range also holds its creation.
    await pause(2_500);
    const from = nowPlus(0), changes = (label, kind, id) => until("admin", label, "GET", "/entities/" + kind, { query: () => ({ type: "TAGS", start: from, end: nowPlus(60_000), limit: "200" }) }, (list) => list.some((item) => JSON.stringify(item).includes(id)), { sinceMs: Date.now() });
    await pause(1_500);
    await call("admin", "tag.update", "PUT", "/tags/" + tag.id, { body: { name: name("tag-b") } });
    await changes("changes.updated", "updated", tag.id);

    // The policy names who decides.
    for (const [decider, asking] of [["team_manager", "member"], ["member", "team_manager"]]) {
        const named = await policy("decided-by-" + decider, { approve: { requiresApproval: true, specificMembers: true, teamManagers: false, userIds: [users[decider]] } });
        for (const [i, status] of ["APPROVED", "REJECTED"].entries()) {
            const path = await ask(asking, decider + ".request-" + status, named.id, daysFrom("2027-10-1" + (i * 2 + 1)), true);
            if (!path) continue;
            if (i === 0) await call(asking, decider + ".decision-of-the-asker", "PATCH", path, { body: { status, note: name("own") } });
            await call(decider, decider + "." + status, "PATCH", path, { body: { status, note: name(status) } });
            await call("owner", decider + "." + status + ".list", "POST", "/time-off/requests", { body: { page: 1, pageSize: 50, statuses: ["ALL"], users: [users[asking]], start: "2027-10-01T00:00:00Z", end: "2027-10-31T23:59:59Z" } });
        }
    }
}

/** The unit of a policy: an update that leaves it out, or sends null, the other one or an unknown one, for a policy in hours and one in days; and a creation with a unit that is none. */
async function policyWrites(run) {
    const { call, claim, name, users } = run, policy = policyMaker(run), at = "/time-off/policies";
    const body = (label, more) => ({ name: name(label), allowHalfDay: false, allowNegativeBalance: true, approve: { requiresApproval: true, specificMembers: false, teamManagers: false, userIds: [] }, ...scope(users.member, users.owner), ...more });
    for (const [unit, other] of [["HOURS", "DAYS"], ["DAYS", "HOURS"]]) {
        const { id } = await policy(unit, { timeUnit: unit }), label = unit.toLowerCase();
        for (const [form, more] of Object.entries({ missing: {}, null: { timeUnit: null }, other: { timeUnit: other }, same: { timeUnit: unit }, unknown: { timeUnit: "ZZ" } })) {
            await call("owner", [label, form].join("."), "PUT", at + "/" + id, { body: body(label + "-" + form, more) });
            await call("owner", [label, form, "after"].join("."), "GET", at + "/" + id);
        }
    }
    await call("owner", "list", "GET", at, { query: PAGE });
    for (const [form, timeUnit] of [["null", null], ["empty", ""], ["small-letters", "hours"], ["unknown", "ZZ"]]) {
        const { data } = await call("owner", "create." + form, "POST", at, { body: body("create-" + form, { timeUnit }) });
        if (data?.id) claim("policy", data.id, data.name);
    }
}

/**
 * Which forms of `periodStart` and `period` a submission takes. The member's weeks have no record, so Clockify refuses a form that it can
 * read too: "No time or expenses in this period." If a form makes a request all the same, it is withdrawn at once and the topic ends.
 * With `person`, somebody else submits for the member.
 */
async function submissionForms(run, { by = "member", person = "" } = {}) {
    const { quiet, users, roster } = run, monday = "2017-03-06T00:00:00Z";
    let reply;
    const { post, update, list } = submissions({ ...run, call: async (...request) => (reply = await run.call(...request)) });
    noNotices(roster);
    // A form without a start could mean the current week, so that one has to be empty too.
    for (const [from, days] of [["2017-02-01", 70], [nowPlus(-10 * 24 * HOURS * 1000).slice(0, 10), 20]]) await emptyRange(quiet, from, days, [users.member]);
    const refused = async (label, tail, body) => {
        const id = await post(by, label, person + tail, body, "member");
        if (reply.status >= 300) return true;
        if (id) await update("member", "withdraw", id, { state: "WITHDRAWN_SUBMISSION" });
        await list("owner", "after-withdrawal", { ...PAGE, status: "PENDING" });
        return false;
    };
    const starts = [monday, "2017-03-06T00:00:00.000Z", "2017-03-06T00:00:00+01:00", "2017-03-05T23:30:00-03:00", "2017-03-08T12:00:00.000Z", "2017-03-06T00:00:00", "2017-02-30T00:00:00Z", "2017-03-06", "zz", "", null, undefined];
    for (const tail of ["", "/TIMESHEET", "/EXPENSE"]) {
        const type = tail.slice(1) || "no-type", named = (field, value) => [type, field, value === "" ? "empty" : String(value)].join(".");
        for (const periodStart of starts) if (!(await refused(named("start", periodStart), tail, { periodStart, period: "WEEKLY" }))) return;
        for (const period of ["weekly", "ZZ", "MONTHLY", "SEMI_MONTHLY", "", null, undefined]) if (!(await refused(named("period", period), tail, { periodStart: monday, period }))) return;
        if (!(await refused(type + ".no-fields", tail, {}))) return;
    }
}

/** When Clockify makes the automatic entry of time off that begins later today: at its start, or at the next full hour. It has to start about five minutes before a full hour. */
async function automaticNow(run) {
    const { call, make, claim, quiet, until, name, users, roster } = run, policy = policyMaker(run), hour = HOURS * 1000, minute = hour / 60, next = Math.ceil(Date.now() / hour) * hour, at = (minutes) => iso(next + minutes * minute), today = at(0).slice(0, 10);
    noNotices(roster);
    if (next - Date.now() > 7 * minute || next - Date.now() < 4 * minute || at(-120).slice(0, 10) !== today) throw new Error("this topic starts about five minutes before a full hour of the day");
    await emptyRange(quiet, today, 1, [users.member, users.team_manager, users.admin]);
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true });
    const { id } = await policy("hours", { timeUnit: "HOURS", approve: { requiresApproval: false, specificMembers: false, teamManagers: false, userIds: [] }, automaticTimeEntryCreation: { enabled: true, defaultEntities: { projectId: project.id, taskId: null } } });
    const ours = (list) => list.filter(({ projectId }) => projectId === project.id), of = (role) => ["/user/" + users[role] + "/time-entries", { query: { ...PAGE, start: today + "T00:00:00Z", end: today + "T23:59:59Z" } }], sent = {};
    const ask = async (role, label, from, to) => { sent[label] = (await call(role, label, "POST", "/time-off/policies/" + id + "/requests", { body: { note: name(label), timeOffPeriod: { period: { start: at(from), end: at(to) } } } })).receivedMs; };
    /** Reads the entries of today until there are `count` of them. The ID of an entry says when it was made. */
    const appear = async (role, label, count, forMs, everyMs) => {
        const [tail, options] = of(role);
        await until("owner", label + ".entries", "GET", tail, options, (list) => ours(list).length >= count, { sinceMs: sent[label], forMs, everyMs });
        for (const entry of ours((await quiet("owner", "GET", tail, options)).data)) {
            claim("entry", entry.id);
            console.log("   " + label + ": an entry from " + entry.timeInterval.start + " was made at " + new Date(parseInt(entry.id.slice(0, 8), 16) * 1000).toISOString());
        }
    };
    await ask("member", "passed", -120, -60);
    await appear("member", "passed", 1, 5_000, 1_000);
    await ask("member", "begun", -30, 30);
    await appear("member", "begun", 2, 5_000, 1_000);
    await ask("team_manager", "before-the-hour", -3, 57);
    await ask("admin", "at-the-hour", 0, 60);
    for (const [role, label] of [["team_manager", "before-the-hour"], ["admin", "at-the-hour"]]) await call("owner", label + ".at-once", "GET", ...of(role));
    for (const [role, label] of [["team_manager", "before-the-hour"], ["admin", "at-the-hour"]]) await appear(role, label, 1, next + 5 * minute - sent[label], 7_000);
}

/**
 * When Clockify makes the automatic entry of time off for the next day. It has to start about five minutes before midnight UTC, the zone of three of the people:
 * one takes the whole day, one the hour after midnight, and one an hour that begins today and ends tomorrow.
 */
async function automaticTomorrow(run) {
    const { call, make, claim, quiet, name, users, roster } = run, policy = policyMaker(run), hour = HOURS * 1000, minute = hour / 60, next = Math.ceil(Date.now() / hour) * hour, at = (minutes) => iso(next + minutes * minute);
    const today = at(-60).slice(0, 10), tomorrow = at(0).slice(0, 10), cases = { member: "whole-day", team_manager: "first-hour", admin: "over-midnight" }, people = Object.keys(cases);
    noNotices(roster);
    if (today === tomorrow || next - Date.now() > 7 * minute || next - Date.now() < 3 * minute) throw new Error("this topic starts about five minutes before midnight UTC");
    if (people.some((role) => !["UTC", "Etc/UTC"].includes(roster.find(({ id }) => id === users[role]).settings.timeZone))) throw new Error("one of the three people does not live in UTC");
    await emptyRange(quiet, today, 2, people.map((role) => users[role]));
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true });
    const direct = { approve: { requiresApproval: false, specificMembers: false, teamManagers: false, userIds: [] }, automaticTimeEntryCreation: { enabled: true, defaultEntities: { projectId: project.id, taskId: null } } };
    const days = await policy("days", direct), hours = await policy("hours", { timeUnit: "HOURS", ...direct });
    const ask = (role, { id }, timeOffPeriod) => call(role, cases[role], "POST", "/time-off/policies/" + id + "/requests", { body: { note: name(cases[role]), timeOffPeriod } });
    const seen = new Set();
    const look = async (when) => {
        for (const role of people) {
            const { data } = await call("owner", cases[role] + "." + when, "GET", "/user/" + users[role] + "/time-entries", { query: { ...PAGE, start: today + "T00:00:00Z", end: tomorrow + "T23:59:59Z" } });
            for (const { id, projectId } of data) if (projectId === project.id && !seen.has(id)) claim("entry", id), seen.add(id);
        }
    };
    await ask("member", days, daysFrom(tomorrow));
    await ask("team_manager", hours, { period: { start: at(0), end: at(60) } });
    await ask("admin", hours, { period: { start: at(-30), end: at(30) } });
    await look("at-once");
    for (const [when, seconds] of [["before-midnight", -10], ["after-midnight", 10], ["later", 90]]) {
        await pause(next + seconds * 1000 - Date.now());
        await look(when);
    }
}

const again = "/resubmit-entries-for-approval";
/** What the topics about pending requests of the member share. The weeks start on the Monday `first`, and the member has no record and no request in them. */
async function pendingWeeks(run, first, count) {
    const { call, make, quiet, name, users, roster } = run, { post, update, list } = submissions(run), day = (from, days) => iso(Date.parse(from) + days * DAY * 1000).slice(0, 10);
    noNotices(roster);
    await emptyRange(quiet, first, 7 * count, [users.member]);
    const { data: requests } = await quiet("owner", "GET", "/approval-requests", { query: { ...PAGE, types: "TIMESHEET,EXPENSE,TIMESHEET_AND_EXPENSE" } });
    if (requests.some(({ approvalRequest: { dateRange, owner } }) => owner.userId === users.member && dateRange.end > first && dateRange.start < day(first, 7 * count))) throw new Error("a week already holds a request");
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true }), category = await make("category", "owner", "category", { name: name("category") });
    const entryOf = (label, date) => ({ ...span(date + "T08:00:00Z", HOURS), projectId: project.id, description: name(label), billable: true });
    const expenseOf = (label, date, amount = 10) => ({ amount, date: date + "T00:00:00Z", notes: name(label), userId: users.member, categoryId: category.id, projectId: project.id, billable: true });
    return {
        post, list, day, entryOf, expenseOf, project,
        weeks: Array.from({ length: count }, (_, i) => day(first, 7 * i)),
        body: (from, type) => ({ periodStart: from + "T00:00:00Z", period: "WEEKLY", ...(type && { type }) }),
        work: (label, date) => make("entry", "member", "entry." + label, entryOf(label, date)),
        spent: (label, date, amount) => make("expense", "member", "expense." + label, expenseOf(label, date, amount)),
        pending: (label) => list("owner", label, { ...PAGE, status: "PENDING", types: "TIMESHEET,EXPENSE,TIMESHEET_AND_EXPENSE" }),
        withdraw: (label, id) => id && update("member", label + ".withdraw", id, { state: "WITHDRAWN_SUBMISSION" }),
        /** The approval columns of the member's entries and expenses. */
        async report(label, from, days = 7) {
            const range = reportOf(from, days, oneOf(users.member));
            await call("owner", label + ".detailed", "POST", "/reports/detailed", { body: { ...range, detailedFilter: { page: 1, pageSize: 50 } }, all: true });
            await call("owner", label + ".expenses", "POST", "/reports/expenses/detailed", { body: { ...range, page: 1, pageSize: 50 }, all: true });
        },
    };
}

/**
 * The week of a submission whose start is a Saturday in one zone and a Sunday in the other: a Sunday counts to the next week. Then the
 * message for an unknown type, several times for each form, in a week without records: Clockify has two messages for it.
 */
async function submissionEdges(run) {
    const { post, weeks, day, body, work, pending, withdraw } = await pendingWeeks(run, "2017-12-04", 3), [first, second, empty] = weeks;
    for (const [label, from] of [["first-week", first], ["second-week", second]]) await work(label, day(from, 1));
    for (const [label, periodStart] of [["sunday-in-its-zone", day(first, 6) + "T00:30:00+01:00"], ["sunday-in-utc", day(first, 5) + "T23:30:00-03:00"]]) {
        const id = await post("member", "zone." + label, "", { periodStart, period: "WEEKLY" });
        await pending("zone." + label);
        await withdraw("zone." + label, id);
    }
    for (let round = 0; round < 8; round++) {
        for (const [label, role, tail] of [["submit", "member", ""], ["resubmit", "member", again], ["resubmit-for-member", "owner", "/users/" + run.users.member + again]]) await post(role, "type-unknown." + label, tail, body(empty, "ZZ"), "member");
    }
}

/** Which of two wrong values a submission names: eight rounds for each pair, in a week without records, because one request alone can show a message by chance. */
async function twoWrongValues(run) {
    const { post, weeks: [empty], body } = await pendingWeeks(run, "2017-12-25", 1), type = { type: "ZZ" }, period = { period: "ZZ" }, start = { periodStart: "zz" };
    for (let round = 0; round < 8; round++) {
        for (const [label, values] of [["type-and-period", { ...type, ...period }], ["type-and-start", { ...type, ...start }], ["type-and-monthly", { ...type, period: "MONTHLY" }], ["period-and-start", { ...period, ...start }]]) {
            for (const [form, tail] of [["submit", ""], ["resubmit", again]]) await post("member", label + "." + form, tail, { ...body(empty, tail && "TIMESHEET"), ...values }, "member");
        }
    }
}

/**
 * Runs one week in which a request waits and more is submitted. The week gets the records `before`, then the `first` submission. Each step adds records
 * and submits again, and the list follows every submission. A submission is [role, the path after the base, the type in the body]. All of them are withdrawn.
 */
const weekRunner = ({ call }, { post, day, body, work, spent, pending, withdraw, report }) => async (week, label, before, first, steps, { reads = false } = {}) => {
    const kinds = { entry: [work, "/time-entries/"], expense: [spent, "/expenses/"] }, ids = new Set();
    const submit = async (name, [role, tail, type]) => {
        ids.add(await post(role, label + name, tail, body(week, type), "member"));
        await pending(label + name);
    };
    for (const kind of before) await kinds[kind][0]("first", day(week, 1));
    await submit(".submit", first);
    for (const [i, [added, again]] of steps.entries()) {
        const made = [];
        for (const kind of added) made.push([kind, await kinds[kind][0]("new", day(week, 2 + i))]);
        await submit(".submit-again" + (i ? "-" + (i + 1) : ""), again);
        if (reads) for (const [kind, { id }] of made) await call("member", label + ".new-record", "GET", kinds[kind][1] + id);
    }
    await report(label, week);
    for (const id of ids) await withdraw(label, id);
};

/**
 * A request waits, then the week gets one new record, and one kind of records is submitted again. The type stands in the body or in the path, and the
 * member or the owner submits. Each case has a week of its own. The list, the new record and the reports tell what became of the request and the record.
 */
async function pendingOneType(run) {
    const shared = await pendingWeeks(run, "2018-04-30", 10), week = weekRunner(run, shared), of = "/users/" + run.users.member;
    const both = ["entry", "expense"], everything = ["owner", of + "/TIMESHEET_AND_EXPENSE"], timesheet = ["member", "/TIMESHEET"], expense = ["member", "/EXPENSE"];
    for (const [i, [label, before, first, added, again]] of [
        ["timesheet.new-entry.body", ["entry"], timesheet, "entry", ["owner", of, "TIMESHEET"]],
        ["everything.new-expense.path", both, everything, "expense", expense],
        ["everything.new-entry.path", both, everything, "entry", timesheet],
        ["expense.new-expense.body", ["expense"], expense, "expense", ["owner", of, "EXPENSE"]],
        ["everything.new-expense.path-by-owner", both, everything, "expense", ["owner", of + "/EXPENSE"]],
        ["everything.new-entry.body", both, everything, "entry", ["owner", of, "TIMESHEET"]],
        ["no-type.new-expense.path", both, ["member", ""], "expense", expense],
        // The submitted kind is not the kind of the new record.
        ["everything.new-entry.other-kind", both, everything, "entry", expense],
        ["timesheet.new-expense.other-kind", ["entry"], timesheet, "expense", timesheet],
        ["expense.new-entry.other-kind", ["expense"], expense, "entry", ["owner", of, "EXPENSE"]],
    ].entries()) await week(shared.weeks[i], label, before, first, [[[added], again]], { reads: true });
}

/** More second submissions of a week whose request waits: the forms that the other topics leave out, some with nothing new and some with two in a row. */
async function submittedAgain(run) {
    const shared = await pendingWeeks(run, "2018-07-09", 14), week = weekRunner(run, shared), of = "/users/" + run.users.member;
    const both = ["entry", "expense"], none = [], entry = ["entry"], expense = ["expense"];
    const own = (type) => ["member", "", type], ownPath = (type) => ["member", "/" + type], forMember = (type) => ["owner", of, type], forMemberPath = (type) => ["owner", of + "/" + type];
    for (const [i, [label, before, first, ...steps]] of [
        ["own-timesheet.nothing-new.own-body", entry, ownPath("TIMESHEET"), [none, own("TIMESHEET")]],
        ["own-timesheet.new-entry.own-body", entry, ownPath("TIMESHEET"), [entry, own("TIMESHEET")]],
        ["own.new-both.own-body", both, own(), [both, own("TIMESHEET")], [none, own("EXPENSE")]],
        ["own-expense.new-expense.own-path", expense, ownPath("EXPENSE"), [expense, ownPath("EXPENSE")]],
        ["by-owner.new-both.by-owner", both, forMember(), [both, forMember()]],
        ["own-timesheet.new-entry.by-owner", entry, ownPath("TIMESHEET"), [entry, forMember()]],
        ["own-expense.nothing-new.by-owner", both, ownPath("EXPENSE"), [none, forMember()]],
        ["by-owner-everything.new-both.by-owner-path", both, forMemberPath("TIMESHEET_AND_EXPENSE"), [both, forMemberPath("TIMESHEET_AND_EXPENSE")]],
        ["by-owner-timesheet.new-entry.by-owner-path", entry, forMemberPath("TIMESHEET"), [entry, forMemberPath("TIMESHEET")]],
        ["by-owner-expense.nothing-new-then-expense.by-owner-path", expense, forMemberPath("EXPENSE"), [none, forMemberPath("EXPENSE")], [expense, forMemberPath("EXPENSE")]],
        ["own.new-both.by-owner-body", both, own(), [both, forMember("TIMESHEET")], [none, forMember("EXPENSE")]],
        ["own-timesheet.new-expense.by-owner-body", entry, ownPath("TIMESHEET"), [expense, forMember("TIMESHEET")]],
        // The operation that submits again by its name.
        ["own.new-both.resubmit-by-owner", both, own(), [both, ["owner", of + again, "TIMESHEET"]], [none, ["owner", of + again, "EXPENSE"]]],
        ["own-expense.new-expense.resubmit", expense, ownPath("EXPENSE"), [expense, ["member", again, "EXPENSE"]]],
    ].entries()) await week(shared.weeks[i], label, before, first, steps);
}

/**
 * Submissions of a week whose request waits, most of them with nothing new. The first two weeks hold a record of the other kind, which the owner's call
 * without a type takes into the request. The reports are read before and after the request is withdrawn, and in the second week the entry is updated between.
 */
async function submittedUnchanged(run) {
    const shared = await pendingWeeks(run, "2018-10-22", 8), week = weekRunner(run, shared), of = "/users/" + run.users.member;
    const { post, day, body, work, spent, entryOf, pending, withdraw, report } = shared, [first, second, ...others] = shared.weeks;
    const own = (type) => ["member", "", type], ownPath = (type) => ["member", "/" + type], forMember = (type) => ["owner", of, type], forMemberPath = (type) => ["owner", of + "/" + type], resubmit = (type) => ["owner", of + again, type];
    for (const [label, from, type] of [["timesheet-holds-an-expense", first, "TIMESHEET"], ["expense-holds-an-entry", second, "EXPENSE"]]) {
        const { id: entry } = await work("first", day(from, 1));
        await spent("first", day(from, 1));
        const ids = new Set();
        for (const [name, role, tail] of [["submit", "member", "/" + type], ["submit-again", "owner", of]]) {
            ids.add(await post(role, label + "." + name, tail, body(from), "member"));
            await pending(label + "." + name);
        }
        await report(label, from);
        if (type === "EXPENSE") {
            await run.call("member", label + ".update", "PUT", "/time-entries/" + entry, { body: entryOf("changed", day(from, 1)) });
            await pending(label + ".update");
        }
        for (const id of ids) await withdraw(label, id);
        await report(label + ".withdrawn", from);
    }
    const both = ["entry", "expense"], none = [], entry = ["entry"], expense = ["expense"], everything = forMemberPath("TIMESHEET_AND_EXPENSE");
    for (const [i, [label, before, submitted, ...steps]] of [
        ["own.nothing-new", both, own(), [none, own("TIMESHEET")], [none, forMember("TIMESHEET")], [none, forMember("EXPENSE")], [none, forMemberPath("TIMESHEET")], [none, forMemberPath("EXPENSE")], [none, everything], [none, forMember()], [none, resubmit("EXPENSE")]],
        ["own-timesheet.nothing-new", entry, ownPath("TIMESHEET"), [none, forMember()], [none, resubmit("EXPENSE")], [none, own()]],
        ["own-expense.nothing-new", expense, ownPath("EXPENSE"), [none, ownPath("EXPENSE")], [none, own("EXPENSE")], [none, forMember()], [none, resubmit("EXPENSE")], [none, resubmit("TIMESHEET")], [none, own()]],
        ["own-timesheet.everything-by-owner", entry, ownPath("TIMESHEET"), [none, everything], [both, everything]],
        ["own-expense.everything-by-owner", expense, ownPath("EXPENSE"), [none, everything], [both, everything]],
        ["own.new-both.own-expense-body", both, own(), [both, own("EXPENSE")]],
    ].entries()) await week(others[i], label, before, submitted, steps);
}

/** A new rate of the project while the entry waits in a request: the entry, the amounts of the request and the report, first without and then with a moment from which the rate holds. */
async function ratesWhilePending(run) {
    const { call, name } = run, { post, weeks: [week], day, body, work, pending, withdraw, report, project } = await pendingWeeks(run, "2018-10-15", 1);
    const { id: entry } = await work("first", day(week, 1)), id = await post("member", "submit", "/TIMESHEET", body(week), "member");
    const read = async (label) => {
        await call("owner", label + ".get", "GET", "/time-entries/" + entry);
        await pending(label);
        await report(label, week);
    };
    await read("no-rate");
    const change = (label, hourly, cost, more) => call("owner", label + ".change", "PUT", "/projects/" + project.id, { body: { name: name("project"), isPublic: true, billable: true, hourlyRate: { amount: hourly, ...more }, costRate: { amount: cost, ...more } } });
    await change("new-rate", 1000, 600);
    await read("new-rate");
    await change("new-rate-since", 1100, 650, { since: week + "T00:00:00Z" });
    await read("new-rate-since");
    await withdraw("withdrawn", id);
    await read("withdrawn");
}

/** Which types the body of a submission may name, in a week without records: a type that Clockify takes gets the refusal of the empty week. */
async function typeInBody(run) {
    const { post, weeks: [empty], body } = await pendingWeeks(run, "2018-01-08", 1), types = { timesheet: "TIMESHEET", expense: "EXPENSE", everything: "TIMESHEET_AND_EXPENSE", "small-letters": "timesheet", empty: "", null: null, unknown: "ZZ" };
    for (let round = 0; round < 3; round++) {
        for (const [role, form, tail] of [["member", "own", ""], ["owner", "for-member", "/users/" + run.users.member]]) {
            for (const [label, type] of Object.entries(types)) await post(role, form + "." + label, tail, { ...body(empty), type }, "member");
        }
    }
}

/** Pending requests of the member whose last record goes, that are submitted again with more records, and whose records move to another week. */
async function movedRecords(run) {
    const { call, users } = run, { post, weeks, day, body, entryOf, work, spent, pending, withdraw, report } = await pendingWeeks(run, "2017-07-03", 6);
    const remove = async (label, kind, { id }) => { await call("member", label, "DELETE", (kind === "entry" ? "/time-entries/" : "/expenses/") + id); await pending(label); };

    // The last record of a request is deleted.
    const single = await work("single", day(weeks[0], 1));
    let id = await post("member", "entry-only.submit", "/TIMESHEET", body(weeks[0]));
    await remove("entry-only.delete", "entry", single);
    await withdraw("entry-only", id);
    for (const [label, from, order] of [["entry-first", weeks[1], ["entry", "expense"]], ["expense-first", weeks[2], ["expense", "entry"]]]) {
        const both = { entry: await work(label, day(from, 1)), expense: await spent(label, day(from, 1)) };
        id = await post("member", label + ".submit", "", body(from));
        await pending(label + ".submit");
        for (const kind of order) await remove(label + ".delete-" + kind, kind, both[kind]);
        await withdraw(label, id);
    }

    // More records after the submission: Wednesday first, then two more entries and two more expenses in another order.
    const from = weeks[3];
    await work("wednesday", day(from, 2));
    await spent("wednesday", day(from, 2));
    id = await post("member", "more.submit", "", body(from));
    await work("monday", day(from, 0));
    await work("friday", day(from, 4));
    await spent("friday", day(from, 4), 20);
    await spent("monday", day(from, 0), 30);
    await pending("more.before");
    id = await post("member", "more.submit-again", "", body(from)) ?? id;
    await pending("more.submit-again");
    for (const type of ["TIMESHEET", "EXPENSE"]) {
        id = await post("member", "more.resubmit." + type, again, body(from, type)) ?? id;
        await pending("more.resubmit." + type);
    }
    await report("more", from);
    await withdraw("more", id);

    // An entry leaves the submitted week, and one of the next week comes into it.
    const [submitted, next] = [weeks[4], weeks[5]], stays = await work("stays", day(submitted, 1)), leaves = await work("leaves", day(submitted, 3)), comes = await work("comes", day(next, 1));
    await work("next", day(next, 3));
    id = await post("member", "moves.submit", "/TIMESHEET", body(submitted));
    await call("member", "moves.leave", "PUT", "/time-entries/" + leaves.id, { body: entryOf("leaves", day(next, 2)) });
    await pending("moves.leave");
    await call("member", "moves.come", "PUT", "/time-entries/" + comes.id, { body: entryOf("comes", day(submitted, 2)) });
    await pending("moves.come");
    const second = await post("member", "moves.submit-the-next-week", "/TIMESHEET", body(next));
    await pending("moves.submit-the-next-week");
    id = await post("member", "moves.resubmit", again, body(submitted, "TIMESHEET")) ?? id;
    await pending("moves.resubmit");
    await call("owner", "moves.detailed", "POST", "/reports/detailed", { body: { ...reportOf(submitted, 14, oneOf(users.member)), detailedFilter: { page: 1, pageSize: 50 } }, all: true });
    await call("owner", "moves.stays", "GET", "/time-entries/" + stays.id);
    await withdraw("moves.next", second);
    await withdraw("moves", id);
}

/**
 * Pending requests of the member, each in a week of its own: more records in no order of their days, records that get another day, the last record
 * that leaves, and submissions of another type. Then values that Clockify refuses, in a week without records. The member withdraws each request.
 */
async function pendingRecords(run) {
    const { call, users } = run, { post, list, weeks, day, body, entryOf, expenseOf, work, spent, pending, withdraw, report } = await pendingWeeks(run, "2017-08-14", 16);
    const member = "/users/" + users.member, submit = (label, from, tail = "", role = "member") => post(role, label, tail, body(from), "member");
    const moveEntry = (label, { id }, text, date) => call("member", label, "PUT", "/time-entries/" + id, { body: entryOf(text, date) });
    const moveExpense = (label, { id }, text, date) => call("member", label, "PUT", "/expenses/" + id, { body: { ...expenseOf(text, date), changeFields: "DATE" } });
    let from = weeks[0], id, other;

    // Which order have records that come after the submission? They are made on Tuesday, Friday and Monday. The report shows their time before any resubmission.
    await work("wednesday", day(from, 2));
    await spent("wednesday", day(from, 2));
    id = await submit("order.submit", from);
    for (const [label, days] of [["tuesday", 1], ["friday", 4], ["monday", 0]]) await work(label, day(from, days));
    for (const [label, days] of [["tuesday", 1], ["friday", 4], ["monday", 0]]) await spent(label, day(from, days));
    await pending("order.before");
    id = await submit("order.submit-again", from) ?? id;
    await pending("order.submit-again");
    await report("order", from);
    await withdraw("order", id);

    // A record of each kind gets a later day of the same week.
    from = weeks[1];
    const entry = await work("moves", day(from, 0)), expense = await spent("moves", day(from, 0));
    await work("stays", day(from, 1));
    await spent("stays", day(from, 1));
    id = await submit("other-day.submit", from);
    await pending("other-day.submit");
    await moveEntry("other-day.entry", entry, "moves", day(from, 2));
    await pending("other-day.entry");
    await moveExpense("other-day.expense", expense, "moves", day(from, 2));
    await pending("other-day.expense");
    id = await submit("other-day.submit-again", from) ?? id;
    await pending("other-day.submit-again");
    await report("other-day", from);
    await withdraw("other-day", id);

    // The only record leaves the week.
    for (const [label, week, make, move] of [["last-entry", weeks[2], work, moveEntry], ["last-expense", weeks[4], spent, moveExpense]]) {
        const only = await make(label, day(week, 1));
        id = await submit(label + ".submit", week);
        await move(label + ".leaves", only, label, day(week, 8));
        await pending(label + ".leaves");
        await withdraw(label, id);
    }

    // An expense leaves the submitted week, and one of the next week comes into it.
    const [submitted, next] = [weeks[6], weeks[7]], leaves = await spent("leaves", day(submitted, 3)), comes = await spent("comes", day(next, 1));
    await spent("stays", day(submitted, 1));
    await spent("next", day(next, 3));
    id = await submit("expenses.submit", submitted, "/EXPENSE");
    await moveExpense("expenses.leave", leaves, "leaves", day(next, 2));
    await pending("expenses.leave");
    await moveExpense("expenses.come", comes, "comes", day(submitted, 2));
    await pending("expenses.come");
    other = await submit("expenses.submit-the-next-week", next, "/EXPENSE");
    await pending("expenses.submit-the-next-week");
    id = await post("member", "expenses.resubmit", again, body(submitted, "EXPENSE")) ?? id;
    await pending("expenses.resubmit");
    await report("expenses", submitted, 14);
    await withdraw("expenses.next", other);
    await withdraw("expenses", id);

    // Everything after the expenses alone.
    from = weeks[8];
    await work("both", day(from, 1));
    await spent("both", day(from, 1));
    id = await submit("after-expenses.submit", from, "/EXPENSE");
    other = await submit("after-expenses.submit-everything", from);
    await pending("after-expenses.submit-everything");
    await report("after-expenses", from);
    await withdraw("after-expenses", id);
    if (other !== id) await withdraw("after-expenses.other", other);

    // One type after everything, with something new: by the member, and by the owner for the member.
    for (const [label, week, role, tail] of [["one-type", weeks[9], "member", ""], ["one-type-by-owner", weeks[10], "owner", member]]) {
        await work("first", day(week, 1));
        const made = new Set([await submit(label + ".submit", week)]);
        await work("new", day(week, 2));
        await spent("new", day(week, 2));
        for (const type of ["TIMESHEET", "EXPENSE"]) {
            made.add(await submit(label + ".submit-" + type, week, tail + "/" + type, role));
            await pending(label + ".submit-" + type);
        }
        for (const one of made) await withdraw(label, one);
    }

    // A resubmission of the other type.
    for (const [type, week, resubmitted] of [["TIMESHEET", weeks[11], "EXPENSE"], ["EXPENSE", weeks[12], "TIMESHEET"]]) {
        const label = "other-type." + type;
        await work("both", day(week, 1));
        await spent("both", day(week, 1));
        id = await submit(label + ".submit", week, "/" + type);
        other = await post("member", label + ".resubmit-" + resubmitted, again, body(week, resubmitted));
        await pending(label + ".resubmit-" + resubmitted);
        await withdraw(label, id);
        if (other !== id) await withdraw(label + ".other", other);
    }

    // The type in the body. While this request is pending, the list gets values that no other recording sends.
    await work("both", day(weeks[13], 1));
    await spent("both", day(weeks[13], 1));
    id = await post("member", "type-in-body.EXPENSE", "", body(weeks[13], "EXPENSE"));
    await pending("type-in-body.EXPENSE");
    for (const [label, query] of Object.entries({ "status-empty": { status: "" }, "status-two": { status: "PENDING,APPROVED" }, "sort-column-empty": { status: "PENDING", "sort-column": "" }, "status-and-sort-column-unknown": { status: "ZZ", "sort-column": "ZZ" } })) await list("owner", label, { ...PAGE, ...query });
    await withdraw("type-in-body", id);

    // Which week is meant when the day in the zone of the start and the day in UTC lie in different weeks? Only the second week has a record.
    const [empty, full] = [weeks[14], weeks[15]];
    await work("full", day(full, 1));
    for (const [label, periodStart] of [["monday-in-its-zone", full + "T00:30:00+01:00"], ["monday-in-utc", day(full, -1) + "T23:30:00-03:00"]]) {
        id = await post("member", "zone." + label, "", { periodStart, period: "WEEKLY" });
        if (id) await pending("zone." + label);
        await withdraw("zone." + label, id);
    }

    // Values that Clockify refuses, in a week without records, so that no form can make a request.
    const wrong = { period: { period: "ZZ" }, start: { periodStart: "zz" }, monthly: { period: "MONTHLY" } }, right = body(empty);
    for (const [label, values] of Object.entries({ "start-without-seconds": { periodStart: empty + "T00:00Z" }, "period-Weekly": { period: "Weekly" }, "period-monthly-in-small-letters": { period: "monthly" }, "period-and-start": { ...wrong.period, ...wrong.start }, "monthly-and-start": { ...wrong.monthly, ...wrong.start },
        "type-and-period": { type: "ZZ", ...wrong.period }, "type-and-start": { type: "ZZ", ...wrong.start } })) await post("member", "refused." + label, "", { ...right, ...values });
    for (const [label, values] of Object.entries(wrong)) {
        await post("member", "refused.type-in-path-and-" + label, "/ZZ", { ...right, ...values });
        // Does Clockify check the value or the role first?
        for (const tail of ["", "/TIMESHEET"]) await post("team_manager", "refused.role-and-" + label + (tail && ".TIMESHEET"), member + tail, { ...right, ...values }, "member");
        await post("team_manager", "refused.resubmit.role-and-" + label, member + again, { ...right, type: "TIMESHEET", ...values }, "member");
    }
    for (const [label, type] of [["in-small-letters", "timesheet"], ["empty", ""], ["everything", "TIMESHEET_AND_EXPENSE"]]) await post("member", "refused.resubmit.type-" + label, again, { ...right, type });
}

/** The approval columns of two expenses in the report, when the second one came after the submission and the week is submitted again for the time only, and then for the expenses. */
async function resubmittedExpenses(run) {
    const { call, make, quiet, name, users, roster } = run, { post, list } = submissions(run), monday = "2017-03-06", week = { period: "WEEKLY", periodStart: monday + "T00:00:00Z" };
    noNotices(roster);
    await emptyRange(quiet, monday, 7, [users.member]);
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true }), category = await make("category", "owner", "category", { name: name("category") });
    const spent = (label, amount) => make("expense", "member", "expense." + label, { amount, date: monday + "T00:00:00Z", notes: name(label), userId: users.member, categoryId: category.id, projectId: project.id, billable: true });
    const work = (label, hour) => make("entry", "member", "entry." + label, { ...span(monday + "T" + hour + ":00:00Z", HOURS), projectId: project.id, description: name(label), billable: true });
    const show = async (label) => {
        const range = reportOf(monday, 7, oneOf(users.member));
        await call("owner", "expenses." + label, "POST", "/reports/expenses/detailed", { body: { ...range, page: 1, pageSize: 50 }, all: true });
        await call("owner", "entries." + label, "POST", "/reports/detailed", { body: { ...range, detailedFilter: { page: 1, pageSize: 50 } }, all: true });
        await list("owner", label, { ...PAGE, status: "PENDING", types: "TIMESHEET,EXPENSE,TIMESHEET_AND_EXPENSE" });
    };
    await work("first", "08");
    await spent("first", 10);
    await post("member", "submit", "", week);
    await show("submitted");
    await spent("second", 20);
    await work("second", "10");
    await show("second-of-each");
    for (const type of ["TIMESHEET", "EXPENSE"]) {
        await post("member", "resubmit." + type, again, { ...week, type });
        await show("resubmitted-" + type);
    }
}

/** The list of approval requests with each choice of `types`, while the member has one pending request of each type. */
async function approvalTypes(run) {
    const { call, make, quiet, name, users, roster } = run, { post, list } = submissions(run), weeks = ["2017-02-06", "2017-02-13", "2017-02-20"], all = "TIMESHEET,EXPENSE,TIMESHEET_AND_EXPENSE";
    noNotices(roster);
    await emptyRange(quiet, weeks[0], 21, [users.member]);
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true }), category = await make("category", "owner", "category", { name: name("category") });
    for (const [i, [type, tail]] of [["TIMESHEET", "/TIMESHEET"], ["EXPENSE", "/EXPENSE"], ["TIMESHEET_AND_EXPENSE", ""]].entries()) {
        if (type !== "EXPENSE") await make("entry", "member", "entry." + type, { ...span(weeks[i] + "T08:00:00Z", HOURS), projectId: project.id, description: name("work"), billable: true });
        if (type !== "TIMESHEET") await make("expense", "member", "expense." + type, { amount: 10, date: weeks[i] + "T00:00:00Z", notes: name("spent"), userId: users.member, categoryId: category.id, projectId: project.id, billable: true });
        await post("member", "submit." + type, tail, { periodStart: weeks[i] + "T00:00:00Z", period: "WEEKLY" });
    }
    const choices = { "no-types": undefined, all, "all-repeated": all.split(","), TIMESHEET: "TIMESHEET", EXPENSE: "EXPENSE", TIMESHEET_AND_EXPENSE: "TIMESHEET_AND_EXPENSE", "without-EXPENSE": "TIMESHEET,TIMESHEET_AND_EXPENSE", empty: "", "lower-case": "expense" };
    for (const [label, types] of Object.entries(choices)) for (const role of label === "no-types" || label === "all" ? ["owner", "admin", "team_manager"] : ["owner"]) {
        await list(role, "pending." + label, [["status", "PENDING"], ["page-size", "200"], ...[types].flat().filter((type) => type !== undefined).map((type) => ["types", type])]);
    }
    // The requests that the workspace decided before: only how many there are of each type.
    const counted = (rows) => rows.map(({ approvalRequest: { type, status: { state } } }) => ({ approvalRequest: { type, status: { state } } }));
    for (const status of ["APPROVED", "WITHDRAWN_APPROVAL"]) for (const label of ["no-types", "all", "EXPENSE"]) await call("owner", status.toLowerCase() + "." + label, "GET", "/approval-requests", { query: { ...PAGE, status, ...(choices[label] && { types: choices[label] }) }, all: true, keep: counted, more: { existing: true } });
}

/** What `value` does to a balance: above and below zero, for a person without and with an assignment, in a policy that allows a negative balance and in one that does not. */
async function balanceChanges(run) {
    const { call, name, users, roster } = run, policy = policyMaker(run), grants = "/time-off/balance/assignment", person = users.member;
    noNotices(roster);
    for (const [kind, more] of [["allowed", { allowNegativeBalance: true }], ["not-allowed", { allowNegativeBalance: false }], ["with-a-limit", { negativeBalance: { amount: 5, period: "YEAR", shouldReset: false, timeUnit: "DAYS" } }]]) {
        const { id } = await policy(kind, more), assignments = grants + "/user/" + person + "/policy/" + id;
        const read = async (label) => {
            await call("owner", kind + "." + label + ".balances", "GET", "/time-off/balance/policy/" + id, { query: PAGE });
            await call("owner", kind + "." + label + ".assignments", "GET", assignments);
        };
        const steps = async (part, values) => {
            for (const [index, value] of values.entries()) {
                const label = part + "." + (index + 1) + "-value-" + value;
                await call("owner", kind + "." + label, "PATCH", "/time-off/balance/policy/" + id, { body: { note: name("set"), userIds: [person], value } });
                await read(label);
            }
        };
        await steps("alone", [-2, 5, -2, -10, 3, 2.5, -0.5, 0]);
        await call("owner", kind + ".assign", "POST", grants, { body: { note: name("assign"), userIds: [person], policyId: id, balance: 5 } });
        await read("assign");
        await steps("assigned", [-2, 4, -20, 0]);
    }
}

/** Rare days in the attendance report: a yearly holiday in a later year, two holidays on one day, and a whole day off beside two hours off. */
async function rareDays(run) {
    const { call, make, quiet, name, users, roster } = run, policy = policyMaker(run), ask = asker(run), direct = { approve: { requiresApproval: false, specificMembers: false, teamManagers: false, userIds: [] } };
    noNotices(roster);
    await emptyRange(quiet, "2019-09-09", 14, [users.member]);
    // The same four people in two orders: Clockify gives them back in an order of its own.
    const people = ALL_ROLES.map((role) => users[role]), turned = people.toReversed();
    const days = await policy("days", { ...direct, ...scope(...people) }), hours = await policy("hours", { timeUnit: "HOURS", ...direct, ...scope(...turned) });
    const holiday = (label, date, ids, occursAnnually = false) => make("holiday", "owner", "holiday." + label, { name: name(label), datePeriod: { startDate: date, endDate: date }, occursAnnually, ...scope(...ids) });
    await holiday("yearly", "2018-09-10", [users.member], true);
    for (const [label, ids] of [["first", people], ["second", turned]]) await holiday(label, "2019-09-12", ids);
    await ask("member", "whole-day", days.id, daysFrom("2019-09-17"), true);
    await ask("member", "two-hours", hours.id, { period: { start: "2019-09-17T09:00:00Z", end: "2019-09-17T11:00:00Z" } }, true);
    for (const [role, label, filter] of [["owner", "two-weeks", {}], ["owner", "by-date", { groups: ["DATE"] }], ["owner", "has-time-off", { hasTimeOff: true }], ["member", "two-weeks", {}]]) {
        await call(role, "attendance." + label, "POST", "/reports/attendance", { body: { ...reportOf("2019-09-09", 14, oneOf(users.member)), attendanceFilter: { page: 1, pageSize: 50, ...filter } }, all: true });
    }
}

/** The list of requests without `statuses` where an approved one exists, and a request in days whose start has a time. It approves nothing. */
async function daysWithTime(run) {
    const { call, users, roster } = run, list = "/time-off/requests";
    noNotices(roster); // so nobody gets an email about a request
    // The month holds one request, which is approved. The run did not make it, so the reply leaves it out and `found` counts it by status.
    const month = { page: 1, pageSize: 50, start: "2026-09-01T00:00:00Z", end: "2026-09-30T23:59:59Z" };
    for (const [label, statuses] of [["approved", ["APPROVED"]], ["left-out", undefined]]) {
        const { data, row } = await call("owner", "list.statuses-" + label, "POST", list, { body: { ...month, statuses } });
        row.found = Object.fromEntries(Object.entries(Object.groupBy(data.requests, ({ status }) => status.statusType)).map(([status, found]) => [status, found.length]));
    }
    const days = await policyMaker(run)("days", { approve: { requiresApproval: false, specificMembers: false, teamManagers: false, userIds: [] }, ...scope(users.member) });
    const read = (label) => call("owner", label, "POST", list, { body: { page: 1, pageSize: 50, statuses: ["ALL"], users: [users.member], start: "2027-06-01T00:00:00Z", end: "2027-06-30T23:59:59Z" } });
    const made = await asker(run)("member", "days.start-with-a-time", days.id, { period: { days: 1, start: "2027-06-16T00:00:00Z" } }, true);
    await read("days.start-with-a-time.read");
    if (!made) return;
    await call("owner", "days.start-with-a-time.remove", "DELETE", made);
    await read("days.start-with-a-time.removed");
}

/** What a new value does to a balance of 5 while a request for one day uses a part of it, and what is left when the request goes. */
async function usedBalances(run) {
    const { call, quiet, undo, name, users, roster } = run, policy = policyMaker(run), person = users.member;
    noNotices(roster); // so nobody gets an email about a request
    for (const [index, [kind, allowNegativeBalance, decided, values]] of [
        ["pending", true, false, [-1, -10]], ["approved", true, true, [-1, -10]], ["pending-no-negative", false, false, [-1, -10]], ["approved-no-negative", false, true, [-1, -10]],
        ["pending-up-again", true, false, [-10, 3]], ["approved-up-again", true, true, [-10, 3]],
    ].entries()) {
        const { id } = await policy(kind, { allowNegativeBalance }), requests = "/time-off/policies/" + id + "/requests";
        const read = async (label) => {
            await call("owner", kind + "." + label + ".balances", "GET", "/time-off/balance/policy/" + id, { query: PAGE });
            await call("owner", kind + "." + label + ".assignments", "GET", "/time-off/balance/assignment/user/" + person + "/policy/" + id);
        };
        const set = async (value) => {
            await call("owner", kind + ".value-" + value, "PATCH", "/time-off/balance/policy/" + id, { body: { note: name("set"), userIds: [person], value } });
            await read("value-" + value);
        };
        await set(5);
        const { data } = await call("member", kind + ".request", "POST", requests, { body: { note: name(kind), timeOffPeriod: daysFrom(later("2027-06-07", 7 * index)) } });
        if (!data?.id) throw new Error("the request was not made");
        const one = requests + "/" + data.id;
        undo.push(() => quiet("owner", "DELETE", one));
        if (decided) await call("owner", kind + ".approve", "PATCH", one, { body: { status: "APPROVED" } });
        await read("requested");
        for (const value of values) await set(value);
        if (decided) await call("owner", kind + ".reject", "PATCH", one, { body: { status: "REJECTED" } });
        else await call("member", kind + ".withdraw", "DELETE", one);
        await read("without-request");
    }
}

/** Submitted weeks whose entries and expenses change, submissions by another person, and the forms of the first day of a period. */
async function pendingChanges(run) {
    const { call, make, claim, quiet, name, users, roster } = run, { post, update, list } = submissions(run), [first, second, third, fourth, fifth] = ["2017-04-03", "2017-04-10", "2017-04-17", "2017-04-24", "2017-05-01"], body = (from) => ({ periodStart: from + "T00:00:00Z", period: "WEEKLY" });
    noNotices(roster);
    await emptyRange(quiet, first, 35, [users.member]);
    const day = (from, days) => iso(Date.parse(from) + days * DAY * 1000), minute = HOURS / 60, pending = async (label, ...types) => { for (const type of types.length ? types : [undefined]) await list("owner", label + (type ? "." + type : ""), { ...PAGE, status: "PENDING", types: type ?? "TIMESHEET,EXPENSE,TIMESHEET_AND_EXPENSE" }); };
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true, hourlyRate: { amount: 4550, since: "2016-01-01T00:00:00Z" } }), field = await make("field", "owner", "field", { name: name("field"), type: "TXT", entityType: "TIMEENTRY", status: "VISIBLE" });
    const category = await make("category", "owner", "category", { name: name("category") }), value = name("value");
    await call("owner", "field.project-default", "PATCH", "/projects/" + project.id + "/custom-fields/" + field.id, { body: { status: "VISIBLE", defaultValue: value } });
    const work = (label, from, days, seconds, more) => { const entry = { ...span(day(from, days).replace("T00:", "T08:"), seconds), projectId: project.id, description: name(label), billable: true, ...more }; return make("entry", "member", "entry." + label, entry).then(({ id }) => ({ id, body: entry })); };
    const spent = (label, from, amount) => { const expense = { amount, date: day(from, 1), notes: name(label), userId: users.member, categoryId: category.id, projectId: project.id, billable: true }; return make("expense", "member", "expense." + label, expense).then(({ id }) => ({ id, body: expense })); };
    const longer = (label, { id, body: entry }, seconds) => call("member", label, "PUT", "/time-entries/" + id, { body: { ...entry, ...span(entry.start, seconds), description: entry.description + "-" + seconds } });
    const ends = (role, label, id, state) => id && update(role, label, id, { state, ...(state === "REJECTED" && { note: name("no") }) });

    // A week of entries that change while it waits, after it was withdrawn, and after it was rejected.
    const quarter = await work("quarter", first, 1, 15 * minute), halves = await work("halves", first, 2, 16 * minute + 12, { customFields: [{ customFieldId: field.id, value }] });
    await work("other-value", first, 3, HOURS, { customFields: [{ customFieldId: field.id, value: name("other") }] });
    await spent("first", first, 20);
    let id = await post("member", "submit", "/TIMESHEET", body(first));
    await pending("submitted");
    await longer("pending.longer", quarter, 75 * minute);
    await pending("pending.longer");
    await call("member", "pending.delete", "DELETE", "/time-entries/" + halves.id);
    await pending("pending.delete");
    await call("owner", "pending.report", "POST", "/reports/detailed", { body: { ...reportOf(first, 7, oneOf(users.member)), detailedFilter: { page: 1, pageSize: 50 } }, all: true });
    id = await post("member", "submit.no-type", "", body(first)) ?? id;
    await pending("submit.no-type");
    await ends("member", "withdraw", id, "WITHDRAWN_SUBMISSION");
    await longer("withdrawn.longer", quarter, 80 * minute);
    id = await post("member", "submit-again", "/TIMESHEET", body(first));
    await pending("submit-again");
    await ends("owner", "reject", id, "REJECTED");
    await longer("rejected.longer", quarter, 85 * minute);
    await call("member", "rejected.entry", "GET", "/time-entries/" + quarter.id);

    // Expenses that change while they wait.
    await work("second", second, 1, HOURS);
    const cost = await spent("second", second, 30);
    id = await post("member", "expense.submit", "/EXPENSE", body(second));
    await pending("expense.submitted");
    await call("member", "expense.amount", "PUT", "/expenses/" + cost.id, { body: { ...cost.body, amount: 45, changeFields: "AMOUNT" } });
    await pending("expense.amount");
    await spent("late", second, 50);
    await pending("expense.late");
    await call("member", "expense.delete", "DELETE", "/expenses/" + cost.id);
    await pending("expense.delete");
    await ends("member", "expense.withdraw", id, "WITHDRAWN_SUBMISSION");

    // A week with nothing but an expense, and one with nothing but an entry.
    await spent("alone", third, 60);
    await work("alone", fourth, 1, HOURS);
    for (const [week, from] of [["expense-only", third], ["entry-only", fourth]]) for (const [type, tail] of [["TIMESHEET", "/TIMESHEET"], ["EXPENSE", "/EXPENSE"], ["no-type", ""]]) {
        id = await post("member", week + "." + type, tail, body(from));
        await pending(week + "." + type);
        await ends("member", week + "." + type + ".withdraw", id, "WITHDRAWN_SUBMISSION");
    }

    // The week of the member, submitted by the member and once more by the owner, then the other way round.
    const ofMember = "/users/" + users.member;
    await work("fifth", fifth, 1, HOURS);
    await spent("fifth", fifth, 70);
    for (const [label, steps] of Object.entries({ "member-first": [["member", "/TIMESHEET"], ["owner", ofMember], ["owner", ofMember + "/TIMESHEET"], ["owner", ofMember + "/EXPENSE"]], "owner-first": [["owner", ofMember + "/TIMESHEET"], ["owner", ofMember + "/TIMESHEET"], ["member", "/TIMESHEET"], ["member", ""]] })) {
        const made = new Set();
        for (const [i, [role, tail]] of steps.entries()) {
            made.add(await post(role, label + "." + (i + 1) + ".by-" + role, tail, body(fifth), "member"));
            await pending(label + "." + (i + 1));
        }
        for (const request of made) await ends("member", label + ".withdraw", request, "WITHDRAWN_SUBMISSION");
    }

    // A resubmission of a week without work makes no request, and its refusal names the week.
    const resubmit = "/resubmit-entries-for-approval", form = (role, label, tail, periodStart, period = "WEEKLY", type = "TIMESHEET") => post(role, "form." + label, tail, { periodStart, period, type }, "member");
    for (const start of ["2017-03-06T00:00:00Z", "2017-03-06T00:00:00.000Z", "2017-03-06T00:00:00+01:00", "2017-03-05T23:30:00-03:00", "2017-03-06T00:00:00", "2017-02-30T00:00:00Z", "2017-03-06", "zz", "", null, undefined]) await form("member", "start." + (start === "" ? "empty" : String(start)), resubmit, start);
    for (const period of ["ZZ", "weekly", "MONTHLY", "SEMI_MONTHLY", "", null]) await form("member", "period." + (period === "" ? "empty" : period), resubmit, "2017-03-06T00:00:00Z", period);
    await call("member", "form.period.missing", "POST", "/approval-requests" + resubmit, { body: { periodStart: "2017-03-06T00:00:00Z", type: "TIMESHEET" } });
    for (const type of ["ZZ", "TIMESHEET_AND_EXPENSE", "EXPENSE", null]) await form("member", "type." + type, resubmit, "2017-03-06T00:00:00Z", "WEEKLY", type);
    await form("member", "both-wrong", resubmit, "zz", "ZZ");
    for (const [label, start, period] of [["right", "2017-03-06T00:00:00Z", "WEEKLY"], ["period-ZZ", "2017-03-06T00:00:00Z", "ZZ"], ["start-zz", "zz", "WEEKLY"]]) for (const role of ["member", "team_manager", "admin"]) await form(role, "of-owner." + label, "/users/" + users.owner + resubmit, start, period);
}

/** The order of the list of approval requests, and of the entries and expenses in one. The weeks, the submissions and the last changes each have an order of their own. */
async function approvalOrder(run) {
    const { call, make, quiet, name, users, roster } = run, { post, list } = submissions(run), [first, second, third] = ["2017-05-15", "2017-05-22", "2017-05-29"], body = (from) => ({ periodStart: from + "T00:00:00Z", period: "WEEKLY" });
    noNotices(roster);
    await emptyRange(quiet, first, 21, [users.member, users.admin]);
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true }), category = await make("category", "owner", "category", { name: name("category") }), at = (from, days, hour) => iso(Date.parse(from) + (days * 24 + hour) * HOURS * 1000);
    const work = (role, from, days, hour, label) => make("entry", role, "entry." + label, { ...span(at(from, days, hour), HOURS), projectId: project.id, description: name(label), billable: true });
    const spent = (from, days, label) => make("expense", "member", "expense." + label, { amount: 10, date: at(from, days, 0), notes: name(label), userId: users.member, categoryId: category.id, projectId: project.id, billable: true });
    // In the first week the record of the earliest day is made last.
    for (const [days, hour, label] of [[2, 8, "wednesday-early"], [2, 12, "wednesday-late"], [2, 10, "wednesday-between"], [0, 9, "monday"]]) await work("member", first, days, hour, label);
    for (const [days, label] of [[2, "wednesday-first"], [2, "wednesday-second"], [4, "friday"], [0, "monday"]]) await spent(first, days, label);
    await work("member", second, 1, 8, "second");
    await work("member", third, 1, 8, "third");
    await work("admin", second, 1, 8, "of-admin");
    // Submitted: second, first, the admin's second, third. Changed last: second.
    for (const [role, week, label] of [["member", second, "second"], ["member", first, "first"], ["admin", second, "of-admin"], ["member", third, "third"]]) {
        await post(role, "submit." + label, "", body(week));
        // The time of a change has whole seconds, and IDs of one second are in no order.
        await pause(1_200);
    }
    await post("member", "resubmit.second", "/resubmit-entries-for-approval", { ...body(second), type: "TIMESHEET" });
    const read = (label, more) => list("owner", label, { status: "PENDING", "page-size": "200", ...more });
    await read("no-sort", {});
    for (const order of ["ASCENDING", "DESCENDING"]) await read("order-only." + order, { "sort-order": order });
    for (const column of ["ID", "USER_ID", "START", "UPDATED_AT"]) for (const order of [undefined, "ASCENDING", "DESCENDING"]) await read(column + "." + (order ?? "no-order"), { "sort-column": column, ...(order && { "sort-order": order }) });
}

export const topics = {
    policies: { description: "Time-off policies: lists, reads, changes, the archive and the deletion by each role, with what is refused.", run: policies },
    "holiday-parts": { description: "Holidays whose part for automatic time entries is left out, empty, or without its project, always switched off.", run: holidayParts },
    "time-off": { description: "Time-off requests: a submission by and for each role, decisions, withdrawals and the list, with what each role is refused.", run: timeOffRequests },
    "attendance-more": { description: "The attendance report for days off of a person in another time zone, for two kinds of time off on one day, with a filter by project, in groups with hasTimeOff, and for work beside the automatic entry of a holiday; and the weekly report with an entry at the moment at which it ends.", run: attendanceMore },
    "automatic-days": { description: "The time entries that Clockify makes for time off over several days, for half a day, for hours, for today, on a day with work, around a holiday, and for a person in another time zone, and the two reports with them.", run: automaticDays },
    "running-in-request": { description: "A running timer of the member in the week that is submitted: the submission with only the timer, with an ended entry beside it, and the pending requests while it runs, after its stop and after a new submission; then a timer that starts while the request waits.", run: runningInRequest },
    "day-off-writes": { description: "Entries that Clockify made for a day off or a holiday: copies, a list by ID, the invoiced mark and bulk deletions; what a team manager may change in their own; and an entry whose request names one of these types.", run: dayOffWrites },
    "other-roles": { description: "Whole replies for each role: a submission and a resubmission of the own week, the detailed report, the managers and the changed tags as the administrator, and time off that a named team manager or member decides.", run: otherRoles },
    "submission-forms": { description: "The forms of periodStart and period in a submission by the member, for a week without records: with each type and without one.", run: (run) => submissionForms(run) },
    "person-submission-forms": { description: "The forms of periodStart and period in a submission by the owner for the member, for a week without records: with each type and without one.", run: (run) => submissionForms(run, { by: "owner", person: "/users/" + run.users.member }) },
    "policy-writes": { description: "The unit of a time-off policy in an update and in a creation: missing, null, the other one, an unknown one.", run: policyWrites },
    "automatic-tomorrow": { description: "When Clockify makes the automatic entry of time off for the next day: a whole day, the hour after midnight, and an hour that begins today and ends tomorrow. The three people live in UTC, and the run goes over midnight UTC. The lists of entries were read at once, ten seconds before midnight, and ten and ninety seconds after it.", run: automaticTomorrow },
    "automatic-now": { description: "When Clockify makes the automatic entry of time off for today: for hours that have passed, that have begun, that begin three minutes before a full hour and that begin at it. The run started about five minutes before that hour, and `waited` gives the time after the request.", run: automaticNow },
    "time-off-cases": { description: "Smaller cases of time off: names of policies and holidays that differ by capital letters, balances of an archived policy, several balances that expire, hours off that start with seconds, and a policy for a user who does not exist. live-time-off-cases.json is the first run of these cases and is held out; live-leave-answers.json is the second one, from which a rule may come.", run: timeOffCases },
    "two-wrong-values": { description: "Which of two wrong values a submission and a resubmission name, eight times for each pair.", run: twoWrongValues },
    "pending-one-type": { description: "A request of a member waits, then the week gets one new time entry or one new expense, and one kind of records is submitted again: with the type in the body or in the path, by the member or by the owner. In the last three weeks the submitted kind is not the kind of the new record.",
        run: pendingOneType },
    "submitted-again": { description: "Second submissions of a week whose request waits, in fourteen weeks: by the member and by the owner, without a type, with it in the body and with it in the path, after a new entry, a new expense, both or nothing. The last two weeks use the operation that submits again. A list follows every submission.",
        run: submittedAgain },
    "submitted-unchanged": { description: "Submissions of a week whose request waits, most of them with nothing new, in eight weeks. In the first two the request takes in a record of the other kind, and the reports are read before and after the request is withdrawn. The others send many forms one after the other: by the member and by the owner, without a type, with it in the body or in the path, and with the operation that submits again. A list follows every submission.",
        run: submittedUnchanged },
    "rates-while-pending": { description: "A new billing and cost rate of a project while an entry of it waits in an approval request: the entry, the amounts of the request and the reports, without and with a moment from which the rate holds, and after the request is withdrawn.",
        run: ratesWhilePending },
    "type-in-body": { description: "Which types the body of a submission may name, for the member and for another person, three times each.", run: typeInBody },
    "submission-edges": { description: "Which week a submission means when its start is a Saturday in one zone and a Sunday in the other, and the two messages for an unknown type.", run: submissionEdges },
    "pending-records": { description: "Pending requests of the member: records that come after the submission, get another day or leave the week, submissions of another type, a start whose day depends on its zone, and values that Clockify refuses.", run: pendingRecords },
    "moved-records": { description: "Pending requests of the member: the last record is deleted, more records come after the submission and it is submitted again, and entries move from one week to another.", run: movedRecords },
    "resubmitted-expenses": { description: "The approval columns of two expenses and two entries in the reports, when the second ones came after the submission and the week is submitted again for the time only, then for the expenses.", run: resubmittedExpenses },
    "time-off-days-with-time": { description: "The list of time-off requests in a month whose one request is approved, with statuses and without. Then a request of the member in a policy in days, with days: 1 and a start that has a time, and the list after it. The policy needs no approval, and the run approves nothing. `found` counts the requests of a reply by status, also the one that the run did not make.",
        run: daysWithTime },
    "used-balances": { description: "What a new value does to a balance of 5 while a request for one day uses a part of it: a pending and an approved request, in a policy that allows a negative balance and in one that does not, and the balance after the request is withdrawn or rejected.", run: usedBalances },
    "rare-days": { description: "The attendance report of the member over a yearly holiday in the year after its date, two holidays on one day, and a whole day off beside two hours off of another policy.", run: rareDays },
    "balance-changes": { description: "What a new value does to a balance: above and below zero, for a person without and with an assignment, in a policy that allows a negative balance, in one that does not, and in one with a limit.", run: balanceChanges },
    balances: { description: "Balances of time-off policies: reads by policy and by person, a new value, and assignments of a balance, with what each role is refused.", run: balances },
    holidays: { description: "Holidays: a creation, an update and a deletion by each role, the lists and the list of a period, with what each role is refused.", run: holidays },
    "approval-again": { description: "A second submission of a week whose approval was withdrawn, and the lists after it.", run: approvalAgain },
    "time-off-details": { description: "Time off of the member and the owner: a holiday inside a request, half days, hours over several days, an archived policy in the list for each role, requests of other people, and holidays at the edge of a period and over the turn of the year.", run: timeOffDetails },
    "approval-details": { description: "Approval requests of the member: what an item of the list holds, the filters of the list, a second type beside the first, an entry that is made after the submission, and a week after its rejection. Rows with existing show requests that the workspace approved before: only the form of each field, without its text, number or time.", run: approvalDetails },
    "approved-form": { description: "Two approved requests of the workspace, one with entries and one with expenses: only the form of each field, without its text, number or time. A time of zero stays.", run: approvedForm },
    "holiday-days": { description: "Whose day decides if a holiday is in a period: callers in several time zones ask for people in several time zones.", run: holidayDays },
    "time-off-more": { description: "Time off, second part: requests that touch a weekend, forms of times, hours that end before they start on the clock, half days of people without own hours, an approved request whose day has passed, is today or is still to come, and the part of a holiday about automatic entries.", run: timeOffMore },
    "attendance-days": { description: "The report of attendance over two weeks of the member with each kind of day off, with and without work on it, and over the day of the run with the automatic entry of a holiday.", run: attendanceDays },
    "approval-types": { description: "The list of approval requests with each choice of types, while the member has one pending request of each type. Rows with existing count the requests that the workspace decided before, by type.", run: approvalTypes },
    "pending-changes": { description: "Submitted weeks of the member whose entries and expenses change while the request waits, after it was withdrawn and after it was rejected; weeks with only an expense or only an entry; the same week submitted by the member and by the owner; and the forms of the first day and of the period in a resubmission that makes no request.", run: pendingChanges },
    "approval-order": { description: "The order of the list of approval requests for each column, with and without a direction, and the order of the entries and expenses in one request. The weeks, the submissions and the last changes each have an order of their own.", run: approvalOrder },
    "approval-columns": { description: "The dates and times of an approval request in the detailed report: submitted, rejected and withdrawn, for the member in UTC and the owner in Europe/Belgrade, in three forms, read by the owner and an admin; and an entry in a week whose approval was withdrawn earlier. Rows with existing show a week that was approved before; their dates and times are replaced by zeros, hoursAfterTheDecision says how many hours the text is after the request's status.updatedAt, and ownersClockIsAhead how many hours Europe/Belgrade was ahead of UTC then.", run: approvalColumns },
    "approval-week-edges": { description: "Which week an approval request takes around midnight between Saturday and Sunday, for a person in UTC whose week starts on Monday and for the owner in Europe/Belgrade whose week starts on Wednesday: the period in the refusal of a resubmission, and submissions of the owner. Each request was withdrawn.", run: approvalWeekEdges },
    "approval-weeks": { description: "Which days a weekly approval request covers, for a person in UTC whose week starts on Monday and for the owner, who has another time zone and another week start: a submission for each day of a week, for instants around midnight, by another person, and for the week in which summer time ends. Each request was withdrawn.", run: approvalWeeks },
    "approval-requests": { description: "Approval requests for weeks with a time entry and an expense of the run: a submission by and for each role, withdrawals, rejections, a second submission and the list. Nothing is approved.", run: approvalRequests },
};
