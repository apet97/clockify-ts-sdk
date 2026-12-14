import { pathToFileURL } from "node:url";

import { parseId } from "@apet97/clockify115-sdk/domain";
import { operations } from "@apet97/clockify115-sdk/operations";

import { withEmptyGroup } from "./elevation-empty-group.mjs";
import { identify } from "./elevation-entities.mjs";
import { failRun, roleNames, runElevation } from "./elevation.mjs";

const id = (value) => typeof value === "string" && /^[a-f0-9]{24}$/.test(value);
const empty = (items) => Array.isArray(items) && items.length === 0;
const self = (role) => ({ subject: role === "owner" ? "self" : "other" });
const modes = ["--reads", "--policies", "--group-policy", "--counterparts"];
const approved = { approvalState: "APPROVED" };
const readGrants = "balanceAssignment.getBalanceAssignmentsForUserAndPolicy";

export function policyBody(name, groupId) {
    const nobody = () => ({ contains: "CONTAINS", ids: [], status: "ACTIVE" });
    return {
        name, color: "#8BC34A", timeUnit: "DAYS", allowHalfDay: false, hasExpiration: false,
        allowNegativeBalance: false, archived: false, everyoneIncludingNew: false,
        approve: { requiresApproval: false, specificMembers: false, teamManagers: false, userIds: [] },
        users: nobody(), userGroups: { ...nobody(), ids: groupId ? [groupId] : [] },
    };
}

export function checkPolicy(record, workspaceId, policyId, name, archived, groupId) {
    const groups = record?.userGroupIds;
    const matched = groupId ? Array.isArray(groups) && groups.length === 1 && groups[0] === groupId : empty(groups);
    if (record?.id !== policyId || record.workspaceId !== workspaceId || record.name !== name ||
        record.archived !== archived || record.everyoneIncludingNew !== false ||
        !empty(record.userIds) || !matched || record.automaticAccrual != null ||
        record.automaticTimeEntryCreation?.enabled === true || record.approve?.userIds?.length) {
        throw new Error("unconfirmed_empty_policy");
    }
}

async function ownerId(ctx, owner) {
    ctx.mark("policy-owner");
    const users = await owner.users.list({ "include-roles": true, "page-size": 200 });
    const selected = users.filter((u) => u.roles?.some((r) => r.role === "WORKSPACE_OWN"));
    if (selected.length !== 1 || !id(selected[0].id)) throw new Error("unknown_workspace_owner");
    return selected[0].id;
}

function measure(ctx, role, counts, verify) {
    const { calls, clients, last, mark, workspace, workspaceId } = ctx;
    const ws = clients[role].workspace(workspaceId);
    return async (name, entity, request, validate) => {
        const operation = operations().get(name);
        const expected = verify && ws.can(name, { role, plan: workspace.featureSubscriptionType,
            settings: workspace.workspaceSettings, entity });
        const [resource, method] = name.split(".");
        if (operation?.method !== "GET" && resource !== "timeOffPolicies") throw new Error("disallowed_action");
        const start = calls();
        mark("policy-attempt", { entity });
        let data;
        let error;
        try {
            data = await ws[resource][method](request);
        } catch (caught) {
            if (![400, 403, 404, 409, 422].includes(caught?.statusCode)) throw caught;
            error = caught;
        }
        const row = last();
        if (calls() !== start + 1 || row.operationId !== operation.operationId || row.role !== role ||
            (error ? error.statusCode !== row.status : !(row.status >= 200 && row.status < 300))) {
            throw new Error("operation_mismatch");
        }
        if (!error) validate?.(data);
        // A create is not evidence for the empty policy until the owner read agrees.
        if (name !== "timeOffPolicies.create" || error) row.case = "probe";
        const result = error ? row.status === 403 ? "restricted" : "unknown" : "supported";
        counts[result]++;
        if (verify && result !== expected.status) counts.mismatches++;
        return { ok: !error, data, row };
    };
}

