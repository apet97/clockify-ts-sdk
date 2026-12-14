// Seed an active edit target, an active archive target and an archived delete
// target per actor. Even if the owner loses access while Time Off is disabled,
// each probe has an independent, verified target from this same guarded run.
import { isDeepStrictEqual as equal } from "node:util";

import { operations } from "@apet97/clockify115-sdk/operations";

import { verifiedActors } from "./capability-domains.mjs";
import { withEmptyGroup } from "./elevation-empty-group.mjs";
import { checkedHookInventory } from "./elevation-hook-inventory.mjs";
import { checkPolicy, policyBody } from "./elevation-policy.mjs";
import { roleNames } from "./elevation.mjs";

const id = (v) => typeof v === "string" && /^[a-f0-9]{24}$/.test(v);
const ok = (row) => row.status >= 200 && row.status < 300;
const scope = { policyScope: "emptyGroup", archived: false };
const grants = "balanceAssignment.getBalanceAssignmentsForUserAndPolicy";
const operationsAllowed = new Set(["webhooks.list", "userGroups.list", "userGroups.create", "userGroups.delete",
    "timeOffPolicies.list", "timeOffPolicies.create", "timeOffPolicies.get", "timeOffPolicies.update",
    "timeOffPolicies.updateStatus", "timeOffPolicies.delete", "balances.listForPolicy", grants]);

// Match exactly one serialized request. The only URLs addressing a user are
// GETs of an empty policy's grants. No leave, approval or balance mutations.
async function dispatch(ctx, role, action, args, marker) {
    if (!roleNames.includes(role) || !operationsAllowed.has(action)) throw new Error("invalid_policy_action");
    const op = operations().get(action);
    const fields = structuredClone(args);
    const path = op.path.replace(/\{(\w+)\}/g, (_, key) => {
        const value = key === "workspaceId" ? ctx.workspaceId : fields[key];
        if (!id(value)) throw new Error("invalid_policy_target");
        delete fields[key];
        return value;
    });
    const expected = new URL(op.server + path);
    if (op.method === "GET") {
        for (const [key, value] of Object.entries(fields)) expected.searchParams.set(key, String(value));
        expected.searchParams.sort();
    }
    const payload = op.input.properties.body ? fields : undefined;
    const [resource, method] = action.split(".");
    const send = () => ctx.clients[role].workspace(ctx.workspaceId)[resource][method](args);
    let pending = true;
    const before = ctx.calls();
    ctx.setGuard(({ role: actor, op: actual, url, dataSent }) => {
        url.searchParams.sort();
        if (!pending || actor !== role || actual.name !== action || actual.method !== op.method ||
            url.href !== expected.href || !equal(dataSent, payload)) throw new Error("unverified_policy_request");
        pending = false;
    });
    try {
        let data;
        if (typeof marker === "string") {
            ctx.mark(marker);
            data = await send();
        } else {
            try {
                data = await ctx.probe(role, action, marker, send);
            } finally {
                if (ctx.calls() > before) ctx.last().case = "disabled-policy-attempt";
            }
        }
        const row = ctx.last();
        if (pending || ctx.calls() !== before + 1 || row.operationId !== op.operationId ||
            row.role !== role || row.plan !== "TRIAL") throw new Error("unconfirmed_policy_dispatch");
        return data;
    } finally {
        ctx.setGuard(undefined);
    }
}

