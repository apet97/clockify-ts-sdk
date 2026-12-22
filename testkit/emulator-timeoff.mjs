// Time-off policies, requests, balances and balance assignments: what Clockify answers, from the twin's state.
// Measured per role in spec/evidence/recordings/omissions-timeoff-*.json, omissions-balances-*.json, effects-w-e*.json,
// effects-r13-effect.json, repeats-timeoff.json, repeats-*-r13.json and reads-*.json. Clockify checks the body first, then the role,
// then the record. A request that no recording decides gets no answer and a reason.
import { administers, holdsRole } from "./emulator-controls.mjs";
import { workweek } from "./emulator-member-profiles.mjs";
import { actsFor, assigned, day, denied, inCalendar, limitOrRole, manages, nameTaken, noSuchDay, objectId, onlyQuery, paged, pageRefusals,
    refusal, success, unless, withoutText } from "./emulator-people-rules.mjs";
import { find, instant, outside, plain, text, unaccepted } from "./emulator-values.mjs";

const units = ["DAYS", "HOURS"];
const noPolicy = id => refusal(404, 501, `Policy with id: ${id}, not found`);
const unknownPolicy = () => outside("No recording names a policy with an unknown ID in this request.", "path.policyId");
// The owner's requests with an ID that names no record: spec/evidence/cassettes/elevation/developer-timeoff-a-20261219171413209.json rows 14
// (a balance) and 18 (a request).
const unseenRequest = () => outside("The twin holds no time-off request with this ID. Clockify answered the owner with 403 for an ID without a request " +
    "(developer-timeoff-a-20261219171413209.json rows 23 and 24), and the twin cannot tell such an ID from a request that its seed leaves out.", "path.requestId");
const onlyOwner = where => outside("An unknown ID in this request is recorded only for the owner.", where);
const flag = value => value === true;

// The groups of a policy hold users too.
function members(policy, state) {
    if (policy.everyoneIncludingNew) return state.users.map(user => user.id);
    const fromGroups = state.groups.filter(group => policy.userGroupIds?.includes(group.id)).flatMap(group => group.userIds ?? []);
    return [...new Set([...(policy.userIds ?? []), ...fromGroups])];
}

/** The policy as Clockify returns it. A write replaces it: an omitted field goes back to its default. */
function policyRecord(body, current, everyone, { userIds, userGroupIds }, { workspaceId, nextId, state }) {
    const { approve, negativeBalance: negative } = body;
    const timeUnit = current?.timeUnit ?? body.timeUnit;
    return {
        id: current?.id ?? nextId(), workspaceId, name: body.name, allowNegativeBalance: flag(body.allowNegativeBalance),
        negativeBalance: plain(negative) ? { amount: negative.amount, timeUnit: negative.timeUnit ?? timeUnit, period: negative.period ?? null,
            shouldReset: flag(negative.shouldReset) } : null,
        allowHalfDay: flag(body.allowHalfDay), archived: false, timeUnit, color: body.color ?? null, icon: body.icon ?? null,
        // A policy for everyone lists each user and group of the workspace (omissions-timeoff-owner.json row 18).
        userIds: everyone ? state.users.map(user => user.id) : userIds, userGroupIds: everyone ? state.groups.map(group => group.id) : userGroupIds,
        everyoneIncludingNew: everyone,
        approve: { requiresApproval: flag(approve.requiresApproval), teamManagers: flag(approve.teamManagers),
            specificMembers: flag(approve.specificMembers), userIds: Array.isArray(approve.userIds) ? approve.userIds : [] },
        automaticAccrual: body.automaticAccrual ?? null, projectId: current?.projectId ?? null,
        automaticTimeEntryCreation: body.automaticTimeEntryCreation ?? null,
    };
}

