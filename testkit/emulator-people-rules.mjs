// What the time-off, holiday and approval answers share: refusals, successes with their recording, roles and lists.
import { inputLimitRefusal } from "@apet97/clockify115-sdk/input-limits";
import { inApprovedWeek, isApproved } from "./emulator-approval-records.mjs";
import { administers, coversPerson, holdsRole } from "./emulator-controls.mjs";
import { find, outside, plain } from "./emulator-values.mjs";

const recorded = row => row.startsWith("spec/") ? row : "spec/evidence/recordings/" + row;

/**
 * Clockify's refusal: the HTTP status, and the body code and message (or no body). `row` is the recording row that shows this one. Without
 * it the twin cites a row of the operation with the same status and code.
 */
export const refusal = (status, code, message, row) => ({ status, ...(row && { source: recorded(row) }), body: code === undefined ? null : { code, message } });
/** The refusal of a value that the field does not take. The text says whether the field can be empty and can be null (`none`). */
export const outOfSet = (field, values, { empty = false, none = false }, row) => refusal(400, 501, `You entered invalid value for field: [${field}]. ` +
    `This field ${empty ? "can" : "can't"} be empty and ${none ? "can" : "can't"} be null. ` +
    `Make sure that every value representing: [${field}] must be from the following set: ${values.join(", ")}.`, row);
export const denied = refusal(403, 501, "Access Denied");
/**
 * A success, the recording row that shows it, and its body or the state change that returns the body. `inferred` marks a body of which no
 * recording shows a part.
 */
export const success = (status, row, body, inferred = false) => ({ status, source: recorded(row), body, inferred });

export const objectId = value => /^[0-9a-f]{24}$/.test(value ?? "");
/** The answer to an ID that is no ID, from what malformedId says about it: Clockify's refusal, or undefined with the reason. */
export const refusedId = ({ message, why }) => message ? refusal(400, 501, message) : outside(why.reason, why.parameter);
const dated = /^\d{4}-\d\d-\d\d/;
/** Whether the value starts with a date that the calendar has. Date.parse alone takes February 30 as March 2. */
export const inCalendar = value => typeof value === "string" && dated.test(value) && Number.isFinite(Date.parse(value.slice(0, 10))) &&
    new Date(value.slice(0, 10)).toISOString().startsWith(value.slice(0, 10));
export const day = value => inCalendar(value) && value.length === 10;
/** Gives the reason for a date such as February 30: no recording shows the refusal. */
export const noSuchDay = (value, where) => {
    if (typeof value !== "string" || !dated.test(value) || inCalendar(value)) return false;
    outside("No recording sends a date that the calendar does not have.", where);
    return true;
};

/** The query parameters that the answer reads, each sent once. Another one has no recording here. */
export function onlyQuery(query, ...keys) {
    const other = Object.keys(query ?? {}).find(key => !keys.includes(key) || Array.isArray(query[key]));
    if (other === undefined) return true;
    outside("No recording of this request has the query parameter " + other + (keys.includes(other) ? " more than once." : "."), "query." + other);
    return false;
}

/**
 * Clockify's refusals of the page and of a page size above 200 in a query (live-policies.json rows 29 and 30, live-balances.json rows 61
 * and 65). Undefined, with a reason, for a value that no recording sends.
 */
export function pageRefusals({ page = "1", "page-size": size = "50" } = {}) {
    const word = /^[a-z]+$/i.test(page);
    if (!word && !/^\d{1,9}$/.test(page)) return outside("The page is recorded only as a whole number from 0, or as a word.", "query.page");
    if (!/^\d{1,9}$/.test(size)) return outside("The page size is recorded only as a whole number.", "query.page-size");
    return [word && refusal(400, 3000, "Method parameter 'page': Failed to convert value of type 'java.lang.String' to required type 'int'; " +
        `For input string: "${page}"`), Number(size) > 200 && refusal(400, 501, "Page size cannot be larger than 200")];
}

