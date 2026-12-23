// Time-off policies, requests, balances and balance assignments: what Clockify answers, from the twin's state.
// Measured per role in spec/evidence/recordings/omissions-timeoff-*.json, omissions-balances-*.json, effects-w-e*.json,
// effects-r13-effect.json, repeats-timeoff.json, repeats-*-r13.json and reads-*.json. Clockify checks the body first, then the role,
// then the record. A request that no recording decides gets no answer and a reason.
import { createHash } from "node:crypto";
import { entriesOfApproval, entriesOfRejection } from "./emulator-automatic-entries.mjs";
import { administers, coversPerson, holdsRole, namedOwner } from "./emulator-controls.mjs";
import { dated, datesBetween, holidaysOf } from "./emulator-holidays.mjs";
import { onWeekdays, workingTime } from "./emulator-member-profiles.mjs";
import { activePeople, actsFor, assigned, byName, day, denied, inCalendar, inSetOrder, limitOrRole, listedInSetOrder, manages, membershipState, noSuchDay, objectId, onlyQuery,
    pageRefusals, refusal, refusedId, success, unless } from "./emulator-people-rules.mjs";
import { localDate, localTime } from "./emulator-report-entries.mjs";
import { explained, find, instant, malformedId, nameTaken, outside, plain, stamp, text, unaccepted } from "./emulator-values.mjs";
import { wallClockInstant } from "./report-rows.mjs";

const units = ["DAYS", "HOURS"];
const noPolicy = id => refusal(404, 501, `Policy with id: ${id}, not found`);
const unknownPolicy = () => outside("No recording names a policy with an unknown ID in this request.", "path.policyId");
const flag = value => value === true;

// The groups of a policy hold users too.
function members(policy, state) {
    if (policy.everyoneIncludingNew) return state.users.map(user => user.id);
    const fromGroups = state.groups.filter(group => policy.userGroupIds?.includes(group.id)).flatMap(group => group.userIds ?? []);
    return [...new Set([...(policy.userIds ?? []), ...fromGroups])];
}

/**
 * The policy after a write, which replaces it: an omitted field goes back to its default. Only `automaticTimeEntryCreation` stays
 * (omissions-timeoff-owner.json rows 63 to 65).
 */
function policyRecord(body, current, everyone, { userIds, userGroupIds }, { workspaceId, nextId }) {
    const { approve, negativeBalance: negative } = body, entries = body.automaticTimeEntryCreation ?? current?.automaticTimeEntryCreation ?? null;
    const timeUnit = current?.timeUnit ?? body.timeUnit;
    return {
        id: current?.id ?? nextId(), workspaceId, name: body.name, allowNegativeBalance: flag(body.allowNegativeBalance),
        negativeBalance: plain(negative) ? { amount: negative.amount, timeUnit: negative.timeUnit ?? timeUnit, period: negative.period ?? null,
            shouldReset: flag(negative.shouldReset) } : null,
        allowHalfDay: flag(body.allowHalfDay), archived: false, timeUnit, color: body.color ?? null, icon: body.icon ?? null,
        userIds, userGroupIds, everyoneIncludingNew: everyone,
        approve: { requiresApproval: flag(approve.requiresApproval), teamManagers: flag(approve.teamManagers),
            specificMembers: flag(approve.specificMembers), userIds: Array.isArray(approve.userIds) ? approve.userIds : [] },
        // live-time-off-entries.json rows 21 and 22.
        automaticAccrual: body.automaticAccrual ?? null, projectId: entries?.defaultEntities?.projectId ?? null, automaticTimeEntryCreation: entries,
        // No reply has this flag, so no recording shows what an update without it does to a policy whose balances expire.
        hasExpiration: body.hasExpiration === undefined && current?.hasExpiration ? undefined : flag(body.hasExpiration),
    };
}

// What Clockify returns of a policy that was made without these fields (live-policy-readers.json row 0, live-attendance-days.json row 11).
const policyDefaults = { allowNegativeBalance: false, negativeBalance: null, allowHalfDay: false, color: null, icon: null, automaticAccrual: null, projectId: null, automaticTimeEntryCreation: null };
/** The policy as an administrator reads it. One for everyone lists each user and group of the workspace (omissions-timeoff-owner.json row 18). */
const shownPolicy = ({ hasExpiration: _, ...policy }, { users, groups }) => ({
    ...policy, ...Object.fromEntries(Object.entries(policyDefaults).filter(([key]) => policy[key] === undefined)),
    ...(policy.everyoneIncludingNew === true && { userIds: listedInSetOrder(users), userGroupIds: groups.map(group => group.id) }),
});

const policyIcons = ["UMBRELLA", "SNOWFLAKE", "FAMILY", "PLANE", "STETHOSCOPE", "HEALTH_METRICS", "CHILDCARE", "LUGGAGE", "MONETIZATION", "CALENDAR"];
/** The refusal of a text outside the choices of a field (live-other-types.json rows 403, 422 and 426). Null counts as left out. */
const wrongChoice = (field, choices, body) => body[field] != null && !choices.includes(body[field]) &&
    refusal(400, 501, `You entered invalid value for field : '${field}'. Value must be from the following set: [${choices.join(", ")}]`);

/** A new policy or an update of one (live-policies.json rows 33 to 60 and 90). */
function writePolicy(create, { params, body }, ctx) {
    const { state, role } = ctx;
    if ((body.name ?? "") === "") return refusal(400, 501, "Name is required");
    // live-policy-writes.json rows 33 to 36. An update keeps the unit of the policy and says nothing about another one (rows 11 to 31).
    const { timeUnit = null } = body, smallLetters = create && !units.includes(timeUnit) && units.includes(String(timeUnit).toUpperCase());
    if (create && !units.includes(timeUnit) && !smallLetters) {
        return refusal(400, 501, "You entered invalid value for field : 'timeUnit'. Value must be from the following set: [DAYS, HOURS]");
    }
    if (!plain(body.approve)) return refusal(400, 501, "must not be null");
    const refused = limitOrRole(create ? "timeOffPolicies.create" : "timeOffPolicies.update", body, administers(role));
    if (refused) return refused === "unknown" ? undefined : refused;
    const current = create ? undefined : find(state.policies, params.policyId);
    if (!create && !current) return objectId(params.policyId) ? noPolicy(params.policyId) : unknownPolicy();
    if (create && body.archived === true) return outside("No recording creates an archived policy.", "body.archived");
    if (current?.archived) return outside("No recording updates an archived policy.", "seed.policies");
    if (body.automaticTimeEntryCreation === null && current?.automaticTimeEntryCreation) {
        return outside("No recording sends null for the automatic time entries of a policy that has them. An update without the field keeps them.", "body.automaticTimeEntryCreation");
    }
    // Row 52: an update leaves an unknown user out, and the policy may then hold nobody. A new policy is refused (live-leave-answers.json rows 66 and 67).
    // A new policy that is not for everyone takes active people from a filter without a status (reads-effect-e3-admin.json row 0).
    const { ids: named, status } = plain(body.users) ? body.users : {}, everyone = flag(body.everyoneIncludingNew);
    const statusless = create && !everyone && status === undefined && Array.isArray(named) && activePeople(named, ctx, "body.users.status")?.length === named.length;
    const userIds = assigned(body.users, state.users, "users", { drop: true, statusless }), userGroupIds = assigned(body.userGroups, state.groups, "userGroups");
    if (!userIds || !userGroupIds) return;
    const unknown = create ? (body.users?.ids ?? []).filter(id => !find(state.users, id)) : [];
    if (unknown.length > 1 || (unknown.length && (body.users.status !== "ALL" || everyone))) {
        return outside("A new policy with an unknown user is recorded only for one such user, with the status ALL and not for everyone.", "body.users.ids");
    }
    const blank = ["icon", "toilSyncMethod"].find(key => body[key] === "");
    if (blank) return outside("No recording has an empty " + blank + ".", "body." + blank);
    const nobody = !everyone && !body.users?.ids.length && !userGroupIds.length;
    return unless([
        body.archived === true && refusal(400, 400, "Updating policy status is not allowed"),
        nameTaken(state.policies, body.name, current) && refusal(400, 501, `Policy with name ${body.name} already exists.`),
        unknown.length > 0 && refusal(400, 501, `Invalid User IDs: [AbstractId[id=${unknown[0]}]]`),
        wrongChoice("icon", policyIcons, body),
        !create && wrongChoice("toilSyncMethod", ["ADD_NEW_USERS", "IGNORE_NEW_USERS", "REMOVE_USERS"], body),
        // A new policy is recorded with this text only for users: null (live-null-fields.json row 362).
        nobody && { ...refusal(400, 400, "At least one user or user group must be assigned"), inferred: create && body.users !== null },
        smallLetters && refusal(400, 400, "Policy time unit invalid or not provided. Should be of type [DAYS, HOURS]."),
    ], "body", success(create ? 201 : 200, create ? "live-policies.json#/rows/0" : "live-policies.json#/rows/35", () => {
        const record = policyRecord(body, current, everyone, { userIds: inSetOrder(userIds), userGroupIds }, ctx);
        if (current) Object.assign(current, record);
        else state.policies.push(record);
        return shownPolicy(record, state);
    }));
}