function writePolicy(create, { params, body }, ctx) {
    const { state, role } = ctx;
    if (body.name === undefined || body.name === null) return refusal(400, 501, "Name is required");
    if (create && (body.timeUnit === undefined || body.timeUnit === null)) {
        return refusal(400, 501, "You entered invalid value for field : 'timeUnit'. Value must be from the following set: [DAYS, HOURS]");
    }
    if (create && !units.includes(body.timeUnit)) return outside("A policy is recorded only with the time unit DAYS or HOURS.", "body.timeUnit", units);
    if (!plain(body.approve)) return refusal(400, 501, "must not be null");
    const refused = limitOrRole(create ? "timeOffPolicies.create" : "timeOffPolicies.update", body, administers(role));
    if (refused) return refused === "unknown" ? undefined : refused;
    const current = create ? undefined : find(state.policies, params.policyId);
    if (!create && !current) return unknownPolicy();
    if (create && body.archived === true) return outside("No recording creates an archived policy.", "body.archived");
    if (current?.archived) return outside("No recording updates an archived policy.", "seed.policies");
    if (body.archived === true) return refusal(400, 400, "Updating policy status is not allowed");
    const userIds = assigned(body.users, state.users, "users"), userGroupIds = assigned(body.userGroups, state.groups, "userGroups");
    if (!userIds || !userGroupIds) return;
    const everyone = flag(body.everyoneIncludingNew), nobody = !everyone && !userIds.length && !userGroupIds.length;
    if (nameTaken(state.policies, body.name, current)) {
        return create && !nobody ? refusal(400, 501, `Policy with name ${body.name} already exists.`) :
            outside("No recording gives a policy the name of another policy.", "body.name");
    }
    if (nobody) {
        return create ? outside("The refusal of a new policy without users is recorded without its message.", "body.users") :
            refusal(400, 400, "At least one user or user group must be assigned");
    }
    return success(create ? 201 : 200, create ? "reads-effect-e3-admin.json#/rows/0" : "reads-effect-e2-admin.json#/rows/69", () => {
        const record = policyRecord(body, current, everyone, { userIds, userGroupIds }, ctx);
        if (current) return Object.assign(current, record);
        state.policies.push(record);
        return record;
    });
}

// The fields of every recorded policy that an administrator reads.
const policyFields = ["workspaceId", "name", "archived", "timeUnit", "userIds", "userGroupIds", "everyoneIncludingNew", "approve"];
// What a caller who does not administer reads as null, and a read of each of these roles.
const administratorsOnly = ["approve", "color", "icon", "automaticAccrual", "automaticTimeEntryCreation", "userIds", "userGroupIds"];
const readBy = { team_manager: "live-policy-readers.json#/rows/13", project_manager: "reads-role-project-manager-nulls.json#/rows/26",
    member: "live-policy-readers.json#/rows/18" };

/**
 * Whether a caller who does not administer reads the policy: it holds the caller, directly, through a group or because it holds
 * everyone, or the caller approves its requests (live-policy-readers.json, probe-reads-by-id.json).
 */
const readsPolicy = (policy, { state, role, userId }) => members(policy, state).includes(userId) ||
    policy.approve?.userIds?.includes(userId) === true || (role === "team_manager" && policy.approve?.teamManagers === true);

/** The policies that the caller reads, the oldest first, as the caller sees them. The flag of a policy for everyone reads false. */
export const readablePolicies = ctx => administers(ctx.role) ? ctx.state.policies : ctx.state.policies.filter(policy => readsPolicy(policy, ctx))
    .map(policy => ({ ...policy, ...Object.fromEntries(administratorsOnly.map(key => [key, null])), everyoneIncludingNew: false }));

const policyStates = ["ACTIVE", "ARCHIVED", "ALL"];
// A list that each role got.
const policiesFor = { owner: "live-policies.json#/rows/2", admin: "live-policies.json#/rows/8", team_manager: "live-policies.json#/rows/14",
    project_manager: "reads-role-project-manager-nulls.json#/rows/6", member: "live-policies.json#/rows/20" };

/** The answer to the query of a list: a success, whose rows emulator-records.mjs pages, or Clockify's refusal (live-policies.json rows 2 to 32). */
function listPolicies({ query }, ctx) {
    const { name, status, "page-size": size } = query;
    if (!onlyQuery(query, "name", "status", "page", "page-size")) return;
    if (name === "") return outside("No recording asks for policies with an empty name.", "query.name");
    if (Number(size) < 1) return outside("No recording asks for policies with a page size below 1.", "query.page-size");
    if (status === undefined && readablePolicies(ctx).some(policy => policy.archived)) {
        return outside("No recording shows whether a list without a status has the archived policies.", "query.status", policyStates);
    }
    const wrong = pageRefusals(query);
    return wrong && unless([...wrong, status !== undefined && !policyStates.includes(status) && refusal(400, 501,
        `You entered invalid value for field : 'status'. Value must be from the following set: [${policyStates.join(", ")}]`)],
    "query", success(200, policiesFor[ctx.role]));
}