/** The answer, or the one refusal among these. No recording has two wrong values in one request, so none shows which refusal comes first. */
export function unless(refusals, where, answer) {
    const found = refusals.filter(Boolean);
    if (found.length > 1) return outside("No recording has two wrong values in this request, so none shows which refusal comes first.", where);
    return found[0] ?? answer;
}

/**
 * What the workspace says about a member: the row of the workspace's own list, then the row of the person's record. Clockify shows one row
 * in both places: the rates in the context of the live-*.json recordings come from the list, and report-surface-people.json row 1 shows
 * the same ones on the people. A seed may state the row in either place.
 */
export const workspaceMember = (userId, { workspace, state }) => [workspace.memberships?.find(row => row.userId === userId),
    find(state.users, userId)?.memberships?.find(row => row.membershipType === "WORKSPACE" && row.targetId === workspace.id)].filter(Boolean);
/**
 * The state of a person's membership: ACTIVE, INACTIVE, PENDING for an invited person, or DECLINED. A person for whom no row states one is an active
 * member. Every rule asks here, because the account of a deactivated person stays ACTIVE (live-inactive-members.json row 0).
 */
export const membershipState = (userId, context) => workspaceMember(userId, context).map(row => row.membershipStatus).find(Boolean) ?? "ACTIVE";
/**
 * The list of members in a reply with the workspace: a copy of one row for each person who has one in either place. While cost rates are off
 * it shows none, also to the owner. On again, the amounts are back (capabilities-spot-check-sweep-checks-20261216011301508.json rows 0, 53
 * and 85).
 */
export const workspaceMembers = context => [...new Set([...(context.workspace.memberships ?? []).map(row => row.userId), ...context.state.users.map(user => user.id)])]
    .flatMap(userId => workspaceMember(userId, context).slice(0, 1).map(row => ({ userId, ...row,
        ...(context.workspace.workspaceSettings?.isCostRateActive === false && { costRate: null }) })));

/** Those of the people who are active in the workspace, without the deactivated ones. Undefined, with the reason, when one was invited or declined. */
export function activePeople(userIds, context, where) {
    const states = userIds.map(id => membershipState(id, context)), other = states.find(status => !["ACTIVE", "INACTIVE"].includes(status));
    if (other) return outside("No recording has a person who was invited or who declined here. The membership of this one is " + other + ".", where);
    return userIds.filter((_, index) => states[index] === "ACTIVE");
}

/** Gives the membership a new state in each place that has it, and on the person if neither has it. */
export function setMembershipStatus(user, membershipStatus, context) {
    const rows = workspaceMember(user.id, context);
    if (!rows.length) {
        rows.push({ userId: user.id, targetId: context.workspace.id, membershipType: "WORKSPACE" });
        user.memberships = [...user.memberships ?? [], ...rows];
    }
    for (const row of rows) row.membershipStatus = membershipStatus;
}

const rateSet = rate => rate != null && rate.amount !== 0;

/** For each state the date (`since`) of the task rates that requests wrote, null without one. The rate of a seeded task holds for every entry. */
const rateDates = new WeakMap();
/** The place in levelsOf() that each rate of an entry came from. A new rate of a weaker level does not touch it. */
const rateSources = new WeakMap();

/** Where a person's rate for a project can stand, in the order that counts: the member's on the project (entry-rules-2026-12-22.json#rows/380), the project's, the member's in the workspace. */
export const rateLevels = (userId, project, ctx) => [project?.memberships?.find(row => row.userId === userId), project, ...workspaceMember(userId, ctx)];

/** The amount of the first level that has a rate. A zero rate counts as unset, for one person and for everybody (live-person-rate-off.json rows 25 and 133). */
export const levelAmount = (levels, field) => levels.map(row => row?.[field]).find(rateSet)?.amount ?? 0;

/** The places in levelsOf(): with task rates the rate of the task comes before every other level. The last one is for the rate of the whole workspace. */
export const TASK_RATE = 0, MEMBER_RATE = 1, PROJECT_RATE = 2, PERSON_RATE = 3, WORKSPACE_RATE = Infinity;
export const levelsOf = ({ userId, projectId, taskId }, { state, workspace }) => [
    workspace.workspaceSettings.taskRateEnabled === true ? find(state.tasks, taskId) : undefined, ...rateLevels(userId, find(state.projects, projectId), { workspace, state })];