// The fields of every recorded policy that have no such value.
const policyFields = ["workspaceId", "name", "archived", "timeUnit", "userIds", "userGroupIds", "everyoneIncludingNew", "approve"];
/** Whether the policy has them all. A seed needs an ID, a name and `archived` only. */
const isWhole = policy => policyFields.every(key => policy[key] !== undefined);
// What a caller who does not administer reads as null, and a read of each of these roles.
const administratorsOnly = ["approve", "color", "icon", "automaticAccrual", "automaticTimeEntryCreation", "userIds", "userGroupIds"];
const readBy = { team_manager: "live-policy-readers.json#/rows/13", project_manager: "live-project-manager.json#/rows/18",
    member: "live-policy-readers.json#/rows/18" };

/** The people whom the seeded role of a team manager lists. Not every seed has the list. */
const managedPeople = ({ state, userId }) => find(state.users, userId)?.roles?.find(item => item?.role === "TEAM_MANAGER")?.entities;

/**
 * Whether a team manager reads a policy that does not hold the manager through one of its people. False when the manager manages none of
 * them, and when the seeded role does not list the people of the manager (mayManage): every recorded manager is refused such a policy. With
 * a managed person among them no recording shows the answer: undefined, with the reason.
 */
function readsThrough(people, ctx, where) {
    const managed = managedPeople(ctx) ? people.map(id => coversPerson(managedPeople(ctx), id, ctx.state.groups)) : [];
    if (managed.includes(undefined)) return;
    return managed.includes(true) ? outside("The policy holds a person whom this team manager manages, and not the manager. No recording shows what Clockify gives " +
        "the manager for such a policy. One read of it with the manager's key would show it.", where) : false;
}

/**
 * Whether the policy holds other people while the seed does not say whom this team manager manages. The manager may manage one of them, so
 * what the manager gets of the policy is inferred.
 */
const mayManage = (policy, ctx) => holdsRole(ctx.role, "team_manager") && !managedPeople(ctx) && members(policy, ctx.state).some(id => id !== ctx.userId);
/** The refusal of a policy, or of an ID without one, to a caller who does not administer. */
const noAccess = (policy, ctx) => ({ ...denied, inferred: policy !== undefined && mayManage(policy, ctx) });

/**
 * Whether a caller who does not administer reads the policy: it holds the caller, directly, through a group or because it holds
 * everyone, or the caller approves its requests (live-policy-readers.json, probe-reads-by-id.json). Undefined, with the reason, when only
 * people whom a team manager manages could give the manager the policy.
 */
function readsPolicy(policy, ctx, where) {
    const { state, role, userId } = ctx, people = members(policy, state);
    if (people.includes(userId) || policy.approve?.userIds?.includes(userId) === true) return true;
    return holdsRole(role, "team_manager") && (policy.approve?.teamManagers === true || readsThrough(people, ctx, where));
}

const policyStates = ["ACTIVE", "ARCHIVED", "ALL"];

/**
 * The policy as the caller sees it, null when the caller does not read it, or undefined with the reason. For who does not administer, the
 * flags of an archived policy and of a policy for everyone read false (live-time-off-details.json rows 8 to 19).
 */
function seenPolicy(policy, ctx, where) {
    const shown = shownPolicy(policy, ctx.state), reads = administers(ctx.role) || readsPolicy(policy, ctx, where);
    if (!reads) return reads === false ? null : undefined;
    return administers(ctx.role) ? shown : { ...shown, ...Object.fromEntries(administratorsOnly.map(key => [key, null])), archived: false, everyoneIncludingNew: false };
}

/** The policies with a status. A list without a status has the active ones. */
const withStatus = ({ state }, status = "ACTIVE") => state.policies.filter(policy => status === "ALL" || (policy.archived === true) === (status === "ARCHIVED"));

/** The policies of a list that the caller reads, as the caller sees them. */
export const readablePolicies = (ctx, status) => withStatus(ctx, status).map(policy => seenPolicy(policy, ctx, "seed.policies")).filter(Boolean);

/**
 * The policies of a list in Clockify's order: the active ones by name, then the archived ones by name (live-policy-writes.json row 32 and
 * capabilities-sweep-targets-time-off-20261214050522978.json row 67).
 */
export function inPolicyOrder(rows, state) {
    const [active, archived] = [false, true].map(flag =>
        byName(rows.filter(({ id }) => (find(state.policies, id).archived === true) === flag), row => row.name, "seed.policies"));
    return active && archived && [...active, ...archived];
}

// A list that each role got.
const policiesFor = { owner: "live-policies.json#/rows/2", admin: "live-policies.json#/rows/8", team_manager: "live-policies.json#/rows/14",
    project_manager: "live-project-manager.json#/rows/17", member: "live-policies.json#/rows/20" };

/** The answer to the query of a list: a success, whose rows emulator-records.mjs pages, or Clockify's refusal (live-policies.json rows 2 to 32). */
function listPolicies({ query }, ctx) {
    const { name, status, "page-size": size } = query;
    if (!onlyQuery(query, "name", "status", "page", "page-size")) return;
    if (name === "") return outside("No recording asks for policies with an empty name.", "query.name");
    if (Number(size) < 1) return outside("No recording asks for policies with a page size below 1.", "query.page-size");
    // The list leaves out a policy when no recording or no seed shows that a team manager reads it, and a field that the seed leaves out. It then says that
    // its body is inferred.
    const wrong = pageRefusals(query), [inferred] = explained(() => withStatus(ctx, status).some(policy => {
        const shown = seenPolicy(policy, ctx, "seed.policies");
        return shown ? !isWhole(shown) : shown === undefined || mayManage(policy, ctx);
    }));
    return wrong && unless([...wrong, status !== undefined && !policyStates.includes(status) && refusal(400, 501,
        `You entered invalid value for field : 'status'. Value must be from the following set: [${policyStates.join(", ")}]`)],
    "query", success(200, policiesFor[ctx.role], undefined, inferred));
}

function policies(verb, { params, body }, ctx) {
    const { state, role } = ctx;
    if (verb === "create" || verb === "update") return writePolicy(verb === "create", { params, body }, ctx);
    const policy = find(state.policies, params.policyId);
    if (verb === "get") {
        const shown = policy ? seenPolicy(policy, ctx, "path.policyId") : null;
        if (shown === undefined) return;
        if (!shown) return !objectId(params.policyId) && !policy ? unknownPolicy() : administers(role) ? noPolicy(params.policyId) : noAccess(policy, ctx);
        const absent = policyFields.find(key => shown[key] === undefined);
        if (absent) return outside("The seeded policy has no field " + absent + ", which Clockify always returns.", "seed.policies");
        return success(200, readBy[role] ?? "omissions-timeoff-owner.json#/rows/18", shown);
    }
    if (verb === "updateStatus") {
        if (text(body.status) && !policyStates.includes(body.status)) {
            return refusal(400, 3002, `JSON parse error: Cannot deserialize value of type \`PolicyStatus\` from String "${body.status}": ` +
                "not one of the values accepted for Enum class: [ALL, ARCHIVED, ACTIVE]");
        }
        if (!administers(role)) return denied;
        if (!policy) return objectId(params.policyId) ? noPolicy(params.policyId) : unknownPolicy();
        if (!["ACTIVE", "ARCHIVED"].includes(body.status)) return refusal(400, 400, "Invalid status");
        return success(200, "live-policies.json#/rows/74", () => shownPolicy(Object.assign(policy, { archived: body.status === "ARCHIVED" }), state));
    }
    if (!administers(role)) return denied;
    if (!policy) return objectId(params.policyId) ? noPolicy(params.policyId) : unknownPolicy();
    if (!policy.archived) return refusal(400, 400, "Policy must be archived in order to be deleted");
    return success(200, "effects-m-gap2.json#/rows/131", () => {
        state.policies.splice(state.policies.indexOf(policy), 1);
        return null;
    });
}

/** What an assignment gives its user. The `balance` of a reply is what the requests of the user leave of it. */
const granted = row => Number(row?.accrued ?? row?.balance) || 0;