function policies(verb, { params, body }, ctx) {
    const { state, role } = ctx;
    if (verb === "create" || verb === "update") return writePolicy(verb === "create", { params, body }, ctx);
    const policy = find(state.policies, params.policyId);
    if (verb === "get") {
        const shown = find(readablePolicies(ctx), params.policyId);
        if (!shown) return !objectId(params.policyId) && !policy ? unknownPolicy() : administers(role) ? noPolicy(params.policyId) : denied;
        const absent = policyFields.find(key => policy[key] === undefined);
        if (absent) return outside("The seeded policy has no field " + absent + ", which Clockify always returns.", "seed.policies");
        return success(200, readBy[role] ?? "omissions-timeoff-owner.json#/rows/18", shown);
    }
    if (verb === "updateStatus") {
        if (text(body.status) && !["ACTIVE", "ARCHIVED", "ALL"].includes(body.status)) {
            return body.status === "PAUSED" ? refusal(400, 3002, "JSON parse error: Cannot deserialize value of type `PolicyStatus` from String " +
                '"PAUSED": not one of the values accepted for Enum class: [ALL, ARCHIVED, ACTIVE]') :
                outside("No recording sends this policy status.", "body.status", ["ACTIVE", "ARCHIVED", "ALL"]);
        }
        if (!administers(role)) return denied;
        if (!policy) return objectId(params.policyId) ? noPolicy(params.policyId) : unknownPolicy();
        if (!["ACTIVE", "ARCHIVED"].includes(body.status)) return refusal(400, 400, "Invalid status");
        return success(200, "reads-effect-e1-admin.json#/rows/17", () => Object.assign(policy, { archived: body.status === "ARCHIVED" }));
    }
    if (!administers(role)) return denied;
    if (!policy) return objectId(params.policyId) ? noPolicy(params.policyId) : unknownPolicy();
    if (!policy.archived) return refusal(400, 400, "Policy must be archived in order to be deleted");
    return success(200, "effects-m-gap2.json#/rows/131", () => {
        state.policies.splice(state.policies.indexOf(policy), 1);
        return null;
    });
}

/** The sum of the balance that the assignments give the user, and of the time that the requests use. */
function balanceOf(policy, userId, state) {
    const mine = rows => rows.filter(row => row.policyId === policy.id && row.userId === userId);
    return { total: mine(state.balanceAssignments).reduce((sum, row) => sum + (Number(row.balance) || 0), 0),
        used: mine(state.timeOffRequests).filter(row => ["PENDING", "APPROVED"].includes(row.status?.statusType))
            .reduce((sum, row) => sum + (row.balanceDiff ?? 0), 0) };
}

// reads-r13-admin.json rows 29 and 30: 4 hours used without a balance show balance 0 and negativeBalanceUsed 4.
function balanceRow(policy, userId, { state, workspaceId }) {
    const { total, used } = balanceOf(policy, userId, state);
    const limited = policy.allowNegativeBalance === true && plain(policy.negativeBalance);
    return { id: policy.id + userId, workspaceId, policyId: policy.id, policyName: policy.name, policyTimeUnit: policy.timeUnit,
        negativeBalanceLimit: limited, negativeBalanceAmount: limited ? policy.negativeBalance.amount : 0, policyArchived: policy.archived === true,
        userId, userName: find(state.users, userId)?.name ?? "", balance: Math.max(total - used, 0),
        negativeBalanceUsed: Math.max(used - total, 0), used, total };
}

const HOUR = 3_600_000;
const weekend = time => [0, 6].includes(new Date(time).getUTCDay());

