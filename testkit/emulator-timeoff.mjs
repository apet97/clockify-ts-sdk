// Time-off policies, requests, balances and balance assignments, answered from local state.
// Admission and the behaviour model decide the status; these handlers only compute the body.
import { administers, holdsRole } from "./emulator-controls.mjs";
import { outside, text } from "./emulator-values.mjs";

const ids = filter => Array.isArray(filter?.ids) ? filter.ids.filter(text) : [];
const defaultBalance = 0;

// Reasons for a request that state cannot answer. Each returns undefined, as `outside` does.
const absent = (table) => outside("The seed holds no record in " + table + " with this ID.", "seed." + table);
const wants = (parameter, form) => outside("The twin answers this request only when " + parameter + " is " + form + ".", parameter);
const whole = "a whole number from 1";
const filled = "text that is not empty";
const noRequest = () => outside("The seed holds no time-off request with this ID for this policy.", "seed.timeOffRequests");

/** A policy as the recorded replies show it. Input keys outside the record are dropped. */
function policyRecord(body, current, { workspaceId, nextId }) {
    const approve = body.approve ?? current?.approve ?? {};
    return {
        id: current?.id ?? nextId(), workspaceId,
        name: body.name ?? current?.name,
        allowNegativeBalance: body.allowNegativeBalance ?? current?.allowNegativeBalance ?? false,
        allowHalfDay: body.allowHalfDay ?? current?.allowHalfDay ?? false,
        archived: body.archived ?? current?.archived ?? false,
        timeUnit: body.timeUnit ?? current?.timeUnit ?? "DAYS",
        userIds: body.users ? ids(body.users) : current?.userIds ?? [],
        userGroupIds: body.userGroups ? ids(body.userGroups) : current?.userGroupIds ?? [],
        everyoneIncludingNew: body.everyoneIncludingNew ?? current?.everyoneIncludingNew ?? false,
        approve: { requiresApproval: approve.requiresApproval ?? false, teamManagers: approve.teamManagers ?? false,
            specificMembers: approve.specificMembers ?? false, userIds: Array.isArray(approve.userIds) ? approve.userIds : [] },
        projectId: current?.projectId ?? null, automaticTimeEntryCreation: current?.automaticTimeEntryCreation ?? null,
    };
}

function members(policy, state) {
    if (policy.everyoneIncludingNew) return state.users.filter(user => user.status === "ACTIVE").map(user => user.id);
    const fromGroups = state.groups.filter(group => policy.userGroupIds?.includes(group.id)).flatMap(group => group.userIds ?? []);
    return [...new Set([...(policy.userIds ?? []), ...fromGroups])];
}

function balanceRow(policy, userId, state, workspaceId) {
    const used = state.timeOffRequests.filter(row => row.policyId === policy.id && row.userId === userId &&
        ["PENDING", "APPROVED"].includes(row.status?.statusType)).reduce((sum, row) => sum + (row.balanceDiff ?? 0), 0);
    const granted = (state.balanceAssignments ?? []).filter(row => row.policyId === policy.id && row.userId === userId)
        .reduce((sum, row) => sum + (Number(row.balance) || 0), defaultBalance);
    const user = state.users.find(row => row.id === userId);
    return { id: policy.id + userId, workspaceId, policyId: policy.id, policyName: policy.name, policyArchived: policy.archived,
        policyTimeUnit: policy.timeUnit, userId, userName: user?.name ?? "", balance: granted - used, used, total: granted,
        negativeBalanceLimit: null };
}

function request(policy, userId, body, { state, workspaceId, nextId, userId: caller }) {
    const period = body?.timeOffPeriod?.period ?? {};
    const start = typeof period.start === "string" ? period.start : null;
    const end = typeof period.end === "string" ? period.end : start;
    const days = start && end ? Math.max(1, Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000) + 1) : 1;
    const name = id => state.users.find(user => user.id === id)?.name ?? "";
    return {
        id: nextId(), workspaceId, policyId: policy.id, policyName: policy.name, userId, userName: name(userId),
        requesterUserId: caller, requesterUserName: name(caller), note: body?.note ?? "", timeUnit: policy.timeUnit,
        balanceDiff: days,
        status: { statusType: policy.approve?.requiresApproval ? "PENDING" : "APPROVED", changedByUserId: null,
            changedByUserName: null, changedForUserName: null, changedAt: null, note: null },
        timeOffPeriod: { period: { start, end }, halfDay: false, halfDayPeriod: "NOT_DEFINED", halfDayHours: null },
    };
}

// Recorded withdraw and status-change replies carry no time unit; only the create replies do.
const withoutUnit = record => Object.fromEntries(Object.entries(record).filter(([key]) => key !== "timeUnit"));

