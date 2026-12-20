import { isDeepStrictEqual as equal } from "node:util";
import { administers, rosterAssignment } from "./emulator-controls.mjs";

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

function control(action, params, { query = {}, body }, { seed, userId, role }) {
    const { workspaceId } = params;
    const list = action === balances;
    if (!equal(query, list ? { "page-size": "5" } : {})) return;
    const [resource, verb] = action.split(".");
    const holiday = resource === "holidays";
    const rows = holiday ? seed.holidays : seed.policies;
    const create = verb === "create";
    const archived = verb === "delete" && !holiday;
    const current = create ? undefined : unique(rows, holiday ? params.holidayId : params.policyId);
    const groupId = create ? body?.userGroups?.ids?.[0] : current?.userGroupIds?.[0];
    const none = create && equal(body?.userGroups?.ids, []);
    if (!none && !emptyGroup(seed, groupId, workspaceId)) return;
    if (!create && (!key(current?.id) || !key(current.name) ||
        !equal(current, saved(current.id, current.name, workspaceId, groupId, holiday, archived)))) return;
    if (create || verb === "update") {
        if (!key(body?.name) || !equal(body, input(body.name, groupId, holiday, create)) ||
            (holiday && !create && body.name.length > holidayUpdateNameMaxLength) ||
            rows?.some(item => item.name?.toLowerCase?.() === body.name.toLowerCase())) return;
    } else if (verb === "updateStatus") {
        if (!equal(body, { status: "ARCHIVED" })) return;
    } else if (body !== undefined) return;
    const facts = holiday ? { empty: true, ...(!none && { groupOnly: true }) } :
        { policyScope: none ? "none" : "emptyGroup", archived };
    if (action === assignments) {
        if (!Array.isArray(seed.users) || rosterAssignment(seed.users, userId, workspaceId)?.role !== role ||
            !rosterAssignment(seed.users, params.userId, workspaceId)) return;
        facts.subject = userId === params.userId ? "self" : "other";
    }
    return { rows, holiday, none, verb, groupId, current, facts };
}

export function calendarFacts(action, params, request, ctx) {
    return control(action, params, request, ctx)?.facts;
}

// Holidays renamed since creation. Deleting one replies with only its ID and name, as recorded.
const renamed = new WeakSet();

export function calendarRequest(action, params, request, ctx) {
    const c = control(action, params, request, { ...ctx, seed: ctx.state });
    if (!c || c.none) return;
    const { rows, holiday, verb, groupId, current } = c;
    if (action === assignments) return [];
    if (!administers(ctx.role)) return;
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