/** The period, the length and the refusal that a request body gives, in the order in which Clockify checks it. */
function requested(body, policy) {
    const asked = body.timeOffPeriod?.period;
    if (!plain(asked) || !text(asked.start)) return outside("A time-off request is recorded only with a start in timeOffPeriod.period.", "body.timeOffPeriod");
    const other = Object.keys(body.timeOffPeriod).find(key => key !== "period" && !(key === "isHalfDay" && body.timeOffPeriod[key] === false));
    if (other) return outside("No recording requests time off with " + other + ".", "body.timeOffPeriod." + other);
    const { start, end, days } = asked;
    if (noSuchDay(start, "body.timeOffPeriod.period.start") || noSuchDay(end, "body.timeOffPeriod.period.end")) return;
    if (policy.timeUnit === "HOURS") {
        if (days !== undefined || !instant(start) || !instant(end) || day(start) || day(end)) {
            return outside("A request in hours is recorded only with a start and an end time, and without days.", "body.timeOffPeriod.period");
        }
        const hours = (Date.parse(end) - Date.parse(start)) / HOUR;
        if (!(hours > 0) || start.slice(0, 10) !== end.slice(0, 10) || weekend(start)) {
            return outside("A request in hours is recorded only within one working day.", "body.timeOffPeriod.period");
        }
        return { period: { start, end }, balanceDiff: hours };
    }
    if (days === undefined || days === null) return { refused: refusal(400, 400, "Value for number of days is not allowed") };
    if (!day(start) || (end !== undefined && !day(end))) {
        return { refused: refusal(400, 501, "Please make sure that 'date' is in the following format: YYYY-MM-DD%n Example: 2025-12-03") };
    }
    if (days !== 1 || (end !== undefined && end !== start)) return outside("A request in days is recorded only for one day.", "body.timeOffPeriod.period");
    return { period: { start: start + "T00:00:00Z", end: start + "T23:59:59Z" }, balanceDiff: 1, nonWorking: weekend(start), endless: end === undefined };
}

const touches = (a, b) => Boolean(a) && Date.parse(a.start) <= Date.parse(b.end) && Date.parse(b.start) <= Date.parse(a.end);

function submit({ params, body }, ctx) {
    const { state, userId, role, workspaceId, nextId, now } = ctx;
    const target = params.userId ?? userId, forUser = params.userId !== undefined;
    const self = forUser && target === userId && !administers(role);
    if (!plain(body.timeOffPeriod)) return outside("A time-off request without timeOffPeriod is recorded only with an empty body.", "body.timeOffPeriod");
    if (forUser && !self) {
        const allowed = actsFor(ctx, target);
        if (allowed !== true) return allowed === false ? denied : undefined;
    }
    if (self && role !== "member") return outside("This role is recorded only with a request for another user.", "path.userId");
    const policy = find(state.policies, params.policyId), user = find(state.users, target);
    if (!policy) {
        if (forUser) return unknownPolicy();
        return role === "owner" ? denied : onlyOwner("path.policyId");
    }
    if (!user) return outside("No recording requests time off for a user that the workspace does not have.", "path.userId");
    if (policy.archived) return outside("No recording requests time off from an archived policy.", "seed.policies");
    const asked = requested(body, policy);
    if (!asked) return;
    if (asked.refused) return asked.refused;
    const { workingDays = workweek } = find(state.memberProfiles, target) ?? {};
    if (workingDays.length !== workweek.length || !workweek.every(name => workingDays.includes(name))) {
        return outside("Time off is recorded only for a user who works from Monday to Friday.", "seed.memberProfiles");
    }
    const inactive = user.status === "INACTIVE";
    if (asked.nonWorking && inactive) return outside("No recording shows which of two refusals comes first: the inactive user or the weekend.", "path.userId");
    if (inactive) return refusal(400, 400, "Can't request time off for inactive user.");
    if (asked.nonWorking) return refusal(400, 400, "Requested start or end date are non-working days");
    if (asked.endless) return outside("A request in days is recorded only with a start and an end.", "body.timeOffPeriod.period.end");
    if (self) return outside("A member's request for itself is recorded on this operation only as refused. Use the request without a user.", "path.userId");
    if (!members(policy, state).includes(target)) return outside("No recording requests time off for a user outside the policy.", "seed.policies");
    if (typeof body.note !== "string") return outside("No recording shows the reply to an accepted request without a note.", "body.note");
    // repeats-member-r13.json rows 32 and 34: a policy in hours takes the same request a second time.
    const overlaps = state.timeOffRequests.some(row => row.userId === target && ["PENDING", "APPROVED"].includes(row.status?.statusType) &&
        (policy.timeUnit !== "HOURS" || row.policyId !== policy.id) && touches(row.timeOffPeriod?.period, asked.period));
    if (overlaps) return outside("A second request for the same time is recorded only with the same policy in hours.", "seed.timeOffRequests");
    const { total, used } = balanceOf(policy, target, state), balance = total - used - asked.balanceDiff;
    if (balance < 0 && !policy.allowNegativeBalance) {
        return outside("No recording requests more time off than the balance, from a policy that does not allow a negative balance.", "seed.policies");
    }
    if (policy.allowNegativeBalance && plain(policy.negativeBalance) && balance < -policy.negativeBalance.amount) {
        return outside("No recording requests more time off than the negative balance of the policy allows.", "seed.policies");
    }
    const caller = find(state.users, userId);
    const record = {
        id: nextId(), workspaceId, policyId: policy.id, policyName: policy.name, timeUnit: policy.timeUnit, userId: target, userName: user.name ?? "",
        userEmail: user.email ?? "", userTimeZone: user.settings?.timeZone ?? "UTC",
        timeOffPeriod: { period: asked.period, halfDay: false, halfDayPeriod: "NOT_DEFINED", halfDayHours: null }, note: body.note,
        status: { statusType: policy.approve?.requiresApproval ? "PENDING" : "APPROVED", changedByUserId: null, changedByUserName: caller?.name ?? "",
            changedForUserName: user.name ?? "", changedAt: null, changedAtTimeZone: null, note: null },
        balanceDiff: asked.balanceDiff, createdAt: new Date(now).toISOString(), balance, requesterUserId: userId, requesterUserName: caller?.name ?? "",
    };
    return success(200, forUser ? "reads-effect-e2-admin.json#/rows/129" : "reads-effect-e1-admin.json#/rows/79", () => {
        state.timeOffRequests.push(record);
        return record;
    });
}