/** Compute a time-off reply. Undefined means the request is outside what local state can answer. */
export function timeOff(action, { params, query, body = {} }, ctx) {
    const { state, workspaceId, role, userId } = ctx;
    state.balanceAssignments ??= [];
    const policy = state.policies.find(row => row.id === params.policyId);
    const sized = (rows, page = query?.page ?? body.page, size = query?.["page-size"] ?? body.pageSize) => {
        const number = Number(page ?? 1), limit = Number(size ?? 50);
        if (!Number.isSafeInteger(number) || number < 1) return wants(query?.page != null ? "query.page" : "body.page", whole);
        if (!Number.isSafeInteger(limit) || limit < 1) return wants(query?.["page-size"] != null ? "query.page-size" : "body.pageSize", whole);
        return rows.slice((number - 1) * limit, number * limit);
    };
    switch (action) {
        case "timeOffPolicies.create": {
            if (!text(body.name)) return wants("body.name", filled);
            if (state.policies.some(row => row.name === body.name)) {
                return outside("The twin creates a policy only under a name that no seeded policy holds.", "body.name");
            }
            const record = policyRecord(body, undefined, ctx);
            return () => {
                state.policies.push(record);
                return record;
            };
        }
        case "timeOffPolicies.get": {
            if (!policy) return absent("policies");
            // Another caller than an administrator reads no color, approval rule or assignment (probe-reads-by-id.json).
            return { ...policyRecord({}, policy, ctx), ...(!administers(role) &&
                { color: null, approve: null, userIds: null, userGroupIds: null, automaticTimeEntryCreation: null }) };
        }
        case "timeOffPolicies.update": {
            if (!policy) return absent("policies");
            if (!text(body.name)) return wants("body.name", filled);
            const record = policyRecord(body, policy, ctx);
            return () => Object.assign(policy, record);
        }
        case "timeOffPolicies.updateStatus": {
            if (!policy) return absent("policies");
            if (!["ACTIVE", "ARCHIVED"].includes(body.status)) return wants("body.status", "ACTIVE or ARCHIVED");
            return () => Object.assign(policy, policyRecord({ archived: body.status === "ARCHIVED" }, policy, ctx));
        }
        case "timeOffPolicies.delete": {
            if (!policy) return absent("policies");
            return () => {
                state.policies.splice(state.policies.indexOf(policy), 1);
                return policyRecord({}, policy, ctx);
            };
        }
        case "timeOff.submit":
        case "timeOff.submitForUser": {
            const target = params.userId ?? userId;
            if (!policy) return absent("policies");
            if (policy.archived) return outside("The twin takes a time-off request only for a policy that is not archived.", "seed.policies");
            if (!state.users.some(user => user.id === target)) return absent("users");
            const record = request(policy, target, body, ctx);
            return () => {
                state.timeOffRequests.push(record);
                return record;
            };
        }
        case "timeOff.withdraw": {
            const record = state.timeOffRequests.find(row => row.id === params.requestId && row.policyId === params.policyId);
            if (!record) return noRequest();
            return () => {
                state.timeOffRequests.splice(state.timeOffRequests.indexOf(record), 1);
                return { ...withoutUnit(record), status: { ...record.status, statusType: "WITHDRAWN" } };
            };
        }
        case "timeOff.changeTimeOffRequestStatus": {
            const record = state.timeOffRequests.find(row => row.id === params.requestId && row.policyId === params.policyId);
            if (!record) return noRequest();
            if (!text(body.status)) return wants("body.status", filled);
            return () => {
                record.status = { ...record.status, statusType: body.status, changedByUserId: userId, note: body.note ?? null };
                return withoutUnit(record);
            };
        }
        case "timeOff.list": {
            const everyone = administers(role) || holdsRole(role, "team_manager");
            let rows = state.timeOffRequests.filter(row => everyone || row.userId === userId);
            const wanted = Array.isArray(body.users) ? body.users.filter(text) : [];
            if (wanted.length) rows = rows.filter(row => wanted.includes(row.userId));
            const statuses = Array.isArray(body.statuses) ? body.statuses.filter(value => value !== "ALL") : [];
            if (statuses.length) rows = rows.filter(row => statuses.includes(row.status?.statusType));
            const page = sized(rows);
            return page && { count: rows.length, requests: page };
        }
        case "balances.getForUser": {
            const rows = state.policies.filter(row => members(row, state).includes(params.userId))
                .map(row => balanceRow(row, params.userId, state, workspaceId));
            const page = sized(rows);
            return page && { count: rows.length, balances: page };
        }
        case "balances.listForPolicy": {
            if (!policy) return absent("policies");
            const rows = members(policy, state).map(id => balanceRow(policy, id, state, workspaceId));
            const page = sized(rows);
            return page && { count: rows.length, balances: page };
        }
        case "balances.update": return policy ? () => null : absent("policies");
        case "balanceAssignment.getBalanceAssignmentsForUserAndPolicy":
            return state.balanceAssignments.filter(row => row.userId === params.userId && row.policyId === params.policyId);
        case "balanceAssignment.createBalanceAssignment": {
            if (!state.policies.some(row => row.id === body.policyId)) return wants("body.policyId", "the ID of a seeded policy");
            if (!Array.isArray(body.userIds)) return wants("body.userIds", "a list");
            return () => {
                const rows = body.userIds.map(target => ({ id: ctx.nextId(), workspaceId, userId: target, policyId: body.policyId,
                    balance: body.balance, note: body.note ?? "" }));
                state.balanceAssignments.push(...rows);
                return rows;
            };
        }
        case "balanceAssignment.updateBalanceAssignment":
        case "balanceAssignment.deleteBalanceAssignment": {
            const record = state.balanceAssignments.find(row => row.id === params.balanceAssignmentId);
            if (!record) return absent("balanceAssignments");
            return () => {
                if (action.startsWith("balanceAssignment.delete")) state.balanceAssignments.splice(state.balanceAssignments.indexOf(record), 1);
                else record.balance = Number(record.balance) + Number(body.balanceChange ?? 0);
                return null;
            };
        }
    }
    return outside("The twin holds no response or state change for this time-off operation.");
}