/** The assignment whose dates hold the whole period, null when no assignment has any of its days, or undefined with the reason. */
function assignmentFor(rows, { start, end } = {}, where) {
    const [from, to] = [start, end].map(Date.parse), touched = rows.map(row => [row, Date.parse(row.dateRange?.start), Date.parse(row.dateRange?.end)])
        .filter(([, first, last]) => !(to < first || from > last));
    if (!touched.length) return null;
    const [[row, first, last]] = touched;
    return touched.length === 1 && from >= first && to <= last ? row :
        outside("A request is recorded only when the dates of one balance hold all its days, or when no balance has any of them.", where);
}

/**
 * What the assignments of the policy give the user (`total`), what the requests use, how much of that no assignment covers, and what is
 * `left` of an assignment. When the balances expire, a request takes its time from the assignment whose dates hold it, or from none
 * (live-balances-that-expire.json rows 16 to 31). Undefined, with the reason, for requests that no recording shows.
 */
function balanceOf({ id }, userId, state) {
    const rows = assignedTo(id, userId, state).filter(row => granted(row) !== 0), requests = state.timeOffRequests.filter(row =>
        row.policyId === id && row.userId === userId && ["PENDING", "APPROVED"].includes(row.status?.statusType));
    const sum = (list, value) => list.reduce((all, row) => all + value(row), 0), time = row => row.balanceDiff ?? 0;
    const total = sum(rows, granted), used = sum(requests, time), ending = rows.some(row => plain(row.dateRange));
    if (!ending) return { rows, ending, total, used, uncovered: Math.max(used - total, 0), left: row => Math.max(granted(row) - used, 0) };
    const sources = requests.map(row => assignmentFor(rows, row.timeOffPeriod?.period, "seed.timeOffRequests"));
    const takenFrom = source => sum(requests.filter((_, index) => sources[index] === source), time);
    if (sources.includes(undefined)) return;
    if (rows.some(row => takenFrom(row) > granted(row))) return outside("No recording shows a request that takes more than the balance of its days has left.", "seed.timeOffRequests");
    // The recorded requests were approved at once.
    return { rows, ending, total, used, uncovered: takenFrom(null), left: row => granted(row) - takenFrom(row), inferred: requests.some(row => row.status.statusType === "PENDING") };
}

// reads-r13-admin.json rows 29 and 30: 4 hours used without a balance show balance 0 and negativeBalanceUsed 4. The ID stays the same for a
// policy and a person.
function balanceRow(policy, userId, { total, used, uncovered }, { state, workspaceId }) {
    const limited = policy.allowNegativeBalance === true && plain(policy.negativeBalance);
    return { id: createHash("sha256").update(policy.id + userId).digest("hex").slice(0, 24), workspaceId, policyId: policy.id, policyName: policy.name, policyTimeUnit: policy.timeUnit,
        negativeBalanceLimit: limited, negativeBalanceAmount: limited ? policy.negativeBalance.amount : 0, policyArchived: policy.archived === true,
        userId, userName: find(state.users, userId)?.name ?? "", balance: total - used + uncovered, negativeBalanceUsed: uncovered, used, total };
}

const HOUR = 3_600_000, wholePeriod = "body.timeOffPeriod.period", fullTime = /T\d\d:\d\d:\d\d(?:\.\d{3})?(?:Z|[+-]\d\d:\d\d)$/;
const weekend = date => [0, 6].includes(new Date(date).getUTCDay());
const instantOf = (date, time, zone) => stamp(wallClockInstant(date + "T" + time, zone));
const noDays = refusal(400, 400, "Value for number of days is not allowed");
const noDate = refusal(400, 501, "Please make sure that 'date' is in the following format: YYYY-MM-DD%n Example: 2025-12-03");
const noTime = refusal(400, 400, "Please make sure that the datetime is in following format: yyyy-MM-ddThh:mm:ssZ%n Example: 2018-11-29T13:00:46Z.");

const notWorking = refusal(400, 400, "Requested start or end date are non-working days");
const noWork = refusal(400, 400, "Can't request 0 days off (all selected dates in the request are either weekends or holidays)");
const notOneOf = values => refusal(400, 501, "You entered invalid value for field : 'You entered invalid value for enum type.'. " +
    `Value must be from the following set: [${values.join(", ")}]`);
const zoneOf = user => user.settings?.timeZone ?? "UTC";

/** The days from the first to the last one, and those that are neither at a weekend nor a holiday of the person, with their number. */
export function daysOff(first, last, user, state) {
    const dates = Array.from({ length: (Date.parse(last) - Date.parse(first)) / (24 * HOUR) + 1 },
        (_, index) => new Date(Date.parse(first) + index * 24 * HOUR).toISOString().slice(0, 10));
    const holidays = holidaysOf(user.id, state).flatMap(row => datesBetween(first, last, row));
    const worked = dates.filter(date => !weekend(date) && !holidays.some(({ startDate, endDate }) => startDate <= date && date <= endDate));
    return { dates, worked, working: worked.length };
}

/**
 * A request in days. Clockify counts `days` from the start and does not read the end. The period runs from midnight to midnight in the time
 * zone of the person, and only the working days count (live-time-off.json rows 7 to 30, live-time-off-details.json rows 21 to 27). It looks
 * at `days` before the start. A start with a time is no date (live-time-off-days-with-time.json row 13).
 */
function inDays({ start, end, days }, user, state) {
    if (days === undefined || days === null || days === 0) return { refused: noDays };
    if (!Number.isSafeInteger(days) || days < 0 || days > 366) return outside("The number of days is recorded only as a whole number, from 0 to a few days.", wholePeriod + ".days");
    if (!day(start)) return { refused: noDate };
    if (end !== undefined && end !== null && !day(end)) return outside("With a number of days, the end is recorded only as a date, which Clockify does not read.", wholePeriod + ".end");
    const last = new Date(Date.parse(start) + (days - 1) * 24 * HOUR).toISOString().slice(0, 10), { dates, working } = daysOff(start, last, user, state);
    // live-time-off-more.json rows 12 to 15.
    if (weekend(start) || weekend(last)) return { refused: notWorking };
    return working ? { dates, balanceDiff: working, period: { start: instantOf(start, "00:00:00", zoneOf(user)), end: instantOf(last, "23:59:59", zoneOf(user)) } } :
        { refused: noWork };
}

/**
 * A request in hours. Clockify takes the time of the day of the start and of the end, both in the time zone of the person, and counts the
 * hours between them on each working day (live-time-off-details.json rows 41 to 50, live-time-off-more.json rows 16 to 33). It ignores `days`.
 */
function inHours({ start, end }, user, state) {
    const times = [start, end], [from, to] = times.map(Date.parse);
    // live-more-time-forms.json rows 301 to 304: a start without seconds, without a zone, with +0200 or without a time. The refusal does not name the field.
    const cut = times.map(time => /^\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?:Z|:\d\d(?:[+-]\d{4})?))?$/.test(time) && inCalendar(time));
    if (cut[0] && (cut[1] || (instant(end) && fullTime.test(end)))) return { refused: noTime };
    if (!times.every(time => fullTime.test(time) && instant(time) && inCalendar(time))) {
        return outside("A request in hours is recorded only with a start and an end such as 2027-06-10T08:00:00Z.", wholePeriod);
    }
    const [first, last] = [from, to].map(time => localTime(time, zoneOf(user))), clock = time => Date.parse("1970-01-01T" + time.slice(11) + "Z");
    const hours = (clock(last) - clock(first)) / HOUR, [firstDay, lastDay] = [first, last].map(time => time.slice(0, 10));
    const rest = (to - from) % (HOUR / 2), uneven = rest !== 0, off = weekend(firstDay) || weekend(lastDay);
    // Both times may have the same seconds or milliseconds (live-leave-answers.json rows 62 and 64). A period until 23:59:59 is refused, so
    // Clockify does not round up. Whether it drops a rest below a minute is open.
    if (uneven && Math.abs(rest) < 60_000) return outside("No recording has a period that is less than a minute longer than whole half hours.", wholePeriod);
    if (off && (uneven || to < from)) return outside("No recording shows whether Clockify names the weekend first or the two times.", wholePeriod);
    // Rows 50 and 79, and live-attendance-more.json rows 18 and 51: both come before the order of the two times.
    if (uneven) return { refused: refusal(400, 400, "Only half hour and full hour periods are allowed") };
    if (off) return { refused: notWorking };
    if (hours <= 0) return { refused: refusal(400, 400, "Start datetime can not be after end datetime") };
    if (firstDay > lastDay) return outside("No recording ends a request in hours on a day before its start.", wholePeriod);
    const { dates, working } = daysOff(firstDay, lastDay, user, state);
    return working ? { dates, balanceDiff: hours * working, period: { start: stamp(from), end: stamp(to) } } : { refused: noWork };
}