// The replies to a withdrawal and to a status change leave these fields out (reads-r13-admin.json row 31, reads-effect-e2-admin.json row 130).
const createdOnly = ["policyName", "timeUnit", "userName", "userEmail", "userTimeZone", "balance", "requesterUserId", "requesterUserName"];
const changedReply = record => Object.fromEntries(Object.entries(record).filter(([key]) => !createdOnly.includes(key)));

// repeats-member-r13.json row 38: a second withdrawal of the same request is refused for each role.
const withdrawn = new WeakMap();
// An approved request: capabilities-sweep-time-off-20261215205531714.json rows 39 and 41 keep the status and the code. docs/api-behavior.md
// (Time off) has the message of an unrecorded run.

function withdraw({ params }, ctx) {
    const { state, role, userId } = ctx;
    if (!objectId(params.requestId)) return withoutText(400, 501);
    const record = state.timeOffRequests.find(row => row.id === params.requestId && row.policyId === params.policyId);
    if (!record) {
        if (withdrawn.get(state)?.has(params.requestId)) return denied;
        return unseenRequest();
    }
    if (record.userId !== userId && !administers(role)) {
        if (role !== "team_manager") return denied;
        // capabilities-sweep-targeted-task-billable-core8-hooks-20261216055344706.json row 168: for a managed user.
        const managed = manages(ctx, record.userId);
        if (managed === undefined) return;
        if (!managed) return outside("No recording withdraws the request of a user whom the team manager does not manage.", "role");
    }
    if (record.status?.statusType === "APPROVED") return withoutText(400, 400);
    if (record.status?.statusType !== "PENDING") return outside("No recording withdraws a rejected request.", "seed.timeOffRequests");
    return success(200, "reads-r13-admin.json#/rows/31", () => {
        withdrawn.set(state, (withdrawn.get(state) ?? new Set()).add(record.id));
        state.timeOffRequests.splice(state.timeOffRequests.indexOf(record), 1);
        // The reply keeps the status that the request had.
        return changedReply(record);
    });
}

function changeStatus({ params, body }, ctx) {
    const { state, role, userId, now } = ctx;
    if (!["APPROVED", "REJECTED"].includes(body.status)) {
        return refusal(400, 501, "You entered invalid value for field : 'You entered invalid value for enum type.'. " +
            "Value must be from the following set: [APPROVED, REJECTED]");
    }
    if (role === "member" || role === "project_manager") return denied;
    const record = state.timeOffRequests.find(row => row.id === params.requestId && row.policyId === params.policyId);
    if (!record) return unseenRequest();
    if (!administers(role)) {
        const managed = manages(ctx, record.userId), approver = find(state.policies, record.policyId)?.approve?.teamManagers === true;
        if (managed === undefined) return;
        if (!managed && !approver) return denied;
        if (!managed || !approver) return outside("A team manager is recorded only for a managed user and a policy that team managers approve, or with neither.", "seed.policies");
    }
    if (record.status?.statusType !== "PENDING") return outside("A status change is recorded only for a pending request.", "seed.timeOffRequests");
    return success(200, body.status === "APPROVED" ? "reads-effect-e2-admin.json#/rows/130" : rejected, () => {
        const caller = find(state.users, userId);
        record.status = { ...record.status, statusType: body.status, changedByUserId: userId, changedByUserName: caller?.name ?? "",
            changedAt: new Date(now).toISOString(), changedAtTimeZone: caller?.settings?.timeZone ?? "UTC" };
        return changedReply(record);
    });
}
const rejected = "spec/evidence/cassettes/elevation/capabilities-sweep-time-off-20261215205856671.json#/rows/42";