/** The amounts at the places from the task to the person, to see later whether one of them changed. */
export const rateAmounts = (row, ctx) => levelsOf(row, ctx).slice(0, PERSON_RATE + 1).map(level => [level?.hourlyRate, level?.costRate].map(rate => rate?.amount ?? rate ?? null));

/** Notes where the rates of the seeded entries come from: the first level with the same amount. */
export function seededRates(ctx) {
    for (const entry of ctx.state.entries) for (const field of ["hourlyRate", "costRate"]) {
        const level = rateSet(entry[field]) ? levelsOf(entry, ctx).findIndex(row => row?.[field]?.amount === entry[field].amount) : -1;
        if (level < 0) continue;
        entry[field] = { ...entry[field] };
        rateSources.set(entry[field], level);
    }
}

/**
 * One of the rates that an administrator reads on an entry (developer-walk-001-20261221210901542.json#rows/38, 40 and 138), as it counts now, whatever
 * the start of the entry (live-rates-on-entries.json rows 55 and 111). The hourly rate of an entry that is not billable is zero. Undefined where no recording
 * shows it: a task's rate counts from its date on (live-settings-rates.json rows 38 to 65), and nobody read an entry that starts before that date,
 * or one whose task got its rate without a date.
 */
function rateOf(field, entry, ctx) {
    const { state, workspace } = ctx, currency = workspace.currencies?.find(row => row.isDefault), project = find(state.projects, entry.projectId);
    const client = state.clients.find(row => row.id === project?.clientId), task = find(state.tasks, entry.taskId), levels = levelsOf(entry, ctx);
    const since = rateDates.get(state)?.get(entry.taskId)?.[field], holds = since === undefined || Date.parse(since) <= Date.parse(entry.timeInterval?.start);
    const level = levels.findIndex(row => rateSet(row?.[field]));
    if (!currency || (client?.currencyId && client.currencyId !== currency.id) || (rateSet(task?.[field]) && !(levels[TASK_RATE] && holds)) ||
        (level < 0 && rateSet(workspace[field])) || (level >= 0 && field === "costRate" && workspace.workspaceSettings.isCostRateActive !== true)) return undefined;
    const rate = { amount: field === "costRate" || entry.billable ? levelAmount(levels, field) : 0, currency: currency.code };
    if (level >= 0) rateSources.set(rate, level);
    return rate;
}

/** Both rates of an entry that is written, or none. */
export function entryRates(entry, ctx) {
    const hourlyRate = rateOf("hourlyRate", entry, ctx), costRate = rateOf("costRate", entry, ctx);
    return hourlyRate && costRate ? { hourlyRate, costRate } : {};
}

/**
 * Gives a new rate of a level to the entries that `concerns` names, if they start at or after `since`, to the second (live-rates-on-entries.json rows 59 and
 * 115). Without `since` the day of the request counts, from midnight in UTC (row 49). Running and invoiced entries follow, and those that wait in a request
 * (live-rates-after-updates.json row 28, live-rates-on-entries.json row 67, live-rates-while-pending.json row 24). Each takes the rate that counts now,
 * which can be a stronger one (live-rates-on-entries.json row 123). A rate that came from a stronger level stays, even when that level has another
 * rate since, or none (live-rates-after-updates.json rows 69 and 78). A rate of 0 is such a new rate (live-person-rate-off.json rows 24 and 59). A rate that
 * is taken away with null or with the person changes no entry (live-rates-on-entries.json rows 135 and 140, live-person-rate-off.json rows 78 and 115).
 * The billing rate of a person in the workspace reaches the entries in the same way (live-open-person-rate.json rows 15 to 29). An approved entry keeps its
 * rates when the project or its member gets another one, whatever includeApproved says (live-open-approved-week.json rows 18 to 53).
 * No recording gives an approved entry a new rate of its task or of the person, an entry that joined an approved week later any new rate, or any entry a cost
 * rate of the person or a rate of the whole workspace. Such an entry loses the rate, so that a report asks for it.
 */