/** Clockify's refusal of the fields for half a day, or false (live-time-off-details.json rows 36, 37 and 40). Undefined, with the reason, for an unrecorded one. */
function wrongHalf({ isHalfDay, halfDayPeriod, ...rest }) {
    const other = Object.keys(rest).find(key => key !== "period"), where = "body.timeOffPeriod.", periods = ["FIRST_HALF", "SECOND_HALF", "NOT_DEFINED"];
    if (other) return outside("No recording requests time off with " + other + ".", where + other);
    if (isHalfDay !== undefined && typeof isHalfDay !== "boolean") return outside("This field is recorded only as true or false.", where + "isHalfDay");
    if (halfDayPeriod === "NOT_DEFINED" || (halfDayPeriod !== undefined && !text(halfDayPeriod))) {
        return outside("A half of the day is recorded only as FIRST_HALF or SECOND_HALF.", where + "halfDayPeriod", periods.slice(0, 2));
    }
    if (halfDayPeriod !== undefined && !periods.includes(halfDayPeriod)) return notOneOf(periods);
    return (isHalfDay === true) !== (halfDayPeriod !== undefined) && refusal(400, 400, "Half day period is invalid");
}

/**
 * The half of the day as the reply shows it. The day starts at 09:00 in the time zone of the person and is as long as the person works. Over
 * several days the hours run from the half of the first day to the half of the last one (live-time-off-details.json rows 32 to 38 and 62 to
 * 68, live-time-off-more.json rows 56 to 62).
 */
function halfOf({ isHalfDay, halfDayPeriod }, dates, user, { state, workspace }) {
    if (!isHalfDay) return { halfDay: false, halfDayPeriod: "NOT_DEFINED", halfDayHours: null };
    const works = workingTime(user.id, state, workspace.workspaceSettings), half = halfDayPeriod === "SECOND_HALF" ? 1 : 0;
    const at = (date, halves) => stamp(wallClockInstant(date + "T09:00:00", zoneOf(user)) + halves * works.seconds * 500);
    return typeof works === "string" ? undefined : { halfDay: true, halfDayPeriod, halfDayHours: { start: at(dates[0], half), end: at(dates.at(-1), half + 1) } };
}

/** Whether none of these balances has passed its last day, or undefined with the reason. */
const unended = (rows, now) => !rows.some(row => Date.parse(row.dateRange?.end) < now) || outside("No recording reads a balance after its last day.", "seed.balanceAssignments");

/**
 * Whether a request takes more than the policy allows, or undefined with the reason. When the balances expire, `period` is the one of the
 * request, and only the balance whose dates hold it counts, also when another balance has time left (live-balances-that-expire.json rows 16 to 50).
 */
function exceedsBalance(policy, { rows, total, used, left }, period, balanceDiff) {
    const limit = !policy.allowNegativeBalance ? 0 : plain(policy.negativeBalance) ? policy.negativeBalance.amount : Infinity;
    if (!period) return total - used - balanceDiff < -limit;
    const source = assignmentFor(rows, period, "body.timeOffPeriod"), rest = (source ? left(source) : 0) - balanceDiff;
    if (source === undefined || rest >= 0 || !limit) return source === undefined ? undefined : rest < 0;
    return source || limit !== Infinity ? outside("When balances expire and may be negative, a request is recorded only within the balance of its days, " +
        "or for days that no balance has and without a limit.", "seed.policies") : false;
}

/**
 * What the page's edit of a request to another period leaves, or undefined with the reason. Its working days, or its hours on each of them, count as in a new
 * request. No recording edits a request, so the twin keeps a period that a new one may not have, such as one that ends at a weekend.
 */
export function movedRequest(record, { start, days = 1, end = day(start) ? new Date(Date.parse(start) + (days - 1) * 24 * HOUR).toISOString().slice(0, 10) : start }, ctx) {
    const { state } = ctx, user = find(state.users, record.userId), policy = find(state.policies, record.policyId), { halfDay, halfDayPeriod } = record.timeOffPeriod ?? {};
    if (!user) return outside("The seed does not hold the person of this request.", "seed.users");
    if (record.status?.statusType === "APPROVED" && policy?.automaticTimeEntryCreation?.enabled) {
        return outside("The twin does not move the automatic time entries of an approved request.", "seed.timeOffRequests");
    }
    const [from, to] = [[start, "00:00:00"], [end, "23:59:59"]].map(([time, clock]) => instant(time) ? Date.parse(day(time) ? instantOf(time, clock, zoneOf(user)) : time) : NaN);
    const byHours = (record.timeUnit ?? policy?.timeUnit) === "HOURS", [first, last] = from < to ? [from, to].map(time => localTime(time, zoneOf(user)).split("T")) : [];
    const hours = first && (Date.parse("1970-01-01T" + last[1] + "Z") - Date.parse("1970-01-01T" + first[1] + "Z")) / HOUR;
    if (!first || (byHours && hours <= 0)) return outside("Give the period a start and an end after it, each as a date or an instant.", wholePeriod);
    const { dates, working } = daysOff(first[0], last[0], user, state), half = halfOf({ isHalfDay: halfDay, halfDayPeriod }, dates, user, ctx);
    const balanceDiff = working * (byHours ? hours : halfDay ? 0.5 : 1);
    return half && { timeOffPeriod: { period: { start: stamp(from), end: stamp(to) }, ...half }, balanceDiff,
        ...(record.balance !== undefined && { balance: record.balance + (record.balanceDiff ?? 0) - balanceDiff }) };
}

function submit({ params, body }, ctx) {
    const { state, userId, role, workspaceId, nextId, now } = ctx, { timeOffPeriod, note = null } = body, asked = timeOffPeriod?.period;
    const target = params.userId ?? userId, forUser = params.userId !== undefined, itself = target === userId;
    // live-empty-texts.json rows 251 to 258: the request of a person for itself takes each of these notes.
    const noNote = forUser && (note === null || (typeof note === "string" && !note.trim())) && refusal(400, 400, "Note is mandatory");
    // Rows 28, 37 and 63: Clockify looks for the period before the role.
    if ((timeOffPeriod ?? null) === null || (plain(timeOffPeriod) && (asked ?? null) === null)) return refusal(400, 501, "must not be null");
    if (!plain(asked)) return outside("The period of a request is recorded only as an object.", "body.timeOffPeriod");
    if (forUser && itself && !administers(role) && role !== "member") return outside("This role is recorded only with a request for another user.", "path.userId");
    if (forUser && !itself) {
        const allowed = actsFor(ctx, target);
        if (allowed === false && noNote) return outside("No recording shows whether Clockify checks the role or the note first.", "body.note");
        if (allowed !== true) return allowed === false ? denied : undefined;
    }
    if (noNote && itself) return outside("This request is recorded without a note only for another user.", "body.note");
    const policy = find(state.policies, params.policyId), user = find(state.users, target);
    if (!policy && !objectId(params.policyId)) return unknownPolicy();
    if (!policy || !user) {
        // Rows 38 to 44 and 58 to 68.
        if (forUser && administers(role)) return unless([!policy && noPolicy(params.policyId), !user && refusal(404, 501, `USER with ID '${target}' not found`), noNote], "path");
        return role === "project_manager" || !itself ? outside("An unknown policy in this request is not recorded for this role.", "path.policyId") : denied;
    }
    if (!onWeekdays(target, ctx, "Time off is")) return;
    if (note !== null && typeof note !== "string") return outside("The note of a request is recorded only as text.", "body.note");
    if (!dated(state)) return;
    const active = activePeople([target], ctx, "path.userId"), sums = balanceOf(policy, target, state), flag = expires(policy), ending = flag || sums?.ending;
    if (!active || !sums || flag === undefined || !unended(sums.rows, now)) return;
    const request = (policy.timeUnit === "HOURS" ? inHours : inDays)(asked, user, state), noHalves = timeOffPeriod.isHalfDay === true && !policy.allowHalfDay;
    const wrong = wrongHalf(timeOffPeriod);
    if (!request || wrong === undefined) return;
    const half = request.refused || wrong || noHalves ? {} : halfOf(timeOffPeriod, request.dates, user, ctx);
    if (!half) return;
    const balanceDiff = request.balanceDiff * (half.halfDay ? 0.5 : 1), balance = sums.total - sums.used - balanceDiff;
    const tooMuch = !request.refused && exceedsBalance(policy, sums, ending && request.period, balanceDiff);
    // Without an approver the request is approved at once.
    const writeEntries = policy.approve?.requiresApproval || request.refused || wrong || noHalves ? () => undefined :
        entriesOfApproval({ userId: target, timeUnit: policy.timeUnit, timeOffPeriod: { period: request.period, ...half } }, policy, ctx);
    return unless([
        request.refused,
        policy.archived && refusal(400, 400, "Policy is archived."),
        !members(policy, state).includes(target) && denied,
        !active.length && refusal(400, 400, "Can't request time off for inactive user."),
        wrong,
        noHalves && refusal(400, 400, "Half day time off is only available for policies with Days as time unit"),
        tooMuch && refusal(400, 400, "Insufficient time off balance"),
        noNote,
    ], "body", tooMuch !== undefined && writeEntries && success(200, ending ? "live-balances-that-expire.json#/rows/16" : "live-time-off.json#/rows/" + (forUser ? 45 : 7), () => {
        const { name: caller = "" } = find(state.users, userId) ?? {}, record = {
            id: nextId(), workspaceId, policyId: policy.id, policyName: policy.name, timeUnit: policy.timeUnit, userId: target, userName: user.name ?? "",
            userEmail: user.email ?? "", userTimeZone: user.settings?.timeZone ?? "UTC", timeOffPeriod: { period: request.period, ...half }, note,
            status: { statusType: policy.approve?.requiresApproval ? "PENDING" : "APPROVED", changedByUserId: null, changedByUserName: caller,
                changedForUserName: user.name ?? "", changedAt: null, changedAtTimeZone: null, note: null },
            balanceDiff, createdAt: new Date(now).toISOString(), balance, requesterUserId: userId, requesterUserName: caller,
        };
        state.timeOffRequests.push(record);
        writeEntries(record.id);
        return record;
    }, ending && policy.approve?.requiresApproval === true));
}

