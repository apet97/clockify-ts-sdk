import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import {
    checkLeftovers, checkListeners, closeSettings, createAttempts, createClaims, eventually, fixtureEvents, identifyRoles,
    isId, parseFlags, parseRoles, runProbe,
} from "./capability-probe.mjs";
import { withEmptyGroup } from "./elevation-empty-group.mjs";
import { failRun } from "./elevation.mjs";

const MAX_PERIOD_TRIES = 12;

const day = 86_400_000;
const approvalStates = ["PENDING", "APPROVED", "WITHDRAWN_APPROVAL"];
const approvalHistoryReason = "Clockify has no route that deletes an approval request. A withdrawn request stays in the " +
    "workspace history, so a submission cannot be fully restored. Pass --allow-withdrawn-history to accept that.";

export function approvalsTimeOffArguments(args) {
    const flags = parseFlags(args, { values: ["roles", "decision"],
        flags: ["time-off", "approvals", "probe-restorability", "allow-withdrawn-history", "allow-approval-webhook"] });
    const section = flags["time-off"] ? "time-off" : "approvals";
    const decision = flags.decision ?? "approved";
    if (Boolean(flags["time-off"]) === Boolean(flags.approvals) || !["approved", "rejected", "both"].includes(decision) ||
        (section === "time-off" ? flags["allow-withdrawn-history"] || flags["allow-approval-webhook"]
            : flags["probe-restorability"] || flags.decision)) throw new Error("invalid_probe_arguments");
    return {
        section, roles: parseRoles(flags.roles), restorabilityOnly: flags["probe-restorability"] === true,
        decisions: decision === "both" ? ["APPROVED", "REJECTED"] : [decision.toUpperCase()],
        withdrawnHistory: flags["allow-withdrawn-history"] === true, approvalWebhook: flags["allow-approval-webhook"] === true,
    };
}

/** A test user other than the caller. The owner only when there is nobody else. */
export function counterpart(roles, role, allowOwner = true) {
    return roles.find((name) => name !== role && name !== "owner") ?? (allowOwner && role !== "owner" ? "owner" : undefined);
}

async function pages(ctx, read) {
    const items = [];
    for (let page = 1; page <= 50; page++) {
        const next = await read(page);
        ctx.last().response = null;
        items.push(...next);
        if (next.length < 200) {
            if (new Set(items.map((item) => item.id)).size !== items.length || !items.every((item) => isId(item.id))) break;
            return new Map(items.map((item) => [item.id, item]));
        }
    }
    throw new Error("incomplete_inventory");
}

/** The state of every request and policy. Compare the facts, never the order. */
export async function takeInventory(ctx) {
    const owner = ctx.clients.owner.workspace(ctx.workspaceId);
    ctx.mark("existing-records");
    const approvals = new Map();
    for (const status of approvalStates) {
        const found = await pages(ctx, async (page) => (await owner.approvals.list({ status, page, "page-size": 200 }))
            .map((item) => item.approvalRequest ?? item));
        for (const [id, item] of found) approvals.set(id, { state: item.status?.state, updatedAt: item.status?.updatedAt });
    }
    const timeOff = ctx.workspace.workspaceSettings.timeOff?.active !== false;
    const requests = timeOff ? await pages(ctx, async (page) =>
        (await owner.timeOff.list({ page, pageSize: 200, statuses: ["ALL"] })).requests) : new Map();
    const policies = timeOff ? await pages(ctx, (page) => owner.timeOffPolicies.list({ page, "page-size": 200, status: "ALL" })) : new Map();
    return {
        approvals,
        requests: new Map([...requests].map(([id, item]) => [id, { status: item.status?.statusType ?? item.status, policyId: item.policyId }])),
        policies: new Map([...policies].map(([id, item]) => [id, { archived: item.archived }])),
    };
}

/** IDs that appeared or changed. An existing record must never do either. */
export function inventoryChanges(before, after) {
    const ids = new Set([...before.keys(), ...after.keys()]);
    return [...ids].filter((id) => !isDeepStrictEqual(before.get(id), after.get(id)));
}