export async function probeDisabledTimeOff(ctx, change) {
    const { workspaceId, workspace, prefix, last } = ctx;
    const actors = verifiedActors(ctx);
    const settings = ctx.observations().settings[last().settings];
    if (typeof change !== "function" || workspace.featureSubscriptionType !== "TRIAL" ||
        workspace.workspaceSettings?.timeOff?.active !== true || settings?.timeOff?.active !== true) {
        throw new Error("expected_enabled_time_off");
    }
    const owner = (name, args, marker) => dispatch(ctx, "owner", name, args, marker);
    const issued = new Set([workspaceId, ...ctx.users.map((user) => user.id)]);
    const policies = new Map(), original = new Map(), probes = [];
    const nameFor = (role) => prefix + role.replace("_", "-");
    let group, enabled = true, disabledProfile, cleared = false, failure;

    async function transition(active) {
        const before = ctx.calls();
        await change("timeOff.active", active);
        const row = last();
        const target = { ...settings, timeOff: { ...settings.timeOff, active } };
        if (ctx.calls() <= before || row.role !== "owner" || row.operationId !== operations().get("workspaces.get").operationId ||
            row.status !== 200 || row.plan !== "TRIAL" || !equal(ctx.observations().settings[row.settings], target)) {
            throw new Error("unconfirmed_time_off_settings");
        }
        enabled = active;
        if (!active) disabledProfile = row.settings;
    }

    async function noHooks() {
        const data = await owner("webhooks.list", {}, "policy-hook-inventory");
        last().response = null;
        if (checkedHookInventory(data, workspaceId).length) throw new Error("nonempty_hook_inventory");
    }

    // Compare an unfiltered ALL page with both the initial inventory and the
    // outstanding creation receipts. Never adopt any listed ID for cleanup.
    async function inventory(initial = false) {
        const rows = await owner("timeOffPolicies.list", { status: "ALL", page: 1, "page-size": 200 }, "policy-inventory");
        last().response = null;
        if (!Array.isArray(rows) || rows.length >= 200 || last().lastPage !== true || last().status !== 200 ||
            new Set(rows.map((p) => p?.id)).size !== rows.length) throw new Error("incomplete_policy_inventory");
        for (const p of rows) {
            if (!id(p?.id) || p.workspaceId !== workspaceId || typeof p.name !== "string" ||
                typeof p.archived !== "boolean") throw new Error("invalid_policy_inventory");
            if (initial) {
                if (issued.has(p.id) || p.name.startsWith(prefix)) throw new Error("occupied_policy_inventory");
                original.set(p.id, { name: p.name, archived: p.archived });
                issued.add(p.id);
            }
            const target = original.get(p.id) ?? policies.get(p.id);
            if (!target || p.name !== target.name || p.archived !== target.archived ||
                (policies.has(p.id) && (p.userIds?.length || p.projectId))) throw new Error("unexpected_policy_inventory");
        }
        if (rows.length !== original.size + policies.size) throw new Error("missing_policy_inventory");
        last().response = ctx.project(rows.filter((p) => policies.has(p.id)).map(({ id, name, archived }) =>
            ({ id, name, archived })));
    }

    // Use the existing group receipt and independent empty membership checks.
    // A distinct name leaves the normal sweep free to use its own empty group.
    // Never tear down the group while a policy might still be attached.
    const groupClient = {
        async list(args) {
            const rows = await owner("userGroups.list", args, "group-inventory");
            if (last().status !== 200 || last().lastPage !== true) throw new Error("incomplete_policy_group");
            return rows;
        },
        async create(args) {
            const value = await owner("userGroups.create", args, "group-setup");
            if (last().status !== 201 || !id(value?.id) || issued.has(value.id)) throw new Error("invalid_policy_group");
            issued.add(value.id);
            return value;
        },
        async delete(args) {
            if (!enabled || !cleared || policies.size || args.groupId !== group?.groupId) {
                throw failure ?? new Error("policy_cleanup_pending");
            }
            return owner("userGroups.delete", args, "group-cleanup");
        },
    };
    const groupContext = { ...ctx, prefix: prefix + "time-off-",
        clients: { owner: { workspace: () => ({ userGroups: groupClient }) } } };

    function confirm(value, target) {
        checkPolicy(value, workspaceId, target.policyId, target.name, target.archived, group.groupId);
        if (value.timeUnit !== "DAYS" || value.projectId || value.approve?.requiresApproval !== false ||
            value.approve.teamManagers !== false || value.approve.specificMembers !== false ||
            !Array.isArray(value.approve.userIds)) throw new Error("unexpected_policy_approval");
    }

    function claim(value, name) {
        if (last().status !== 201 || !id(value?.id) || issued.has(value.id)) throw new Error("invalid_policy_receipt");
        const target = { policyId: value.id, name, archived: false };
        confirm(value, target);
        issued.add(value.id);
        policies.set(value.id, target);
        return target;
    }

    async function readback(target) {
        const data = await owner("timeOffPolicies.get", { policyId: target.policyId }, "verify-empty-policy");
        confirm(data, target);
    }

    async function archive(target) {
        const data = await owner("timeOffPolicies.updateStatus",
            { policyId: target.policyId, status: "ARCHIVED" }, "policy-archive");
        confirm(data, { ...target, archived: true });
        target.archived = true;
    }

    async function seed(role, kind) {
        await group.verify();
        const name = nameFor(role) + "-" + kind;
        const data = await owner("timeOffPolicies.create", policyBody(name, group.groupId), "setup-empty-policy");
        const target = claim(data, name);
        await readback(target);
        if (kind === "delete") await archive(target);
        return target;
    }

    async function measure(role, { edit, close, remove }) {
        // A disabled service might conceal an existing policy behind an
        // empty 200. Preserve that observation without treating it as access.
        function hidden() {
            last().case = "core-unconfirmed";
            last().observed = "fixture-not-visible";
            last().response = null;
        }
        async function probe(action, args, entity = scope) {
            if (enabled || !disabledProfile) throw new Error("time_off_not_disabled");
            if (operations().get(action).method !== "GET") await group.verify();
            const data = await dispatch(ctx, role, action, args, entity);
            const row = last();
            if (row.settings !== disabledProfile) throw new Error("unexpected_time_off_profile");
            probes.push(row);
            return data;
        }

        const name = nameFor(role);
        const created = await probe("timeOffPolicies.create", policyBody(name, group.groupId));
        if (ok(last())) claim(created, name);
        const ref = { policyId: edit.policyId };
        const data = await probe("timeOffPolicies.get", ref);
        if (ok(last())) {
            if (data == null || equal(data, {}) || equal(data, [])) hidden();
            else confirm(data, edit);
        }
        const balances = await probe("balances.listForPolicy", { ...ref, "page-size": 5 });
        if (ok(last())) {
            if (balances == null || equal(balances, {})) hidden();
            else if (last().status !== 200 || last().lastPage !== true || balances.count !== 0 ||
                (balances.balances !== undefined && !equal(balances.balances, []))) throw new Error("nonempty_policy_balance");
        }
        for (const userId of [actors.get("owner"), actors.get(role === "owner" ? "member" : role)]) {
            const subject = userId === actors.get(role) ? "self" : "other";
            const values = await probe(grants, { ...ref, userId }, { ...scope, subject });
            if (ok(last()) && values == null) hidden();
            else if (ok(last()) && !equal(values, [])) throw new Error("unexpected_policy_grant");
        }

        const updated = policyBody(name + "-edited", group.groupId);
        delete updated.timeUnit;
        const result = await probe("timeOffPolicies.update", { ...ref, ...updated, toilSyncMethod: "IGNORE_NEW_USERS" });
        if (ok(last())) {
            confirm(result, { ...edit, name: updated.name });
            edit.name = updated.name;
        }
        const closed = await probe("timeOffPolicies.updateStatus", { policyId: close.policyId, status: "ARCHIVED" });
        if (ok(last())) {
            confirm(closed, { ...close, archived: true });
            close.archived = true;
        }
        await probe("timeOffPolicies.delete", { policyId: remove.policyId }, { ...scope, archived: true });
        if (ok(last())) policies.delete(remove.policyId);
    }

    async function cleanup() {
        await noHooks();
        await inventory();
        for (const target of policies.values()) {
            await group.verify();
            await readback(target);
            if (!target.archived) await archive(target);
            await owner("timeOffPolicies.delete", { policyId: target.policyId }, "cleanup-policy");
            if (last().status !== 200) throw new Error("unconfirmed_policy_removal");
            policies.delete(target.policyId);
        }
        await inventory();
        cleared = true;
    }

    await noHooks();
    await inventory(true);
    await withEmptyGroup(groupContext, async (verified) => {
        group = verified;
        const fixtures = new Map();
        try {
            for (const role of roleNames) {
                fixtures.set(role, { edit: await seed(role, "edit"), close: await seed(role, "archive"),
                    remove: await seed(role, "delete") });
            }
            await inventory();
            try {
                enabled = false;
                await transition(false);
                await noHooks();
                await group.verify();
                for (const [role, targets] of fixtures) await measure(role, targets);
            } finally {
                await transition(true);
            }
        } catch (error) {
            failure = error;
            throw error;
        } finally {
            if (enabled) await cleanup().catch((error) => {
                failure = error;
                throw error;
            });
        }
    });
    for (const row of probes) if (row.case === "disabled-policy-attempt") row.case = "probe";
    return { probes: probes.length, supported: probes.filter((row) => row.case === "probe" && ok(row)).length,
        restricted: probes.filter((r) => r.status === 403).length };
}