// The replies to a withdrawal and to a status change leave these fields out (reads-r13-admin.json row 31, live-balances.json row 172).
const createdOnly = ["policyName", "timeUnit", "userName", "userEmail", "userTimeZone", "balance", "requesterUserId", "requesterUserName"];
const changedReply = record => Object.fromEntries(Object.entries(record).filter(([key]) => !createdOnly.includes(key)));

const requestOf = ({ requestId, policyId }, state) => state.timeOffRequests.find(row => row.id === requestId && row.policyId === policyId);

/** A withdrawal deletes the request (live-time-off.json rows 116 to 141). */
function withdraw({ params }, ctx) {
    const { state, role, userId, now } = ctx;
    const malformed = malformedId(params.requestId, "path.requestId");
    if (malformed) return refusedId(malformed); // Row 141.
    // An ID that names no request, one of another policy or one that is withdrawn already.
    const record = requestOf(params, state), status = record?.status?.statusType;
    if (!record) return denied;
    if (record.userId !== userId && !administers(role)) {
        if (role !== "team_manager") return denied;
        // capabilities-sweep-targeted-task-billable-core8-hooks-20261216055344706.json row 168: for a managed user.
        const managed = manages(ctx, record.userId);
        if (managed !== true) return managed === false ? denied : undefined;
    }
    if (status === "APPROVED") {
        if (!administers(role)) {
            const { start, end } = record.timeOffPeriod?.period ?? {}, times = [Date.parse(start), Date.parse(end), now];
            if (times.some(Number.isNaN)) return outside("The seeded request has no period with a start and an end, which Clockify always returns.", "seed.timeOffRequests");
            const [first, last, today] = times.map(time => localDate(time, zoneOf(find(state.users, record.userId) ?? {})));
            // Clockify refuses the member like a stranger when the days have passed (live-time-off-more.json rows 66 to 75). The owner gets the other text.
            if (first < today) {
                return role === "member" && last < today ? denied :
                    outside("An approved request that has begun is recorded only for a member, and only after its last day.", "seed.timeOffRequests");
            }
        }
        return refusal(400, 400, "Approved time off requests cannot be withdrawn");
    }
    if (status === "REJECTED") return refusal(400, 400, "Rejected time off requests cannot be withdrawn");
    if (status !== "PENDING") return outside("No recording withdraws a request with this status.", "seed.timeOffRequests");
    return success(200, "reads-r13-admin.json#/rows/31", () => {
        state.timeOffRequests.splice(state.timeOffRequests.indexOf(record), 1);
        // The reply keeps the status that the request had.
        return changedReply(record);
    });
}

/** Whether the policy names the caller as the one who decides (live-other-roles.json rows 46 to 61), or undefined with the reason. */
function isNamed(record, { state, role, userId }) {
    const { specificMembers, userIds } = find(state.policies, record.policyId)?.approve ?? {};
    if (!userIds?.includes(userId)) return false;
    if (record.userId === userId) return outside("No recording shows a named person who decides about its own request.", "seed.timeOffRequests");
    return (specificMembers === true && role !== "project_manager") ||
        outside("A named person is recorded only in a policy with specificMembers, and as a team manager or a member.", "seed.policies");
}

/** The policy of a request or a balance assignment. A deleted policy leaves both behind, and Clockify's next answer about them is not recorded. */
const policyOf = ({ policyId }, state) => find(state.policies, policyId) ??
    outside("No recording changes a request or a balance of a policy that is gone. Put policy " + policyId + " into the seed, or do not delete it before.", "seed.policies");

/** An approval or a rejection (live-time-off.json rows 95 to 114). An approved request can be rejected later. */
function changeStatus({ params, body }, ctx) {
    const { state, role, userId, now } = ctx, approve = body.status === "APPROVED";
    if (!approve && body.status !== "REJECTED") {
        return notOneOf(["APPROVED", "REJECTED"]);
    }
    const malformed = malformedId(params.requestId, "path.requestId");
    if (malformed) return administers(role) ? refusedId(malformed) : outside("A malformed ID in this request is recorded only for the owner.", "path.requestId");
    if (body.note !== undefined && body.note !== null && typeof body.note !== "string") return outside("The note of a decision is recorded only as text.", "body.note");
    const record = requestOf(params, state), status = record?.status?.statusType;
    if (!record) return denied;
    const decides = administers(role) || isNamed(record, ctx);
    if (decides === undefined) return;
    if (!decides && role !== "team_manager") return denied;
    if (!decides) {
        const managed = manages(ctx, record.userId), approver = find(state.policies, record.policyId)?.approve?.teamManagers === true;
        if (managed === undefined) return;
        if (!managed && !approver) return denied;
        if (!managed || !approver) return outside("A team manager is recorded only for a managed user and a policy that team managers approve, or with neither.", "seed.policies");
    }
    if (approve && status === "APPROVED") return refusal(400, 400, "This request has already been approved");
    if (approve && status === "REJECTED") return refusal(400, 400, "Rejected requests can't be approved");
    if (status !== "PENDING" && status !== "APPROVED") return outside("No recording rejects a rejected request.", "seed.timeOffRequests");
    const policy = policyOf(record, state);
    if (!policy) return;
    const changeEntries = (approve ? entriesOfApproval : entriesOfRejection)(record, policy, ctx);
    return changeEntries && success(200, "live-time-off.json#/rows/" + (approve ? 97 : 98), () => {
        changeEntries(record.id);
        const caller = find(state.users, userId);
        // Clockify drops the note of an approval. A rejection without a note has an empty one.
        record.status = { ...record.status, statusType: body.status, changedByUserId: userId, changedByUserName: caller?.name ?? "",
            changedAt: new Date(now).toISOString(), changedAtTimeZone: caller?.settings?.timeZone ?? "UTC", note: approve ? null : body.note ?? "" };
        return changedReply(record);
    });
}

const deleted = new WeakMap();
/** The balance assignment that the caller deleted: Clockify answers a second deletion like the first. */
export const deletedAssignment = (state, id) => deleted.get(state)?.get(id);
/** Whether the user and the policy of the path are those of the balance assignment. */
const ownPath = (row, params) => (row.userId === params.userId && row.policyId === params.policyId) ||
    outside("A balance assignment is recorded only with its own user and policy in the path.", row.userId === params.userId ? "path.policyId" : "path.userId");

const sameDates = (one, other) => ["start", "end"].every(key => Object.is(Date.parse(one?.[key]), Date.parse(other?.[key])));
/** The assignments of the policy for the user. */
const assignedTo = (policyId, userId, state) => state.balanceAssignments.filter(row => row.policyId === policyId && row.userId === userId);

/**
 * Adds to the balance that the policy gives the user, down to 0 at the least. A user has one assignment for a policy, or one for each period
 * when its balances expire (live-leave-answers.json rows 45 to 60). With a balance of 0 no list shows it, and with a later value it is there
 * again under the same ID (live-balance-changes.json rows 11 to 49).
 */
function addBalance(policyId, userId, amount, dateRange, { state, workspaceId, nextId }) {
    const row = assignedTo(policyId, userId, state).find(item => sameDates(item.dateRange, dateRange)), balance = Math.max(granted(row) + amount, 0);
    if (row) row.balance = row.accrued = balance;
    else state.balanceAssignments.push({ id: nextId(), workspaceId, policyId, userId, balance, accrued: balance, dateRange });
}

/** A number of a balance, or undefined with the reason. A missing one and null add nothing (live-balances.json rows 18 and 140, live-null-fields.json rows 389 to 395). */
const amount = (value, name) => (value ?? null) === null ? 0 : typeof value === "number" && Number.isFinite(value) ? value :
    outside("A balance is recorded only as a number.", "body." + name);