export async function probeTimeOff(ctx, writer, { roles, decisions, restorabilityOnly }) {
    const { clients, workspaceId, workspace, prefix, mark, last } = ctx;
    if (workspace.workspaceSettings.timeOff?.active === false) throw new Error("time_off_not_active");
    const owner = clients.owner.workspace(workspaceId);
    await checkListeners(ctx);
    const existing = await takeInventory(ctx);
    console.info("Existing records left alone", { requests: existing.requests.size, policies: existing.policies.size });
    const { ids, users } = await identifyRoles(ctx, writer, roles);
    const claim = createClaims(ctx, [...users, ...[...existing.requests.keys(), ...existing.policies.keys()].map((id) => ({ id }))]);
    const { attempt, promote } = createAttempts(ctx, writer);
    const name = prefix + "time-off";
    let policyId, offset = 180;

    function period() {
        let date;
        do date = new Date(Date.now() + ++offset * day); while ([0, 6].includes(date.getUTCDay()));
        return { note: name, timeOffPeriod: { period: { start: date.toISOString().slice(0, 10), days: 1 } } };
    }
    async function listed() {
        mark("time-off-read");
        const current = await owner.timeOff.list({ page: 1, pageSize: 200, statuses: ["ALL"], users: Object.values(ids) });
        last().response = null;
        if (!Array.isArray(current?.requests) || current.requests.length >= 200) throw new Error("incomplete_inventory");
        return new Map(current.requests.filter((item) => item.policyId === policyId)
            .map((item) => [item.id, item.status?.statusType ?? item.status]));
    }
    async function track(request, userId) {
        const requestId = claim(request, { workspaceId: request?.workspaceId ?? workspaceId, policyId, userId: request?.userId && userId });
        await eventually(listed, (found) => found.has(requestId), "time_off_request_not_visible");
        return requestId;
    }
    async function submitted(role) {
        const userId = ids[role];
        mark("time-off-setup");
        const request = role === "owner" ? await writer.send(ctx, "owner", "timeOff.submit", { policyId, ...period() }) :
            await writer.send(ctx, "owner", "timeOff.submitForUser", { policyId, userId, ...period() });
        return track(request, userId);
    }
    async function gone(requestId) {
        await eventually(listed, (found) => !found.has(requestId), "time_off_request_not_removed");
    }
    async function withdraw(requestId) {
        mark("time-off-cleanup");
        await writer.send(ctx, "owner", "timeOff.withdraw", { policyId, requestId });
        await gone(requestId);
    }
    async function decided(requestId, status) {
        await eventually(listed, (found) => found.get(requestId) === status, "time_off_decision_unconfirmed");
    }
    async function lifecycle(decision) {
        const requestId = await submitted(counterpart(roles, "owner"));
        if (decision) {
            mark("time-off-setup");
            await writer.send(ctx, "owner", "timeOff.changeTimeOffRequestStatus", { policyId, requestId, status: decision });
            return decided(requestId, decision);
        }
        try {
            await withdraw(requestId);
        } catch (error) {
            console.info("Stopped: a synthetic PENDING request could not be removed from the list again", error?.statusCode ?? error?.message);
            throw new Error("time_off_not_restorable");
        }
    }
    async function removePolicy() {
        for (const [requestId, status] of await listed()) {
            if (status !== "PENDING") continue;
            try {
                await withdraw(requestId);
            } catch (error) {
                console.info("A synthetic request is left to the policy deletion", error?.statusCode ?? error?.message);
            }
        }
        mark("time-off-policy-cleanup");
        const closed = await writer.send(ctx, "owner", "timeOffPolicies.updateStatus", { policyId, status: "ARCHIVED" });
        if (closed?.id !== policyId || closed.archived !== true) throw new Error("policy_not_archived");
        await writer.send(ctx, "owner", "timeOffPolicies.delete", { policyId });
        await eventually(listed, (found) => !found.size, "time_off_request_not_removed");
    }

    await listed();
    await writer.during(["userGroups.create", "userGroups.delete"], () => withEmptyGroup(ctx, async (group) => {
        mark("time-off-policy");
        const policy = await writer.send(ctx, "owner", "timeOffPolicies.create", {
            name, color: "#8BC34A", timeUnit: "DAYS", allowHalfDay: false, hasExpiration: false, allowNegativeBalance: true,
            archived: false, everyoneIncludingNew: false,
            approve: { requiresApproval: true, specificMembers: false, teamManagers: true, userIds: [] },
            users: { contains: "CONTAINS", ids: Object.values(ids), status: "ACTIVE" },
            userGroups: { contains: "CONTAINS", ids: [group.groupId], status: "ACTIVE" },
        });
        policyId = claim(policy, { name, archived: false });
        try {
            const assigned = new Set(policy.userIds);
            if (policy.everyoneIncludingNew !== false || policy.automaticAccrual != null ||
                policy.automaticTimeEntryCreation?.enabled === true || assigned.size !== roles.length ||
                !Object.values(ids).every((id) => assigned.has(id))) throw new Error("unexpected_time_off_policy");
            await lifecycle();
            for (const decision of decisions) await lifecycle(decision);
            if (!restorabilityOnly) for (const role of roles) await measure(role);
        } finally {
            await removePolicy();
        }
    }));

    async function measure(role) {
        const other = counterpart(roles, role);
        const own = await attempt(role, "timeOff.submit", { subject: "self" }, { policyId, ...period() });
        const mine = own.ok ? await track(own.data, ids[role]) : await submitted(role);
        const left = await attempt(role, "timeOff.withdraw", { subject: "self", approvalState: "PENDING" }, { policyId, requestId: mine });
        if (left.ok) await gone(mine);
        else await withdraw(mine);

        const entity = { subject: "other" };
        const made = await attempt(role, "timeOff.submitForUser", entity, { policyId, userId: ids[other], ...period() });
        if (made.ok) await withdraw(await track(made.data, ids[other]));
        for (const status of decisions) {
            const requestId = await submitted(other);
            const tried = await attempt(role, "timeOff.changeTimeOffRequestStatus", { ...entity, approvalState: "PENDING" },
                { policyId, requestId, status });
            if (tried.ok) await decided(requestId, status);
            else await withdraw(requestId);
        }
        const theirs = await submitted(other);
        const removed = await attempt(role, "timeOff.withdraw", { ...entity, approvalState: "PENDING" }, { policyId, requestId: theirs });
        if (removed.ok) await gone(theirs);
        else await withdraw(theirs);
    }

    const after = await takeInventory(ctx);
    for (const kind of ["requests", "policies", "approvals"]) {
        if (inventoryChanges(existing[kind], after[kind]).length) throw new Error("existing_records_changed");
    }
    console.info("Every synthetic request is gone again", ["PENDING", ...decisions].join(","));
    await checkLeftovers(ctx, Object.values(ids));
    await closeSettings(ctx);
    return promote();
}