// Confirm an exact, workspace-scoped link using a second GET. A non-null
// approvalRequestId, a date in the period or an approval setting alone is insufficient.
export async function confirmExample(ctx, owner, response, row) {
    const { workspaceId, last, mark } = ctx;
    for (const [index, item] of response.entries()) {
        const request = item?.approvalRequest;
        if (request?.status?.state !== "APPROVED" || request.workspaceId !== workspaceId ||
            (request.type !== undefined && !["TIMESHEET", "TIMESHEET_AND_EXPENSE"].includes(request.type)) ||
            !id(request.id) || !id(request.owner?.userId) || !Array.isArray(item.entries)) continue;
        const approvalId = parseId("approvalRequest", request.id);
        const linked = item.entries.find((entry) => id(entry?.id) && entry.approvalRequestId === approvalId);
        if (!linked) continue;
        mark("confirm-approved-entry");
        const actual = await owner.timeEntries.get({ timeEntryId: linked.id });
        // In the approval list the hydrated entry has an approvalRequestId. The
        // standalone GET can omit that field. A conflicting value (even null)
        // must never be overwritten by the approved state from the list.
        const sameInterval = ["start", "end"].every((part) => {
            const stamp = Date.parse(linked.timeInterval?.[part]);
            return Number.isFinite(stamp) && stamp === Date.parse(actual.timeInterval?.[part]);
        });
        const omitted = !Object.hasOwn(actual, "approvalRequestId");
        if (actual.id !== linked.id || actual.userId !== request.owner.userId || actual.workspaceId !== workspaceId ||
            (omitted ? !sameInterval : actual.approvalRequestId !== request.id) ||
            (linked.billable !== undefined && linked.billable !== actual.billable) ||
            (linked.project?.id && linked.project.id !== actual.projectId) ||
            (linked.task?.id && linked.task.id !== actual.taskId)) {
            last().observed = "approved-link-not-confirmed";
            return false;
        }
        // Keep only the identifiers already projected by the guarded recorder.
        const projected = last().response;
        const approvalRequestId = omitted ? ctx.project(request.id) : projected?.approvalRequestId;
        const placeholders = [projected?.id, approvalRequestId, projected?.userId, projected?.workspaceId];
        if (placeholders.some((value) => typeof value !== "string" || !/^0{20}\d{4}$/.test(value))) {
            throw new Error("missing_anonymous_reference");
        }
        const { id: entryId, userId, workspaceId: target } = projected;
        const interval = sameInterval ? { timeInterval: { start: projected.timeInterval.start, end: projected.timeInterval.end } } : {};
        last().response = { id: entryId, ...(!omitted && { approvalRequestId }), userId, workspaceId: target, ...interval };
        last().observed = omitted ? "approved-link-by-id-owner-interval" : "approved-id-and-owner-confirmed";
        row.response[index] = {
            approvalRequest: { id: approvalRequestId, owner: { userId }, workspaceId: target, status: { state: "APPROVED" } },
            entries: [{ id: entryId, approvalRequestId, ...interval }],
        };
        return { actual, request, linked };
    }
    return false;
}

async function reads(ctx, owner, userId, probes, counts) {
    for (const [role, probe] of probes) {
        const { ok, data, row } = await probe("approvals.list", approved, { status: "APPROVED", "page-size": 100 });
        if (ok) {
            if (!Array.isArray(data)) throw new Error("unexpected_approval_list");
            const matches = data.filter((item) => item?.approvalRequest?.status?.state === "APPROVED").length;
            const confirmed = Boolean(await confirmExample(ctx, owner, data, row));
            row.observed = "approved-first-page-" + matches + "-confirmed-example-" + confirmed;
            if (confirmed) counts.confirmed++;
        }
        await probe("balances.getForUser", self(role), { userId, "page-size": 5 });
    }
}