/** The users of a balance write, or undefined with the reason. Clockify leaves out an ID that the workspace does not have (live-balances.json rows 22 and 119). */
function balanceUsers(ids, policy, ctx) {
    const { state } = ctx, known = members(policy, state), found = ids.filter(id => find(state.users, id));
    if (ids.every(objectId) && found.every(id => known.includes(id) && membershipState(id, ctx) === "ACTIVE")) return found;
    return outside("A balance is recorded only for active users of the policy.", "body.userIds");
}

/** Whether the balances of the policy expire, or undefined with the reason. */
const expires = policy => "hasExpiration" in policy && policy.hasExpiration === undefined ?
    outside("The policy was updated without hasExpiration. No recording shows whether its balances still expire.", "seed.policies") : policy.hasExpiration === true;

/** Whether each balance that the users have of the policy is of its kind, with dates or without, or undefined with the reason. */
const oneKind = (policy, users, { state }) => users.every(id => assignedTo(policy.id, id, state).every(row => granted(row) === 0 || plain(row.dateRange) === (policy.hasExpiration === true))) ||
    outside("No recording gives a person balances with and without dates for one policy.", "seed.policies");

/**
 * The dates of a new value when the balances of the policy expire: from today to the same day of the next year (live-leave-answers.json row
 * 60). Undefined, with the reason, on 29 February and when today is another day for one of the users or for the caller.
 */
function yearFromToday(users, { state, userId, now }) {
    const zones = ["UTC", ...users.map(id => zoneOf(find(state.users, id)))], [start, ...others] = [...zones, zoneOf(find(state.users, userId))].map(zone => localDate(now, zone));
    const end = Number(start.slice(0, 4)) + 1 + start.slice(4), where = "body.userIds";
    if (others.some(date => date !== start) || !inCalendar(end)) return outside("No recording gives a new value on 29 February, or when today is not the same day for everybody.", where);
    return storedRange({ start, end }, zones, where);
}

/**
 * Adds the value to the balance of each person (live-balances.json rows 8 to 29, omissions-balances-owner.json rows 4 to 17). It may take time
 * that a request uses, and the request stays (live-used-balances.json rows 10 to 108).
 */
function updateBalances({ params, body }, ctx) {
    const { state, role } = ctx;
    if (!Array.isArray(body.userIds) || !body.userIds.length) return refusal(400, 501, "must not be empty");
    const refused = limitOrRole("balances.update", body, administers(role));
    if (refused) return refused === "unknown" ? undefined : refused;
    const policy = find(state.policies, params.policyId), value = amount(body.value, "value");
    if (!policy) return objectId(params.policyId) ? noPolicy(params.policyId) : unknownPolicy();
    const users = balanceUsers(body.userIds, policy, ctx), ending = expires(policy);
    if (value === undefined || !users || ending === undefined || !oneKind(policy, users, ctx)) return;
    if (ending && value <= 0) return outside("A new value of a balance that expires is recorded only above 0.", "body.value");
    const dates = ending ? yearFromToday(users, ctx) : null;
    return dates === undefined ? undefined : success(204, ending ? "live-leave-answers.json#/rows/56" : "live-balances.json#/rows/8", () => {
        for (const id of users) addBalance(policy.id, id, value, dates, ctx);
        return null;
    });
}

// What each sort of a balance list compares.
const balanceSorts = { USER: "userName", POLICY: "policyName", USED: "used", BALANCE: "balance", TOTAL: "total" };
// The rows that show a list of a policy and one of a person to each role.
const balancesShown = { owner: [31, 33], admin: [36, 38], team_manager: [41, 43], member: [46, 48], project_manager: [20, 21] };
const balancesTo = (role, which) => (role === "project_manager" ? "live-project-manager" : "live-balances") + ".json#/rows/" + balancesShown[role][which];
/**
 * The answer to a team manager who reads the balances (row 67) or the assignments (row 409) of a managed person. The recording shows the
 * status and no balance, so what the reply says of the person is inferred from the reads of the own balance. That this manager manages the
 * person, the owner, is in capabilities-sweep-combined-managed-manager-edit-20261216045216439.json row 44.
 */
const ofManaged = (row, body) => success(200, "spec/evidence/cassettes/elevation/capabilities-sweep-project-creation-domains-20261216050220303.json#/rows/" + row, body, true);

/**
 * The balances of a policy or of a person that the caller may read: `{ rows }`, `{ refused }`, or undefined with the reason. Who does not
 * administer reads the own balance, and a team manager also those of the people that it manages: `managed` says that they are there
 * (reads-role-team-manager-nulls.json row 38; reads-role-team-manager-paging.json rows 49 and 50). An archived policy keeps its balances and
 * its place in the list (live-leave-answers.json rows 34 to 42).
 */
function balancesOf(action, { policyId, userId: person }, ctx) {
    const { state, role, userId, now } = ctx, ofUser = action === "balances.getForUser", policy = find(state.policies, policyId);
    let pairs, unlisted = false;
    if (!objectId(ofUser ? person : policyId)) return outside("No recording reads balances with a malformed ID.", ofUser ? "path.userId" : "path.policyId");
    if (ofUser) {
        const allowed = person === userId || actsFor(ctx, person);
        if (allowed !== true) return allowed === false ? { refused: denied } : undefined;
        pairs = state.policies.filter(item => members(item, state).includes(person)).map(item => [item, person]);
    } else {
        if (!policy && role === "project_manager") return outside("An unknown policy in this request is not recorded for this role.", "path.policyId");
        const held = policy ? members(policy, state) : [];
        if (!administers(role) && !held.includes(userId)) {
            return holdsRole(role, "team_manager") && readsThrough(held, ctx, "path.policyId") === undefined ? undefined : { refused: noAccess(policy, ctx) };
        }
        // Without the list of its people a team manager gets the own balance, and the reply says that it is inferred.
        unlisted = policy !== undefined && mayManage(policy, ctx);
        const allowed = held.map(id => id === userId || (!unlisted && actsFor(ctx, id)));
        if (allowed.includes(undefined)) return;
        const people = activePeople(held.filter((_, index) => allowed[index]), ctx, "seed.users");
        if (!people) return;
        pairs = people.map(id => [policy, id]);
    }
    const sums = pairs.map(([item, id]) => balanceOf(item, id, state));
    if (sums.includes(undefined) || !unended(sums.flatMap(({ rows }) => rows), now)) return;
    return { rows: pairs.map(([item, id], index) => balanceRow(item, id, sums[index], ctx)), inferred: unlisted || sums.some(({ inferred }) => inferred),
        managed: !administers(role) && (ofUser ? person !== userId : pairs.length > 1) };
}

/** The answer to the query of a balance list: a success, whose rows balanceRows gives, or Clockify's refusal (live-balances.json rows 31 to 88). */
function listBalances(action, { params, query }, ctx) {
    const { sort, "sort-order": order } = query, pages = pageRefusals(query), unknown = sort !== undefined && !balanceSorts[sort];
    if (!pages || !onlyQuery(query, "page", "page-size", "sort", "sort-order")) return;
    if (order === undefined ? balanceSorts[sort] : !["ASCENDING", "DESCENDING"].includes(order) || sort === undefined) {
        return outside("A sort of this list is recorded only together with the sort-order ASCENDING or DESCENDING.", "query.sort-order");
    }
    const read = balancesOf(action, params, ctx), ofUser = action === "balances.getForUser";
    return read && unless([...pages, Number(query["page-size"]) < 1 && refusal(400, 501, "must be greater than or equal to 1"),
        unknown && notOneOf(Object.keys(balanceSorts)), read.refused,
    ], "query", read.managed && ofUser ? ofManaged(67) :
        success(200, read.managed ? "reads-role-team-manager-nulls.json#/rows/38" : balancesTo(ctx.role, ofUser ? 1 : 0), undefined, read.inferred));
}

/**
 * The rows of a balance list. Without a sort, the people of a policy stand by name, and so do the policies of a person. Equal rows keep the
 * order of the people in the policy, or the age of the policies. DESCENDING turns the whole list round (live-balances.json rows 69 to 88 and 175).
 */
export function balanceRows(action, { params, query = {} }, ctx) {
    const read = balancesOf(action, params, ctx), key = balanceSorts[query.sort ?? (action === "balances.getForUser" ? "POLICY" : "USER")];
    if (!read) return;
    const sorted = key.endsWith("Name") ? byName(read.rows, row => row[key], key === "userName" ? "seed.users" : "seed.policies") :
        read.rows.toSorted((a, b) => a[key] - b[key]);
    return sorted && query["sort-order"] === "DESCENDING" ? sorted.reverse() : sorted;
}