/** Past periods, newest first, in the workspace's own approval period. */
export function* approvalPeriods({ approvalSettings, weekStart }, from = Date.parse("2019-12-02T00:00:00Z")) {
    const period = approvalSettings?.approvalPeriod;
    const names = ["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"];
    const iso = (instant) => new Date(instant).toISOString().replace(".000Z", "Z");
    if (period === "WEEKLY") {
        if (!names.includes(weekStart)) throw new Error("unknown_week_start");
        let start = from - ((new Date(from).getUTCDay() - names.indexOf(weekStart) + 7) % 7) * day;
        for (;; start -= 14 * day) yield { period, start, periodStart: iso(start), middle: start + 3 * day + day / 2, end: start + 7 * day };
    }
    if (period !== "MONTHLY" && period !== "SEMI_MONTHLY") throw new Error("unknown_approval_period");
    const date = new Date(from);
    for (let month = date.getUTCMonth(); ; month -= 2) {
        const start = Date.UTC(date.getUTCFullYear(), month, 1);
        yield { period, start, periodStart: iso(start), middle: start + 7 * day + day / 2, end: Date.UTC(date.getUTCFullYear(), month + 1, 1) };
    }
}

export async function probeApprovals(ctx, writer, { roles, withdrawnHistory, approvalWebhook }) {
    const { clients, workspaceId, workspace, prefix, mark, last } = ctx;
    const settings = workspace.workspaceSettings;
    const owner = clients.owner.workspace(workspaceId);
    await checkListeners(ctx, withdrawnHistory && !approvalWebhook ? /./ : fixtureEvents);
    if (settings.timeApprovalEnabled !== true || settings.approvalSettings?.approvalEnabled !== true ||
        settings.lockTimeEntries || settings.automaticLock) throw new Error("unexpected_approval_profile");
    const existing = await takeInventory(ctx);
    console.info("Existing approval requests left alone", existing.approvals.size);
    const { attempt, promote } = createAttempts(ctx, writer);
    for (const role of roles) {
        for (const status of approvalStates) {
            await attempt(role, "approvals.list", { approvalState: status }, { status, "page-size": 5 });
            last().response = null;
        }
    }
    if (!withdrawnHistory) {
        console.info("Stopped before the first submission.", approvalHistoryReason);
        mark("existing-records");
        await closeSettings(ctx);
        return { ...promote(), stopped: "approval_history_not_restorable" };
    }

    const { ids, users } = await identifyRoles(ctx, writer, roles);
    const claim = createClaims(ctx, [...users, ...[...existing.approvals.keys()].map((id) => ({ id }))]);
    const periods = approvalPeriods(settings);
    const requests = new Map(), entries = new Set(), skipped = [];
    let count = 0;

    async function fixture(role) {
        const userId = ids[role];
        for (let tries = 0; tries < MAX_PERIOD_TRIES; tries++) {
            const period = periods.next().value;
            mark("approval-period-read");
            const found = await owner.timeEntries.listForUser({ userId, "page-size": 5,
                start: new Date(period.start - 2 * day).toISOString(), end: new Date(period.end + 2 * day).toISOString() });
            last().response = null;
            if (!Array.isArray(found)) throw new Error("incomplete_inventory");
            if (found.length) continue;
            const target = { userId, role, period, body: { period: period.period, periodStart: period.periodStart } };
            await log(target);
            return target;
        }
        throw new Error("no_empty_approval_period");
    }
    async function log({ userId, period }) {
        mark("approval-entry");
        const start = period.middle + count * 60_000;
        const entry = await writer.send(ctx, "owner", "timeEntries.createForUser", { userId, billable: false,
            description: prefix + "approval-" + ++count, start: new Date(start).toISOString(), end: new Date(start + 60_000).toISOString() });
        entries.add(claim(entry, { userId }));
    }
    function track(request, { userId, role }) {
        const id = claim(request, { workspaceId: request?.workspaceId ?? workspaceId });
        if (request.owner?.userId !== userId || request.status?.state !== "PENDING") {
            requests.set(id, { state: request.status?.state, role });
            throw new Error("unconfirmed_approval_request");
        }
        requests.set(id, { state: "PENDING", role });
        return id;
    }
    async function submitted(target) {
        mark("approval-setup");
        return track(await writer.send(ctx, "owner", "approvals.submitForUser", { userId: target.userId, ...target.body }), target);
    }
    async function decide(id, state, role = "owner") {
        if (!requests.has(id)) throw new Error("unplanned_approval_target");
        mark("approval-setup");
        await writer.send(ctx, role, "approvals.updateStatus", { approvalRequestId: id, state });
        requests.get(id).state = state;
    }
    async function clear() {
        for (const [id, { state, role }] of requests) {
            if (state === "PENDING") {
                try {
                    await decide(id, "WITHDRAWN_SUBMISSION", role);
                } catch (error) {
                    if (![400, 403, 404].includes(error?.statusCode)) throw error;
                    await decide(id, "APPROVED");
                    await decide(id, "WITHDRAWN_APPROVAL");
                }
            } else if (state === "APPROVED") await decide(id, "WITHDRAWN_APPROVAL");
            requests.delete(id);
            withdrawn.add(id);
        }
        for (const timeEntryId of entries) {
            mark("approval-entry-cleanup");
            await writer.send(ctx, "owner", "timeEntries.delete", { timeEntryId });
            entries.delete(timeEntryId);
        }
    }
    async function recover() {
        mark("approval-recovery");
        const found = await pages(ctx, async (page) => (await owner.approvals.list({ status: "PENDING", page, "page-size": 200 }))
            .map((item) => item.approvalRequest ?? item));
        for (const [id, item] of found) {
            const role = roles.find((name) => name !== "owner" && ids[name] === item.owner?.userId);
            const started = Date.parse(item.dateRange?.start);
            if (role && started < Date.parse("2020-01-01T00:00:00Z") && !existing.approvals.has(id) && !requests.has(id)) {
                requests.set(id, { state: "PENDING", role });
            }
        }
    }
    const withdrawn = new Set();
    async function measured(execute) {
        try {
            await execute();
        } catch (error) {
            await recover();
            throw error;
        } finally {
            await clear();
        }
    }
    const settle = async (tried, id, state) => { if (tried.ok) requests.get(id).state = state; };

    for (const role of roles) {
        if (role !== "owner") {
            await measured(async () => {
                const target = await fixture(role);
                const made = await attempt(role, "approvals.submit", { subject: "self" }, target.body);
                const id = made.ok ? track(made.data, target) : await submitted(target);
                await settle(await attempt(role, "approvals.updateStatus", { subject: "self", approvalState: "PENDING" },
                    { approvalRequestId: id, state: "WITHDRAWN_SUBMISSION" }), id, "WITHDRAWN_SUBMISSION");
            });
            await measured(async () => {
                const target = await fixture(role);
                await submitted(target);
                await log(target);
                await attempt(role, "approvals.resubmit", { subject: "self", approvalType: "TIMESHEET" }, { ...target.body, type: "TIMESHEET" });
            });
        }
        const other = counterpart(roles, role, false);
        if (!other) {
            skipped.push("approvals for others/" + role);
            console.info("Skipped approvals for others as", role, "because no second test user takes part");
            continue;
        }
        const entity = { subject: "other" };
        await measured(async () => {
            const target = await fixture(other);
            const made = await attempt(role, "approvals.submitForUser", entity, { userId: target.userId, ...target.body });
            const id = made.ok ? track(made.data, target) : await submitted(target);
            const approved = await attempt(role, "approvals.updateStatus", { ...entity, approvalState: "PENDING" },
                { approvalRequestId: id, state: "APPROVED" });
            await settle(approved, id, "APPROVED");
            if (!approved.ok) await decide(id, "APPROVED");
            await settle(await attempt(role, "approvals.updateStatus", { ...entity, approvalState: "APPROVED" },
                { approvalRequestId: id, state: "WITHDRAWN_APPROVAL" }), id, "WITHDRAWN_APPROVAL");
        });
    }

    const after = await takeInventory(ctx);
    for (const id of inventoryChanges(existing.approvals, after.approvals)) {
        if (existing.approvals.has(id) || !withdrawn.has(id) || after.approvals.get(id).state !== "WITHDRAWN_APPROVAL") {
            throw new Error("existing_records_changed");
        }
    }
    await checkLeftovers(ctx, Object.values(ids));
    await closeSettings(ctx);
    return { ...promote(), skipped, withdrawnHistory: withdrawn.size };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const options = approvalsTimeOffArguments(process.argv.slice(2));
        await runProbe(options.section, options.section === "time-off" ? probeTimeOff : probeApprovals, options);
    } catch (error) {
        failRun(error);
    }
}