// The earlier reads used the owner as the target for all four keys. The
// complementary cases use the member for the owner and self for each other
// key. Verify the actors rather than guessing among duplicate roster roles.
async function counterparts(ctx, owner, probes) {
    const { workspaceId, workspace, prefix, mark, last } = ctx;
    const settings = workspace.workspaceSettings;
    if (!id(workspaceId) || workspace.id !== workspaceId || !/^zz-sdk-test-\d{17}-$/.test(prefix) ||
        settings.lockTimeEntries !== null || settings.automaticLock !== null ||
        ["forceProjects", "forceTasks", "forceTags", "forceDescription"].some((key) => settings[key] !== false)) {
        throw new Error("unlocked_policy_baseline_required");
    }
    const actors = await identify(ctx, owner);
    const targets = [];
    for (const [role, probe] of probes) {
        const userId = actors.get(role === "owner" ? "member" : role);
        const subject = role === "owner" ? "other" : "self";
        const status = "WITHDRAWN_APPROVAL";
        await probe("approvals.list", { approvalState: status }, { status, "page-size": 5 }, (data) => {
            if (!Array.isArray(data)) throw new Error("unexpected_approval_list");
        });
        await probe("balances.getForUser", { subject }, { userId, "page-size": 5 });
        targets.push({ probe, userId, subject });
    }

    // A single disposable policy is enough for all four GETs. Keep its
    // observations out of the compiler until both cleanup checks succeed.
    const rows = [];
    await withEmptyGroup(ctx, async (group) => {
        const name = prefix + "counterparts";
        async function absent() {
            mark("policy-absence");
            const list = await owner.timeOffPolicies.list({ name, status: "ALL", "page-size": 200 });
            if (!empty(list) || last().lastPage === false) throw new Error("policy_absence_unconfirmed");
        }
        await absent();
        await group.verify();
        mark("setup-empty-policy");
        const policy = await owner.timeOffPolicies.create(policyBody(name, group.groupId));
        const policyId = policy?.id;
        if (last().status !== 201 || !id(policyId) || [workspaceId, group.groupId, ...actors.values()].includes(policyId)) {
            throw new Error("unverified_policy");
        }
        const ref = { policyId };
        const check = (value, archived = false) => checkPolicy(value, workspaceId, policyId, name, archived, group.groupId);
        check(policy);
        async function confirm() {
            await group.verify();
            mark("verify-empty-policy");
            check(await owner.timeOffPolicies.get(ref));
        }
        try {
            await confirm();
            for (const { probe, userId, subject } of targets) {
                const entity = { policyScope: "emptyGroup", archived: false, subject };
                const { row } = await probe(readGrants, entity, { policyId, userId }, (grants) => {
                    if (!empty(grants)) throw new Error("unexpected_policy_assignment");
                });
                row.case = "counterpart-read";
                rows.push(row);
            }
        } finally {
            await confirm();
            mark("cleanup-policy");
            check(await owner.timeOffPolicies.updateStatus({ policyId, status: "ARCHIVED" }), true);
            await owner.timeOffPolicies.delete(ref);
            await absent();
        }
    });
    for (const row of rows) row.case = "probe";
}