const notFound = id => refusal(404, 501, `BALANCE_ASSIGNMENT with ID '${id}' not found`);
/** Whether the assignment has a balance, or undefined with the reason. A caller can know its ID from the time before the balance was 0. */
const holds = row => granted(row) !== 0 || outside("No recording changes or deletes an assignment with a balance of 0.", "path.balanceAssignmentId");

/**
 * The dates of a balance as Clockify stores them, from the first midnight to the last millisecond, or undefined with the reason. The
 * recordings leave more than one time zone possible, so the twin answers when all of them give the same times.
 */
function storedRange({ start, end }, zones, where = "body.dateRange") {
    const [range, ...others] = zones.map(zone => ({ start: instantOf(start, "00:00:00", zone), end: new Date(wallClockInstant(end + "T23:59:59", zone) + 999).toISOString() }));
    if (others.every(other => other.start === range.start && other.end === range.end)) return range;
    return outside("No recording shows whose time zone the dates of this balance have.", where);
}

/** Clockify's refusals of the dates of a balance, one or none, or undefined with the reason (live-balances.json rows 122 to 126, 144 and 145). */
function rangeRefusals(range, policy, create) {
    const where = "body.dateRange", given = (range ?? null) !== null, { start, end } = range ?? {}, ending = policy && expires(policy);
    if (given && !(text(start) && text(end))) return outside("The dates of a balance are recorded only as an object with a start and an end.", where);
    if (noSuchDay(start, where) || noSuchDay(end, where) || (policy && ending === undefined)) return;
    if (given && !day(start)) return [refusal(400, 501, "Please make sure that 'start' is in the following format: YYYY-MM-DD%n Example: 2025-12-03")];
    if (given && !day(end)) return outside("The end of these dates is recorded only as a date.", where + ".end");
    if (!policy) return [];
    if (!ending) return [given && refusal(400, 501, "Unable to update balance. Date range must be null.")];
    if (create && !given) return [refusal(400, 501, "Unable to update balance. Date range cannot be null.")];
    if (create && start > end) return [refusal(400, 501, "Unable to update balance. End date must be after start date.")];
    return create || (given && start < end) ? [] : outside("An update of a balance that expires is recorded only with a start before the end.", where);
}

const assignments = {
    getBalanceAssignmentsForUserAndPolicy({ params: { userId, policyId }, query }, ctx) {
        // repeats-timeoff.json row 13 also sends a page size.
        if (!onlyQuery(query, "page-size")) return;
        if (!objectId(userId) || !objectId(policyId)) return outside("No recording reads balance assignments with a malformed ID.", objectId(userId) ? "path.policyId" : "path.userId");
        const allowed = userId === ctx.userId || actsFor(ctx, userId);
        if (allowed !== true) return allowed === false ? denied : undefined;
        // The latest last day comes first (live-leave-answers.json rows 49 to 60), whatever the balances (live-balances-that-expire.json row 13).
        const lastDay = row => Date.parse(row.dateRange?.end), rows = assignedTo(policyId, userId, ctx.state).filter(row => granted(row) !== 0).sort((a, b) => lastDay(b) - lastDay(a));
        if (rows.length > 1 && new Set(rows.map(lastDay).filter(Number.isFinite)).size < rows.length) {
            return outside("No recording shows the order of two balances that do not end on different days.", "seed.balanceAssignments");
        }
        const sums = balanceOf({ id: policyId }, userId, ctx.state);
        if (!sums) return;
        // 12 of 14 with 2 used (reads-role-team-manager-nulls.json rows 27 and 37), and 0 of 2 with 5 used.
        const shown = rows.map(row => ({ ...row, balance: sums.left(row) }));
        if (!administers(ctx.role) && userId !== ctx.userId) return ofManaged(409, shown);
        return success(200, !sums.used ? "live-balances.json#/rows/94" : sums.ending ? "live-balances-that-expire.json#/rows/17" : "live-settings-time-off.json#/rows/26", shown, sums.inferred);
    },
    // live-balances.json rows 90 to 128.
    createBalanceAssignment({ body }, ctx) {
        const { state, role } = ctx, { policyId, userIds, balance } = body;
        if (!text(policyId)) return refusal(400, 501, "Policy is required");
        if (!Array.isArray(userIds) || !userIds.length) return refusal(400, 501, "must not be empty");
        if ((balance ?? 0) !== 0 && amount(balance, "balance") === undefined) return;
        if ((balance ?? 0) <= 0) return refusal(400, 501, "Balance has to be a positive value");
        const refused = limitOrRole("balanceAssignment.createBalanceAssignment", body, administers(role));
        if (refused) return refused === "unknown" ? undefined : refused;
        // live-other-types.json row 445.
        if (policyId.length !== 24) return refusal(400, 501, "state should be: hexString has 24 characters");
        if (!objectId(policyId)) return outside("No recording assigns a balance of a policy whose ID has a letter that is not hexadecimal.", "body.policyId");
        const policy = find(state.policies, policyId), users = policy ? balanceUsers(userIds, policy, ctx) : [], range = rangeRefusals(body.dateRange, policy, true);
        if (!users || !range) return;
        const refusals = [!policy && noPolicy(policyId), ...range];
        if (policy && !refusals.some(Boolean) && !oneKind(policy, users, ctx)) return;
        // Row 124: the owner is in Belgrade and the person in UTC. The dates are stored in UTC.
        const dates = plain(body.dateRange) && !refusals.some(Boolean) ? storedRange(body.dateRange, ["UTC", ...users.map(id => zoneOf(find(state.users, id)))]) : null;
        return dates === undefined ? undefined : unless(refusals, "body", success(201, "live-balances.json#/rows/90", () => {
            for (const id of users) addBalance(policy.id, id, balance, dates, ctx);
            return null;
        }));
    },
    // live-balances.json rows 130 to 153.
    updateBalanceAssignment({ params, body }, ctx) {
        const { state, role, userId } = ctx, { balanceAssignmentId: id } = params;
        const refused = limitOrRole("balanceAssignment.updateBalanceAssignment", body, administers(role));
        if (refused) return refused === "unknown" ? undefined : refused;
        if (!objectId(id)) return outside("No recording updates a balance assignment with a malformed ID.", "path.balanceAssignmentId");
        // Rows 148 and 149: the path of another person or policy finds nothing.
        const row = state.balanceAssignments.find(item => item.id === id && item.userId === params.userId && item.policyId === params.policyId);
        if (row && !holds(row)) return;
        const policy = row && policyOf(row, state);
        if (row && !policy) return;
        const change = amount(body.balanceChange, "balanceChange"), range = rangeRefusals(body.dateRange, policy, false);
        if (change === undefined || !range) return;
        const refusals = [!row && notFound(id), ...range], sums = row && balanceOf(policy, row.userId, state), left = granted(row) + change;
        if (row && !sums) return;
        const others = row ? assignedTo(row.policyId, row.userId, state).filter(item => item !== row && granted(item) !== 0) : [];
        if (row && change < 0 && sums.left(row) + change <= 0) {
            const limit = !policy.allowNegativeBalance ? 0 : plain(policy.negativeBalance) ? policy.negativeBalance.amount : Infinity;
            if (others.length || left >= -limit) return outside("No recording takes the last of a balance, or time that a request uses.", "body.balanceChange");
            refusals.push(refusal(400, 400, "Insufficient time off balance"));
        }
        // Row 146: the owner of the workspace sent it, and its time zone decided.
        const deciding = state.users.filter(user => user.id === userId || namedOwner(user));
        const dates = plain(body.dateRange) && !refusals.some(Boolean) ? storedRange(body.dateRange, deciding.map(zoneOf)) : row?.dateRange;
        if (dates && others.some(item => sameDates(item.dateRange, dates))) return outside("No recording gives two balances of a person the same dates.", "body.dateRange");
        if (dates && sums.left(row) < granted(row) && !sameDates(row.dateRange, dates)) return outside("No recording changes the dates of a balance that a request uses.", "body.dateRange");
        return dates === undefined && row ? undefined : unless(refusals, "body", success(204, "live-balances.json#/rows/132", () => {
            Object.assign(row, { balance: left, accrued: left, dateRange: dates });
            return null;
        }));
    },
    // live-balances.json rows 155 to 168.
    deleteBalanceAssignment({ params, body }, { state, role, bodiless }) {
        const id = params.balanceAssignmentId, row = find(state.balanceAssignments, id), gone = deletedAssignment(state, id), { note } = body;
        if (bodiless) return refusal(400, 3002, "Required request body is missing.");
        if (((note ?? "") === "" || !objectId(id)) && !administers(role)) {
            return outside("No recording shows whether Clockify checks the role first, or the note and the ID.", objectId(id) ? "body.note" : "path.balanceAssignmentId");
        }
        if (!administers(role)) return denied;
        if ((note ?? "") !== "" && typeof note !== "string") return outside("The note of a deletion is recorded only as text.", "body.note");
        if (((row ?? gone) && !ownPath(row ?? gone, params)) || (row && (!holds(row) || !policyOf(row, state)))) return;
        if (row?.dateRange && balanceOf({ id: row.policyId }, row.userId, state)?.left(row) !== granted(row)) {
            return outside("No recording deletes a balance that expires and that a request uses.", "seed.timeOffRequests");
        }
        return unless([!objectId(id) && refusal(400, 501, "Invalid ObjectId provided for field 'balanceAssignmentId'"),
            (note ?? "") === "" && refusal(400, 501, "Note field can't be empty."), objectId(id) && !row && !gone && notFound(id),
        ], "body", gone ? success(200, "repeats-timeoff.json#/rows/23", null) : success(200, "live-balances.json#/rows/163", () => {
            state.balanceAssignments.splice(state.balanceAssignments.indexOf(row), 1);
            deleted.set(state, (deleted.get(state) ?? new Map()).set(id, row));
            return null;
        }));
    },
};