export function newRate(level, field, since, ctx, concerns) {
    const { state } = ctx, from = Date.parse(since ?? new Date(ctx.now()).toISOString().slice(0, 10));
    for (const entry of [...state.entries]) {
        if (!concerns(entry) || Date.parse(entry.timeInterval.start) < from || rateSources.get(entry[field]) < level) continue;
        if (isApproved(entry, state) && [MEMBER_RATE, PROJECT_RATE].includes(level)) continue;
        const rate = rateOf(field, entry, ctx), recorded = !inApprovedWeek(entry, state) && (level < PERSON_RATE || (level === PERSON_RATE && field === "hourlyRate"));
        ctx.view.writeUnlisted("entries", entry.id, { ...entry, [field]: recorded || rate?.amount === entry[field]?.amount ? rate : undefined });
    }
}

/** Whether `newRate` took this rate away from the entry. A seeded entry without rates does not have the field. */
export const lostRate = (entry, field) => Object.hasOwn(entry, field) && entry[field] === undefined;

/** A new rate of a task, which later entries take only from its date on. */
export function newTaskRate(task, field, since, ctx) {
    if (!rateDates.has(ctx.state)) rateDates.set(ctx.state, new Map());
    const dates = rateDates.get(ctx.state);
    dates.set(task.id, { ...dates.get(task.id), [field]: since ?? null });
    newRate(TASK_RATE, field, since, ctx, entry => entry.taskId === task.id);
}

/** Whether the calling team manager manages the user. Undefined when the roster does not say whom the caller manages. */
export function manages({ state, userId }, target) {
    const binding = find(state.users, userId)?.roles?.find(item => item?.role === "TEAM_MANAGER");
    if (!Array.isArray(binding?.entities)) {
        return outside("The seeded role of this team manager does not list the users that the manager manages (roles[].entities).", "seed.users");
    }
    return coversPerson(binding.entities, target, state.groups);
}

/**
 * Whether the caller can act for the user: an administrator can, a team manager for a managed user, nobody else.
 * Undefined when the twin cannot tell.
 */
export function actsFor(ctx, target) {
    return administers(ctx.role) || (holdsRole(ctx.role, "team_manager") && manages(ctx, target));
}

// Clockify refuses a value past these limits before it looks at the caller's role (input-limits-<role>.json).
const beforeRole = /^(?:length must be|Holiday name must|Policy name must|Value cannot be larger|must not be empty)/;

/** The refusal of a value past a limit, a role refusal, or undefined when the write goes on. `unknown` when unmeasured. */
export function limitOrRole(action, body, allowed) {
    const limit = inputLimitRefusal(action, body);
    if (limit && (allowed || beforeRole.test(limit.message))) return refusal(limit.status, limit.code, limit.message);
    if (limit) {
        outside("No recording shows whether Clockify checks the role or this value first.", "body");
        return "unknown";
    }
    return allowed ? undefined : denied;
}

/**
 * The IDs that a user or user-group filter of a write assigns. Undefined, with a reason, for a filter without a
 * recording. A filter with status ACTIVE keeps only the IDs that `active` gives back, and `drop` leaves out the IDs that
 * the workspace does not have. `statusless` admits a filter without a status.
 */
export function assigned(filter, rows, where, { active = ids => ids, drop = false, statusless = false } = {}) {
    if (filter === undefined || filter === null) return [];
    if (!plain(filter) || !Array.isArray(filter.ids)) return outside("A " + where + " filter is recorded only as an object with a list of ids.", "body." + where);
    if (filter.ids.length && filter.contains !== "CONTAINS") {
        return outside("A " + where + " filter is recorded only with contains CONTAINS.", "body." + where + ".contains");
    }
    const found = filter.ids.map(id => find(rows, id)).filter(Boolean), unknown = filter.ids.filter(id => !find(rows, id));
    if (unknown.length && !drop) return outside("No recording assigns an ID that the workspace does not have.", "body." + where + ".ids");
    if (!unknown.every(objectId)) return outside("No recording assigns a malformed ID.", "body." + where + ".ids");
    if (filter.ids.length && !["ACTIVE", "ALL"].includes(filter.status) && !(statusless && filter.status === undefined)) {
        return outside("A " + where + " filter is recorded only with status ACTIVE or ALL.", "body." + where + ".status");
    }
    const ids = found.map(row => row.id);
    return filter.status === "ACTIVE" ? active(ids) : ids;
}