async function fixture(ctx, owner, userId, role, probe, canSetUp, group) {
    const scope = { policyScope: group ? "emptyGroup" : "none", archived: false };
    const { workspaceId, prefix, mark, last } = ctx;
    const name = prefix + role.replace("_", "-");
    const create = policyBody(name, group?.groupId);
    await group?.verify();
    const made = await probe("timeOffPolicies.create", scope, create);
    if (!made.ok && !(canSetUp && made.row.status === 403)) return false;
    mark("setup-empty-policy");
    const policy = made.ok ? made.data : await owner.timeOffPolicies.create(create);
    const policyId = policy?.id;
    if (!id(policyId) || policy.workspaceId !== workspaceId || policy.name !== name) throw new Error("unverified_policy");
    const ref = { policyId };
    let archived = policy.archived === true;
    let deleted = false;
    const check = (value, expected = name, closed = false) => checkPolicy(value, workspaceId, policyId, expected, closed, group?.groupId);
    try {
        check(policy);
        mark("verify-empty-policy");
        check(await owner.timeOffPolicies.get(ref));
        if (made.ok) made.row.case = "probe";
        last().observed = group ? "only-empty-group-no-accrual" : "no-users-no-groups-no-accrual";
        await probe("timeOffPolicies.get", scope, ref, (value) => check(value));
        await probe("balances.listForPolicy", scope, { ...ref, "page-size": 5 });
        await probe(readGrants, { ...scope, ...self(role) }, { ...ref, userId });
        if (group && ctx.ids) {
            // The settings batch already verified the four role keys against the roster.
            const target = ctx.ids[role === "owner" ? "member" : role];
            if (!id(target) || target === userId) throw new Error("unverified_counterpart");
            const subject = role === "owner" ? "other" : "self";
            await probe(readGrants, { ...scope, subject }, { ...ref, userId: target }, (grants) => {
                if (!empty(grants)) throw new Error("unexpected_policy_assignment");
            });
        }

        // Replace only our own fixture with its original empty scope. The corrected
        // update schema omits timeUnit and supports explicitly ignoring new users.
        const fields = { ...create };
        delete fields.timeUnit;
        const revised = name + "-edited";
        const edited = await probe("timeOffPolicies.update", scope, {
            ...ref, ...fields, name: revised, toilSyncMethod: "IGNORE_NEW_USERS",
        }, (value) => check(value, revised));
        const current = edited.ok ? revised : name;
        const archive = { ...ref, status: "ARCHIVED" };
        const closed = await probe("timeOffPolicies.updateStatus", scope, archive, (value) => check(value, current, true));
        if (!closed.ok) {
            mark("setup-archived-policy");
            check(await owner.timeOffPolicies.updateStatus(archive), current, true);
        }
        archived = true;
        deleted = (await probe("timeOffPolicies.delete", { ...scope, archived }, ref)).ok;
        return true;
    } finally {
        if (!deleted) {
            mark("cleanup-policy");
            if (!archived) await owner.timeOffPolicies.updateStatus({ ...ref, status: "ARCHIVED" });
            await owner.timeOffPolicies.delete(ref);
        }
    }
}

export async function probePolicy(ctx, mode, verify = false) {
    if (!modes.includes(mode)) throw new Error("choose_reads_or_policies");
    const owner = ctx.clients.owner.workspace(ctx.workspaceId);
    const userId = mode === "--counterparts" ? undefined : await ownerId(ctx, owner);
    const counts = { supported: 0, restricted: 0, unknown: 0, confirmed: 0, mismatches: 0 };
    const probes = new Map(roleNames.map((role) => [role, measure(ctx, role, counts, verify)]));
    async function policies(group) {
        let canSetUp = false;
        for (const [role, probe] of probes) {
            const success = await fixture(ctx, owner, userId, role, probe, canSetUp, group);
            if (role === "owner") canSetUp = success;
        }
    }
    if (mode === "--counterparts") await counterparts(ctx, owner, probes);
    else if (mode === "--reads") await reads(ctx, owner, userId, probes, counts);
    else if (mode === "--group-policy") await withEmptyGroup(ctx, policies);
    else await policies();
    console.info("Policy and approval observations", counts);
    if (counts.mismatches) throw new Error("policy_predictions_changed");
    return counts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const mode = process.argv[2];
    const verify = process.argv.includes("--verify");
    if (!modes.includes(mode)) throw new Error("choose_reads_or_policies");
    const label = mode === "--reads" ? "approved" : mode === "--policies" ? "policy" : mode.slice(2);
    await runElevation(verify ? "capabilities-validation" : "capabilities", label,
        (ctx) => probePolicy(ctx, mode, verify)).catch(failRun);
}