/** Clockify's answer to an operation on policies, requests, balances or balance assignments, or undefined with a reason. */
export function timeOff(action, request, ctx) {
    const [resource, verb] = action.split(".");
    if (action.startsWith("balances.") && verb !== "update") return listBalances(action, request, ctx);
    if (verb === "getBalanceAssignmentsForUserAndPolicy") return assignments[verb](request, ctx);
    if (action === "timeOffPolicies.list") return listPolicies(request, ctx);
    if (!onlyQuery(request.query)) return;
    if (resource === "timeOffPolicies") return policies(verb, request, ctx);
    if (resource === "balanceAssignment") return assignments[verb](request, ctx);
    switch (verb) {
        case "withdraw": return withdraw(request, ctx);
        case "changeTimeOffRequestStatus": return changeStatus(request, ctx);
        case "update": return updateBalances(request, ctx);
        case "list": return list(request, ctx);
        default: return submit(request, ctx);
    }
}

const listStatuses = ["PENDING", "APPROVED", "REJECTED", "ALL"], listKeys = ["start", "end", "statuses", "users", "userGroups", "page", "pageSize"];
// A list that each role got.
const listedFor = { owner: "live-time-off.json#/rows/69", admin: "live-time-off.json#/rows/71", team_manager: "live-time-off.json#/rows/73",
    project_manager: "reads-project-manager-paging.json#/rows/136", member: "live-time-off.json#/rows/75" };
const listDates = "Dates must be in ISO date format [1996-03-15T23:59:59.999Z] and 'end' must be after 'start'";
const noInstance = problem => refusal(400, 3002, "JSON parse error: Cannot construct instance of `GetTimeOffRequestsV1Request`, problem: " + problem);

/** Whether the caller may ask for the requests of these users: true, Clockify's refusal, or undefined with the reason (live-time-off-details.json rows 84 to 106). */
function asksFor(users, ctx) {
    const { role, userId } = ctx, others = users.filter(id => id !== userId);
    if (administers(role) || !others.length) return true;
    if (role === "project_manager") return outside("No recording shows what this role gets when it asks for the requests of another user.", "body.users");
    const managed = role === "team_manager" ? others.map(id => manages(ctx, id)) : [];
    if (managed.includes(undefined)) return;
    return managed.includes(true) ? outside("A team manager is recorded only with users that it does not manage.", "body.users") : refusal(401, 401, "Unauthorized");
}

/** The body of a list without its fields that are null: Clockify reads them as missing (live-null-fields.json rows 380 to 387). */
const withoutNull = body => Object.fromEntries(Object.entries(body).filter(([, value]) => value !== null));

/** The answer to the body of a list: a success, whose rows timeOffRequests gives, or Clockify's refusal (live-time-off.json rows 69 to 94). */
function list({ body: sent }, ctx) {
    const body = withoutNull(sent), { start, end, statuses = [], users = [], userGroups = [], page = 1, pageSize = 1 } = body, days = day(start) && day(end);
    if (ctx.bodiless) return refusal(400, 3002, "Required request body is missing.");
    if (Object.keys(sent).some(key => !listKeys.includes(key))) return unaccepted("body", sent, listKeys);
    if (!Array.isArray(statuses) || !statuses.every(text)) return outside("The list is recorded only with a list of statuses.", "body.statuses", listStatuses);
    if (!Array.isArray(users) || !users.every(objectId)) return outside("The list is recorded only with a list of user IDs in users.", "body.users");
    if (!Array.isArray(userGroups) || !userGroups.every(id => find(ctx.state.groups, id))) {
        return outside("The list is recorded only with a list of IDs of the workspace's groups in userGroups.", "body.userGroups");
    }
    if (!Number.isSafeInteger(page) || page < 0) return outside("The page of this list is recorded only as a whole number from 0.", "body.page");
    if (!Number.isSafeInteger(pageSize)) return outside("The page size of this list is recorded only as a whole number.", "body.pageSize");
    // live-other-types.json rows 430 and 435: neither bound is a number.
    if ([start, end].some(value => /^\d+$/.test(value))) return noInstance(listDates);
    for (const [key, value] of Object.entries({ start, end })) {
        if (value !== undefined && !days && !(instant(value) && inCalendar(value) && !day(value))) {
            return outside("The list is recorded only with times in start and end, or with days in both.", "body." + key);
        }
    }
    const allowed = asksFor(users, ctx);
    if (allowed === undefined) return;
    // No recorded list with null in its body has a request, and none shows the balance of a policy whose balances expire. The reply to a new
    // request shows that balance (live-balances-that-expire.json row 16).
    const inferred = Object.keys(sent).length > Object.keys(body).length ||
        timeOffRequests({ body }, ctx)?.some(row => assignedTo(row.policyId, row.userId, ctx.state).some(({ dateRange }) => plain(dateRange))) === true;
    return unless([
        days && noInstance(listDates),
        // Clockify's whole text is the word "text": Java names its parameter when it reads a date that is missing (live-time-off.json row 90). An end
        // alone is accepted (row 91).
        !days && start !== undefined && end === undefined && refusal(400, 3002, "text"),
        !days && Date.parse(start) > Date.parse(end) && noInstance(`Start datetime ${start} is greater than end datetime ${end}.`),
        statuses.some(status => !listStatuses.includes(status)) &&
            refusal(400, 501, `You entered invalid value for field : 'statuses'. Value must be from the following set: [${listStatuses.join(", ")}]`),
        pageSize < 1 && refusal(400, 501, "Page size must be a positive value."),
        pageSize > 200 && refusal(400, 501, "Page size cannot be larger than 200."),
        allowed !== true && allowed,
    ], "body", success(200, listedFor[ctx.role], undefined, inferred));
}

/**
 * The requests that the caller sees, the latest start first. Of two with the same start the newer request comes first. Each row has the
 * balance that the user has now (live-time-off.json rows 69 and 100).
 */
export function timeOffRequests({ body = {} }, ctx) {
    const { state, role, userId } = ctx, { start, end, statuses, users = [], userGroups = [] } = withoutNull(body), rows = [];
    const named = [...users, ...userGroups.flatMap(id => find(state.groups, id)?.userIds ?? [])], everybody = !users.length && !userGroups.length;
    // Without statuses the list holds the pending requests only (live-time-off-days-with-time.json rows 10 and 11: the approved request
    // of the period is not there; reads-r13-admin.json row 28).
    const wanted = statuses?.length ? statuses : ["PENDING"], began = row => Date.parse(row.timeOffPeriod?.period?.start);
    for (const row of state.timeOffRequests.toReversed()) {
        if (!wanted.includes("ALL") && !wanted.includes(row.status?.statusType)) continue;
        if (began(row) > Date.parse(end) || Date.parse(row.timeOffPeriod?.period?.end) < Date.parse(start)) continue;
        if (!everybody && !named.includes(row.userId)) {
            if (row.userId !== userId || administers(role)) continue;
            return outside("No recording shows whether a group without the caller hides the caller's own requests.", "body.userGroups");
        }
        if (row.userId !== userId && !administers(role)) {
            // reads-r13-team-manager.json row 2: the pending requests of users whom the caller does not manage are not there.
            const managed = holdsRole(role, "team_manager") && manages(ctx, row.userId);
            if (managed === undefined) return;
            if (managed) return outside("No recording lists the time-off request of a managed user for the team manager.", "role");
            continue;
        }
        const policy = find(state.policies, row.policyId), sums = policy && balanceOf(policy, row.userId, state);
        if (policy && !sums) return;
        rows.push(policy ? { ...row, balance: sums.total - sums.used } : row);
    }
    return rows.sort((a, b) => began(b) - began(a));
}