const deleted = new WeakMap();
/** The balance assignment that the caller deleted: Clockify answers a second deletion like the first. */
export const deletedAssignment = (state, id) => deleted.get(state)?.get(id);
/** Whether the user and the policy of the path are those of the balance assignment. */
const ownPath = (row, params) => (row.userId === params.userId && row.policyId === params.policyId) ||
    outside("A balance assignment is recorded only with its own user and policy in the path.", row.userId === params.userId ? "path.policyId" : "path.userId");

/** Adds to the balance that the policy gives the user. A user has one assignment for a policy. */
function addBalance(policyId, userId, amount, { state, workspaceId, nextId }) {
    const row = state.balanceAssignments.find(item => item.policyId === policyId && item.userId === userId);
    if (row) row.balance = row.accrued = Number(row.balance) + amount;
    else state.balanceAssignments.push({ id: nextId(), workspaceId, policyId, userId, balance: amount, accrued: amount, dateRange: null });
}

const amount = (value, name) => value === undefined ? 0 : typeof value === "number" && Number.isFinite(value) && value >= 0 ? value :
    outside("A balance is recorded only as a number from 0.", "body." + name);

/** The users of a balance write, when the policy holds them all and they are active. */
function balanceUsers(ids, policy, state) {
    const known = members(policy, state);
    if (ids.every(id => known.includes(id) && find(state.users, id)?.status !== "INACTIVE")) return ids;
    return outside("A balance is recorded only for active users of the policy.", "body.userIds");
}

function updateBalances({ params, body }, ctx) {
    const { state, role } = ctx;
    if (!Array.isArray(body.userIds) || !body.userIds.length) return refusal(400, 501, "must not be empty");
    const refused = limitOrRole("balances.update", body, administers(role));
    if (refused) return refused === "unknown" ? undefined : refused;
    const policy = find(state.policies, params.policyId), value = amount(body.value, "value");
    if (!policy) return role === "owner" ? withoutText(404, 501) : onlyOwner("path.policyId");
    if (value === undefined || !balanceUsers(body.userIds, policy, state)) return;
    return success(204, "omissions-balances-admin.json#/rows/7", () => {
        for (const id of body.userIds) addBalance(policy.id, id, value, ctx);
        return null;
    });
}

function readBalances(action, { params, query }, ctx) {
    const { state, role, userId } = ctx;
    if (!onlyQuery(query, "page", "page-size")) return;
    let rows;
    if (action === "balances.getForUser") {
        const checked = paged([], query);
        if (checked?.rows === undefined) return checked;
        const allowed = params.userId === userId || actsFor(ctx, params.userId);
        if (allowed !== true) return allowed === false ? denied : undefined;
        if (!find(state.users, params.userId)) return outside("No recording reads the balance of a user that the workspace does not have.", "path.userId");
        rows = state.policies.filter(policy => members(policy, state).includes(params.userId)).map(policy => balanceRow(policy, params.userId, ctx));
    } else {
        const checked = paged([], query);
        if (checked?.rows === undefined) return checked;
        const policy = find(state.policies, params.policyId);
        if (!policy) return unknownPolicy();
        const active = members(policy, state).filter(id => find(state.users, id)?.status !== "INACTIVE");
        // Another role sees its own row, and nothing when the policy does not hold the caller.
        if (!administers(role) && !active.includes(userId)) return denied;
        rows = (administers(role) ? active : [userId]).map(id => balanceRow(policy, id, ctx));
    }
    const page = paged(rows, query);
    return success(200, action === "balances.getForUser" ? "reads-role-owner-nulls.json#/rows/40" : "reads-r13-admin.json#/rows/30",
        { count: rows.length, balances: page.rows });
}