const alphabet = new Intl.Collator("en", { sensitivity: "accent" }).compare;

/**
 * The rows by name without regard to capital letters, and equal names in the order of creation (live-leave-answers.json rows 22 to 31). The
 * recorder numbers the names of people in this order too, and the numbers rise in each recorded list. Undefined, with the reason, when the
 * alphabet and the codes of the signs differ, as for a first letter with an accent. `then` sorts the named rows once more.
 */
export function byName(rows, nameOf, parameter, then = named => named) {
    const by = compare => then(rows.toSorted((a, b) => compare(nameOf(a).toLowerCase(), nameOf(b).toLowerCase())));
    const sorted = by((a, b) => a < b ? -1 : a > b ? 1 : 0);
    return sorted && (by(alphabet)?.every((row, index) => row === sorted[index]) ? sorted :
        outside("No recording shows where a name with such a letter or sign stands in this list.", parameter));
}

/**
 * The rows in the order that std::sort of the GNU C++ library gives them. Up to 16 rows, equal ones keep their order. A longer list is divided around
 * the middle one of three rows, again and again, and that moves equal rows too (live-many-holidays.json rows 24 to 57, lists of 14 to 37). For a list
 * that stays uneven, which takes more than a hundred rows, the library changes its method. No recording shows that: undefined.
 */
export function librarySort(rows, compare) {
    const list = [...rows], before = (a, b) => compare(list[a], list[b]) < 0, swap = (a, b) => { [list[a], list[b]] = [list[b], list[a]]; };
    let uneven = false;
    const divide = (start, end, rest) => {
        while (end - start > 16 && !(uneven ||= rest-- === 0)) {
            const [a, b, c] = [start + 1, start + Math.floor((end - start) / 2), end - 1];
            swap(start, before(a, b) ? before(b, c) ? b : before(a, c) ? c : a : before(a, c) ? a : before(b, c) ? c : b);
            let left = start + 1, right = end - 1;
            for (;; left++, right--) {
                while (before(left, start)) left++;
                while (before(start, right)) right--;
                if (left >= right) break;
                swap(left, right);
            }
            divide(left, end, rest);
            end = left;
        }
    };
    divide(0, list.length, 2 * Math.floor(Math.log2(list.length)));
    return uneven ? undefined : list.toSorted(compare);
}

/**
 * The people of a policy or a holiday as Clockify gives them back. It keeps them in a Java HashSet: the text of an ID decides its place, and IDs
 * with the same place stand as they came in (live-rare-days.json rows 10 to 14, with the places in context.idBuckets). A set has 16 places for up
 * to twelve people. Java doubles them when more than three quarters are taken; no recording shows so many people.
 */
export function inSetOrder(ids) {
    const people = [...new Set(ids)];
    let places = 16;
    while (people.length > places * 3 / 4) places *= 2;
    const place = id => {
        let hash = 0;
        for (const letter of id) hash = Math.imul(31, hash) + letter.charCodeAt(0) | 0;
        return (hash ^ (hash >>> 16)) & (places - 1);
    };
    return people.toSorted((a, b) => place(a) - place(b));
}

/**
 * The same for people whom Clockify reads from its list of people first: those of a holiday (live-rare-days.json rows 13 and 14, where the order of
 * the request changes nothing) and those of a policy for everyone (live-policy-readers.json row 0). That two people with the same place stand by
 * their address is inferred: no row shows what decides between them.
 */
export const listedInSetOrder = users => inSetOrder(users.toSorted((a, b) => a.email < b.email ? -1 : a.email > b.email ? 1 : 0).map(({ id }) => id));
