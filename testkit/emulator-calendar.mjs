import { isDeepStrictEqual as equal } from "node:util";
import { administers, rosterAssignment } from "./emulator-controls.mjs";
import { explained, outside } from "./emulator-values.mjs";

const datePeriod = { startDate: "2099-06-01", endDate: "2099-06-01" };
const approve = { requiresApproval: false, teamManagers: false, specificMembers: false, userIds: [] };
const policy = { allowHalfDay: false, allowNegativeBalance: false, archived: false, approve };
const assignments = "balanceAssignment.getBalanceAssignmentsForUserAndPolicy";
const balances = "balances.listForPolicy";
const holidayUpdateNameMaxLength = 50;

export function calendarAction(action) {
    return action === balances || action === assignments ||
        /^timeOffPolicies\.(create|get|update|updateStatus|delete)$/.test(action) ||
        /^holidays\.(create|update|delete)$/.test(action);
}

const key = value => typeof value === "string" && !!value && value.trim() === value && value !== "redacted";
function unique(rows, id) {
    if (!Array.isArray(rows) || !key(id)) return;
    const found = rows.filter(row => row?.id === id);
    if (found.length === 1) return found[0];
}

function emptyGroup(seed, groupId, workspaceId) {
    const group = unique(seed.groups, groupId);
    return group && (group.workspaceId === undefined || group.workspaceId === workspaceId) &&
        !seed.users?.some(user => user.id === groupId) && equal(group.userIds, []) &&
        (group.teamManagers === undefined || equal(group.teamManagers, [])) &&
        Object.keys(group).every(k => ["id", "name", "workspaceId", "userIds", "teamManagers"].includes(k));
}

function input(name, groupId, holiday, create) {
    const nobody = { contains: "CONTAINS", status: "ACTIVE", ids: [] };
    const common = { name, everyoneIncludingNew: false, users: nobody,
        userGroups: { ...nobody, ids: groupId === undefined ? [] : [groupId] } };
    if (holiday) return { ...common, datePeriod, occursAnnually: false,
        automaticTimeEntryCreation: { enabled: false, defaultEntities: {} } };
    return { ...common, ...policy, color: "#8BC34A", hasExpiration: false,
        ...(create ? { timeUnit: "DAYS" } : { toilSyncMethod: "IGNORE_NEW_USERS" }) };
}

function saved(id, name, workspaceId, groupId, holiday, archived) {
    const common = { id, name, workspaceId, userIds: [], userGroupIds: [groupId], everyoneIncludingNew: false };
    return holiday ? { ...common, datePeriod: { ...datePeriod }, occursAnnually: false, automaticTimeEntryCreation: false } :
        { ...common, ...policy, approve: structuredClone(approve), archived, timeUnit: "DAYS",
            projectId: null, automaticTimeEntryCreation: null };
}

/** Says that the body differs from the recorded body `want`. Names the first field that differs, and its recorded value or the recorded fields. */
function differs(body, want) {
    const field = Object.keys({ ...want, ...body }).find(name => !equal(body[name], want[name]));
    if (field !== undefined && field in want) {
        return outside("The one recorded body of this request has " + field + " " + JSON.stringify(want[field]) + ".", "body." + field);
    }
    return outside("The body differs from the one recorded body of this request.", field === undefined ? "body" : "body." + field,
        Object.keys(want).map(name => "body." + name));
}