const assignments = {
    getBalanceAssignmentsForUserAndPolicy({ params, query }, ctx) {
        // repeats-timeoff.json row 13 also sends a page size. A user has one assignment for a policy.
        if (!onlyQuery(query, "page-size")) return;
        const allowed = params.userId === ctx.userId || actsFor(ctx, params.userId);
        if (allowed !== true) return allowed === false ? denied : undefined;
        if (!find(ctx.state.users, params.userId)) return outside("No recording reads the balance of a user that the workspace does not have.", "path.userId");
        return success(200, "reads-role-owner-nulls.json#/rows/27",
            ctx.state.balanceAssignments.filter(row => row.userId === params.userId && row.policyId === params.policyId));
    },
    createBalanceAssignment({ body }, ctx) {
        const { state, role } = ctx;
        if (!text(body.policyId)) return refusal(400, 501, "Policy is required");
        if (!Array.isArray(body.userIds) || !body.userIds.length) return refusal(400, 501, "must not be empty");
        if (body.balance === undefined || body.balance === null) return refusal(400, 501, "Balance has to be a positive value");
        const refused = limitOrRole("balanceAssignment.createBalanceAssignment", body, administers(role));
        if (refused) return refused === "unknown" ? undefined : refused;
        const policy = find(state.policies, body.policyId), balance = amount(body.balance, "balance");
        if (!policy) return outside("No recording assigns a balance of a policy with an unknown ID.", "body.policyId");
        if (balance === undefined || !balanceUsers(body.userIds, policy, state)) return;
        if (balance <= 0) return outside("A balance assignment is recorded only with a positive balance.", "body.balance");
        return success(201, "omissions-balances-admin.json#/rows/4", () => {
            for (const id of body.userIds) addBalance(policy.id, id, balance, ctx);
            return null;
        });
    },
    updateBalanceAssignment({ params, body }, ctx) {
        const refused = limitOrRole("balanceAssignment.updateBalanceAssignment", body, administers(ctx.role));
        if (refused) return refused === "unknown" ? undefined : refused;
        if (plain(body.dateRange)) {
            if (noSuchDay(body.dateRange.start, "body.dateRange.start") || noSuchDay(body.dateRange.end, "body.dateRange.end")) return;
            return day(body.dateRange.start) && day(body.dateRange.end) ? refusal(400, 501, "Unable to update balance. Date range must be null.") :
                refusal(400, 501, "Please make sure that 'start' is in the following format: YYYY-MM-DD%n Example: 2025-12-03");
        }
        const row = find(ctx.state.balanceAssignments, params.balanceAssignmentId), change = amount(body.balanceChange, "balanceChange");
        if (!row) return outside("No recording updates a balance assignment with this unknown ID.", "path.balanceAssignmentId");
        if (change === undefined || !ownPath(row, params)) return;
        return success(204, "omissions-balances-admin.json#/rows/16", () => {
            row.balance = row.accrued = Number(row.balance) + change;
            return null;
        });
    },
    deleteBalanceAssignment({ params, body }, { state, role, bodiless }) {
        if (bodiless) return refusal(400, 3002, "Required request body is missing.");
        if (!plain(body)) return outside("A deletion is recorded only with an object as its body.", "body");
        if (!administers(role)) return denied;
        const id = params.balanceAssignmentId, row = find(state.balanceAssignments, id), gone = deletedAssignment(state, id);
        if ((row ?? gone) && !ownPath(row ?? gone, params)) return;
        if (gone) return success(200, "repeats-timeoff.json#/rows/23", null);
        return row ? success(200, "repeats-timeoff.json#/rows/21", () => {
            state.balanceAssignments.splice(state.balanceAssignments.indexOf(row), 1);
            deleted.set(state, (deleted.get(state) ?? new Map()).set(id, row));
            return null;
        }) : outside("No recording deletes a balance assignment with this unknown ID.", "path.balanceAssignmentId");
    },
};

/** Clockify's answer to an operation on policies, requests, balances or balance assignments, or undefined with a reason. */
export function timeOff(action, request, ctx) {
    const [resource, verb] = action.split(".");
    if (action.startsWith("balances.") && verb !== "update") return readBalances(action, request, ctx);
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

const listStatuses = ["PENDING", "APPROVED", "REJECTED", "ALL"], listKeys = ["start", "end", "statuses", "users", "page", "pageSize"];
// A list that each role got.
const listedFor = { owner: "live-time-off.json#/rows/69", admin: "live-time-off.json#/rows/71", team_manager: "live-time-off.json#/rows/73",
    project_manager: "reads-r13-project-manager.json#/rows/2", member: "live-time-off.json#/rows/75" };
const noInstance = problem => refusal(400, 3002, "JSON parse error: Cannot construct instance of `GetTimeOffRequestsV1Request`, problem: " + problem);

/** Whether the caller may ask for the requests of these users: true, Clockify's refusal, or undefined with the reason. */
function asksFor(users, ctx) {
    const { role, userId } = ctx, others = users.filter(id => id !== userId);
    if (administers(role) || !others.length) return true;
    if (role !== "team_manager") return outside("No recording shows what this role gets when it asks for the requests of another user.", "body.users");
    const managed = others.map(id => manages(ctx, id));
    if (managed.includes(undefined)) return;
    if (managed.includes(true) || others.length < users.length) {
        return outside("A team manager is recorded only with a list of its own requests, or of a user that it does not manage.", "body.users");
    }
    return refusal(401, 401, "Unauthorized");
}

/** The answer to the body of a list: a success, whose rows timeOffRequests gives, or Clockify's refusal (live-time-off.json rows 69 to 94). */
function list({ body }, ctx) {
    const { start, end, statuses = [], users = [], page = 1, pageSize = 1 } = body, days = day(start) && day(end);
    if (ctx.bodiless) return outside("The list is recorded only with a JSON object as its body. An empty one asks for every pending request.", "body");
    if (Object.keys(body).some(key => !listKeys.includes(key))) return unaccepted("body", body, listKeys);
    if (!Array.isArray(statuses) || !statuses.every(text)) return outside("The list is recorded only with a list of statuses.", "body.statuses", listStatuses);
    if (!Array.isArray(users) || !users.every(objectId)) return outside("The list is recorded only with a list of user IDs in users.", "body.users");
    if (!Number.isSafeInteger(page) || page < 0) return outside("The page of this list is recorded only as a whole number from 0.", "body.page");
    if (!Number.isSafeInteger(pageSize)) return outside("The page size of this list is recorded only as a whole number.", "body.pageSize");
    for (const [key, value] of Object.entries({ start, end })) {
        if (value !== undefined && !days && !(instant(value) && inCalendar(value) && !day(value))) {
            return outside("The list is recorded only with times in start and end, or with days in both.", "body." + key);
        }
    }
    const allowed = asksFor(users, ctx);
    if (allowed === undefined) return;
    return unless([
        days && noInstance("Dates must be in ISO date format [1996-03-15T23:59:59.999Z] and 'end' must be after 'start'"),
        // The recorder kept the code of this refusal, and not its text. An end alone is accepted.
        !days && start !== undefined && end === undefined && withoutText(400, 3002),
        !days && Date.parse(start) > Date.parse(end) && noInstance(`Start datetime ${start} is greater than end datetime ${end}.`),
        statuses.some(status => !listStatuses.includes(status)) &&
            refusal(400, 501, `You entered invalid value for field : 'statuses'. Value must be from the following set: [${listStatuses.join(", ")}]`),
        pageSize < 1 && refusal(400, 501, "Page size must be a positive value."),
        pageSize > 200 && refusal(400, 501, "Page size cannot be larger than 200."),
        allowed !== true && allowed,
    ], "body", success(200, listedFor[ctx.role]));
}

/**
 * The requests that the caller sees, the latest start first. Of two with the same start the newer request comes first. Each row has the
 * balance that the user has now (live-time-off.json rows 69 and 100).
 */
export function timeOffRequests({ body = {} }, ctx) {
    const { state, role, userId } = ctx, { start, end, statuses, users } = body, rows = [];
    // Without statuses the list holds the pending requests only (reads-effect-e2-admin.json row 131: an approved request of the period is
    // not there; reads-r13-admin.json row 28).
    const wanted = statuses?.length ? statuses : ["PENDING"], began = row => Date.parse(row.timeOffPeriod?.period?.start);
    for (const row of state.timeOffRequests.toReversed()) {
        if (!wanted.includes("ALL") && !wanted.includes(row.status?.statusType)) continue;
        if (users?.length && !users.includes(row.userId)) continue;
        if (began(row) > Date.parse(end) || Date.parse(row.timeOffPeriod?.period?.end) < Date.parse(start)) continue;
        if (row.userId !== userId && !administers(role)) {
            // reads-r13-team-manager.json row 2: the pending requests of users whom the caller does not manage are not there.
            const managed = holdsRole(role, "team_manager") && manages(ctx, row.userId);
            if (managed === undefined) return;
            if (managed) return outside("No recording lists the time-off request of a managed user for the team manager.", "role");
            continue;
        }
        const policy = find(state.policies, row.policyId), { total, used } = policy ? balanceOf(policy, row.userId, state) : {};
        rows.push(policy ? { ...row, balance: total - used } : row);
    }
    return rows.sort((a, b) => began(b) - began(a));
}