function control(action, params, { query = {}, body }, { seed, userId, role }) {
    const { workspaceId } = params;
    const list = action === balances;
    if (!equal(query, list ? { "page-size": "5" } : {})) {
        return list ? outside("The balance list is recorded only with page-size 5 and no other query parameter.", "query.page-size") :
            outside("No recording of this request has a query parameter.", Object.keys(query ?? {}).map(name => "query." + name)[0]);
    }
    const [resource, verb] = action.split(".");
    const holiday = resource === "holidays";
    const kind = holiday ? "holiday" : "policy";
    const table = holiday ? "seed.holidays" : "seed.policies";
    const rows = holiday ? seed.holidays : seed.policies;
    const create = verb === "create";
    const archived = verb === "delete" && !holiday;
    const current = create ? undefined : unique(rows, holiday ? params.holidayId : params.policyId);
    if (!create && !current) return outside("The seed does not hold one " + kind + " with the ID of the path.", "path." + kind + "Id");
    const groupId = create ? body?.userGroups?.ids?.[0] : current?.userGroupIds?.[0];
    const none = create && equal(body?.userGroups?.ids, []);
    if (!none && !emptyGroup(seed, groupId, workspaceId)) {
        return outside((create ? "A creation is recorded for no group, or for" : "The recorded " + kind + " is for") +
            " one seed group that has no members and no team managers.", create ? "body.userGroups.ids" : "seed.groups");
    }
    if (!create) {
        if (!holiday && current.archived !== archived) {
            return outside("A policy deletion is recorded only on an archived policy. Other policy requests are recorded on an active one.", table);
        }
        if (!key(current.id) || !key(current.name) ||
            !equal(current, saved(current.id, current.name, workspaceId, groupId, holiday, archived))) {
            return outside("The seed " + kind + " is recorded only with the fields and the default values that the twin writes.", table);
        }
    }
    if (create || verb === "update") {
        if (!key(body?.name)) return outside("The name is recorded only as non-empty text with no space at either end.", "body.name");
        const want = input(body.name, groupId, holiday, create);
        if (!equal(body, want)) return differs(body, want);
        if (holiday && !create && body.name.length > holidayUpdateNameMaxLength) {
            return outside("No recording renames a holiday to a name longer than " + holidayUpdateNameMaxLength + " characters.", "body.name");
        }
        if (rows?.some(item => item.name?.toLowerCase?.() === body.name.toLowerCase())) {
            return outside("No recording uses a name that a seed " + kind + " has.", "body.name");
        }
    } else if (verb === "updateStatus") {
        if (!equal(body, { status: "ARCHIVED" })) return outside("Only the status change to ARCHIVED is recorded.", "body.status");
    } else if (body !== undefined) return outside("This request is recorded only without a body.", "body");
    const facts = holiday ? { empty: true, ...(!none && { groupOnly: true }) } :
        { policyScope: none ? "none" : "emptyGroup", archived };
    if (action === assignments) {
        if (!Array.isArray(seed.users) || rosterAssignment(seed.users, userId, workspaceId)?.role !== role) {
            return outside("The seed roster does not give the caller this role.", "seed.users");
        }
        if (!rosterAssignment(seed.users, params.userId, workspaceId)) {
            return outside("The seed roster has no active member with the user ID of the path.", "path.userId");
        }
        facts.subject = userId === params.userId ? "self" : "other";
    }
    return { rows, holiday, none, verb, groupId, current, facts };
}

// With model decisions the caller asks the time-off model when this module gives no answer, so no reason from here stands.
const recorded = (probe, decide) => probe ? explained(decide)[0] : decide();

export function calendarFacts(action, params, request, ctx) {
    return recorded(ctx.decisions === "model", () => control(action, params, request, ctx))?.facts;
}

// Holidays renamed since creation. Deleting one replies with only its ID and name, as recorded.
const renamed = new WeakSet();

export function calendarRequest(action, params, request, ctx) {
    // No model prepares a holiday, so the reason for a holiday stands.
    return recorded(ctx.environment?.decisions === "model" && !action.startsWith("holidays."), () => prepare(action, params, request, ctx));
}

function prepare(action, params, request, ctx) {
    const c = control(action, params, request, { ...ctx, seed: ctx.state });
    if (!c) return;
    if (c.none) return outside("The twin holds no response for a creation that names no user group.", "body.userGroups.ids");
    const { rows, holiday, verb, groupId, current } = c;
    if (action === assignments) return [];
    if (!administers(ctx.role)) return outside("The twin holds a response for this operation only for an administrator.", "role");
    if (action === balances) return { count: 0, balances: [] };
    if (verb === "get") return current;
    return () => {
        if (verb === "create") {
            const row = saved(ctx.nextId(), request.body.name, ctx.workspaceId, groupId, holiday, false);
            rows.push(row);
            return row;
        }
        if (verb === "delete") {
            rows.splice(rows.indexOf(current), 1);
            if (holiday && renamed.has(current)) return { id: current.id, name: current.name };
            return holiday ? { ...current, automaticTimeEntryCreation: { enabled: false }, users: null, userGroups: null } : null;
        }
        if (verb === "updateStatus") current.archived = true;
        else current.name = request.body.name;
        if (holiday) renamed.add(current);
        return current;
    };
}
