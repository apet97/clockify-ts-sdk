import { pathToFileURL } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";

import { invoiceItemToWire } from "@apet97/clockify115-sdk/money";
import { operations } from "@apet97/clockify115-sdk/operations";

import { canonical } from "../lib/capability-settings.mjs";
import { inventoryChanges, takeInventory } from "./capability-approvals-timeoff-probe.mjs";
import {
    checkLeftovers, checkListeners, closeSettings, createAttempts, createClaims, createWriter, eventually, identifyRoles, isId, isPaymentId,
    parseFlags, seconds,
} from "./capability-probe.mjs";
import { confirmedDelta, differences, knownSetting } from "./capability-sweep.mjs";
import { withEmptyGroup } from "./elevation-empty-group.mjs";
import { failRun, runElevation } from "./elevation.mjs";

const day = 86_400_000;
const grant = "PROJECT_MANAGER";
const fixturePrefix = "zz-sdk-test-";
const administrators = ["owner", "admin"];
const statusSpacingMs = 65_000;

export function newActionsArguments(args) {
    const names = Object.keys(sections);
    const flags = parseFlags(args, { values: ["target", "keys"], flags: [...names, "all", "include-admin"] });
    const chosen = names.filter((name) => flags[name]);
    const target = flags.target ?? "TEST DEAC USER";
    const keys = flags.keys?.split(",") ?? [];
    if (Boolean(flags.all) === (chosen.length > 0) || !/^(?:TEST |zz-sdk-test-)/.test(target) ||
        new Set(keys).size !== keys.length || !keys.every(knownSetting)) throw new Error("invalid_probe_arguments");
    return {
        sections: flags.all ? names : chosen, target, keys,
        roles: ["owner", ...(flags["include-admin"] ? ["admin"] : []), "team_manager", "project_manager", "member"],
    };
}

/** Everything that a role, group, rate or status change could leave behind on a user. */
export const userFacts = ({ id, name, status, roles, memberships }) => canonical({ id, name, status, roles, memberships });

/** Read users with their roles and all memberships. Nothing of it is recorded. */
export async function readRoster({ clients, workspaceId, mark, last }, name) {
    mark("roster-read");
    const users = await clients.owner.workspace(workspaceId).users.list({ ...(name && { name }), status: "ALL", memberships: "ALL",
        "include-roles": true, "page-size": 200 });
    last().response = null;
    if (!Array.isArray(users) || users.length >= 200 || last().lastPage === false ||
        users.some((user) => !isId(user.id) || !Array.isArray(user.roles) || !Array.isArray(user.memberships))) throw new Error("incomplete_roster");
    return users;
}

const missing = (error) => [400, 404].includes(error?.statusCode);

/** A new public project of the owner, removed again also after a failure. */
export async function withProject({ ctx, writer, claim }, name, execute) {
    const owner = ctx.clients.owner.workspace(ctx.workspaceId);
    const setup = (action, input) => {
        ctx.mark("project-setup");
        return writer.send(ctx, "owner", action, input);
    };
    const projectId = claim(await setup("projects.create", { name, isPublic: true, billable: false }), { name, archived: false, public: true });
    try {
        await eventually(async () => {
            ctx.mark("project-read");
            return owner.projects.get({ projectId }).catch((error) => {
                if (!missing(error)) throw error;
            });
        }, (current) => current?.id === projectId, "project_not_visible");
        return await execute(projectId);
    } finally {
        const closed = await setup("projects.update", { projectId, name, isPublic: true, archived: true });
        if (closed?.id !== projectId || closed.archived !== true) throw new Error("project_not_archived");
        await setup("projects.delete", { projectId });
    }
}

async function targetUser(ctx, name, ids) {
    const matches = (await readRoster(ctx, name)).filter((user) => user.name === name);
    const [user] = matches;
    const membership = user?.memberships.filter((item) => item.targetId === ctx.workspaceId && item.membershipType === "WORKSPACE");
    if (matches.length !== 1 || user.roles.length || Object.values(ids).includes(user.id) || membership.length !== 1 ||
        membership[0].membershipStatus !== "ACTIVE") throw new Error("unconfirmed_synthetic_target");
    return user;
}

async function groups({ owner, roles, prefix, target, claim, attempt, setup, mark, last }) {
    const name = prefix + "members";
    const groupId = claim(await setup("userGroups.create", { name }), { name });
    const input = { groupId, userId: target.id };
    const members = async () => {
        mark("group-read");
        const found = await owner.userGroups.list({ name, "page-size": 200 });
        last().response = null;
        return found.find((item) => item.id === groupId)?.userIds;
    };
    const only = (ids) => ids?.length === 1 && ids[0] === target.id;
    const empty = (ids) => ids?.length === 0;
    try {
        await eventually(members, empty, "group_not_visible");
        for (const role of roles) {
            const added = await attempt(role, "userGroups.addMembers", {}, input);
            if (!added.ok) await setup("userGroups.addMembers", input);
            await eventually(members, only, "group_member_not_added");
            const removed = await attempt(role, "userGroups.removeMember", {}, input);
            if (!removed.ok) await setup("userGroups.removeMember", input);
            await eventually(members, empty, "group_member_not_removed");
        }
    } finally {
        if ((await members())?.length) await setup("userGroups.removeMember", input);
        await setup("userGroups.delete", { groupId });
    }
}

async function balances({ ctx, writer, owner, roles, prefix, target, claim, attempt, setup, mark, last }) {
    if (ctx.workspace.workspaceSettings.timeOff?.active === false) throw new Error("time_off_not_active");
    const existing = await takeInventory(ctx);
    const name = prefix + "balance";
    await writer.during(["userGroups.create", "userGroups.delete"], () => withEmptyGroup(ctx, async (group) => {
        const policy = await setup("timeOffPolicies.create", {
            name, color: "#8BC34A", timeUnit: "DAYS", allowHalfDay: false, hasExpiration: false, allowNegativeBalance: true,
            archived: false, everyoneIncludingNew: false,
            approve: { requiresApproval: true, specificMembers: false, teamManagers: true, userIds: [] },
            users: { contains: "CONTAINS", ids: [target.id], status: "ACTIVE" },
            userGroups: { contains: "CONTAINS", ids: [group.groupId], status: "ACTIVE" },
        });
        const policyId = claim(policy, { name, archived: false });
        const person = { userId: target.id, policyId };
        const grants = async () => {
            mark("balance-read");
            const found = await owner.balanceAssignment.getBalanceAssignmentsForUserAndPolicy(person);
            last().response = null;
            if (!Array.isArray(found) || found.some((item) => !isId(item.id) ||
                (item.userId ?? target.id) !== target.id || (item.policyId ?? policyId) !== policyId)) throw new Error("unconfirmed_balance_grants");
            return found;
        };
        const balance = async () => {
            mark("balance-read");
            const { balances: found } = await owner.balances.listForPolicy({ policyId, "page-size": 200 });
            last().response = null;
            return found.find((item) => item.userId === target.id)?.balance ?? 0;
        };
        try {
            if (policy.everyoneIncludingNew !== false || policy.automaticAccrual != null || !isDeepStrictEqual(policy.userIds, [target.id])) {
                throw new Error("unexpected_time_off_policy");
            }
            for (const role of roles) {
                const note = name + "-" + role.replaceAll("_", "-");
                const before = new Set((await grants()).map((item) => item.id));
                const fresh = async () => (await grants()).filter((item) => !before.has(item.id));
                const grantBody = { policyId, userIds: [target.id], balance: 1, note };
                const made = await attempt(role, "balanceAssignment.createBalanceAssignment", {}, grantBody);
                if (!made.ok) await setup("balanceAssignment.createBalanceAssignment", grantBody);
                const [item] = await eventually(fresh, (found) => found.length === 1 && found[0].balance === 1, "balance_grant_not_visible");
                const ref = { ...person, balanceAssignmentId: item.id };
                const edited = await attempt(role, "balanceAssignment.updateBalanceAssignment", {}, { ...ref, balanceChange: 2, note });
                await eventually(fresh, (found) => found.length === 1 && found[0].id === item.id && found[0].balance === (edited.ok ? 3 : 1),
                    "balance_change_unconfirmed");
                const removed = await attempt(role, "balanceAssignment.deleteBalanceAssignment", {}, { ...ref, note });
                if (!removed.ok) await setup("balanceAssignment.deleteBalanceAssignment", { ...ref, note });
                await eventually(fresh, (found) => !found.length, "balance_grant_not_removed");

                const original = await balance();
                const change = { policyId, userIds: [target.id], value: 5, note };
                const changed = await attempt(role, "balances.update", {}, change);
                if (changed.ok) {
                    await eventually(balance, (value) => value === original + 5, "balance_change_unconfirmed");
                    await setup("balances.update", { ...change, value: -5 });
                }
                await eventually(balance, (value) => value === original, "balance_not_restored");
            }
        } finally {
            const closed = await setup("timeOffPolicies.updateStatus", { policyId, status: "ARCHIVED" });
            if (closed?.id !== policyId || closed.archived !== true) throw new Error("policy_not_archived");
            await setup("timeOffPolicies.delete", { policyId });
        }
    }));
    const kinds = ["policies", "requests", "approvals"];
    await eventually(() => takeInventory(ctx), (now) => kinds.every((kind) => !inventoryChanges(existing[kind], now[kind]).length),
        "existing_records_changed");
}

async function roleGrants({ ctx, writer, roles, prefix, target, claim, attempt, setup, entityOf }) {
    const current = async () => (await readRoster(ctx, target.name)).find((user) => user.id === target.id)?.roles;
    const holds = (held) => held?.length === 1 && held[0].role === grant;
    const none = (held) => held?.length === 0;
    await withProject({ ctx, writer, claim }, prefix + "managed", async (projectId) => {
        const input = { userId: target.id, role: grant, entityId: projectId };
        try {
            for (const role of roles) {
                const given = await attempt(role, "users.giveRole", { assignedRole: grant }, input);
                if (!given.ok) await setup("users.giveRole", input);
                await eventually(current, holds, "role_grant_unconfirmed");
                const removed = await attempt(role, "users.removeRole", { assignedRole: grant, ...entityOf(role) }, input);
                if (!removed.ok) await setup("users.removeRole", input);
                await eventually(current, none, "role_not_removed");
            }
        } finally {
            if (!none(await current())) await setup("users.removeRole", input);
        }
    });
}

async function payments({ ctx, owner, roles, prefix, claim, attempt, setup, mark, last }) {
    const currency = ctx.workspace.hourlyRate?.currency;
    if (ctx.workspace.workspaceSettings.invoicingEnabled !== true || !/^[A-Z]{3}$/.test(currency ?? "")) throw new Error("invoicing_not_active");
    async function invoices() {
        const found = new Map();
        for (let page = 1; page <= 50; page++) {
            mark("invoice-inventory");
            const data = await owner.invoices.list({ page, "page-size": 200 });
            last().response = null;
            if (!Array.isArray(data?.invoices) || !data.invoices.every((item) => isId(item.id))) break;
            for (const { id, number, status, amount, balance, paid } of data.invoices) found.set(id, { number, status, amount, balance, paid });
            if (data.invoices.length < 200) {
                if (data.total !== found.size) break;
                return found;
            }
        }
        throw new Error("incomplete_inventory");
    }
    const existing = await invoices();
    const name = prefix + "payments";
    const clientId = claim(await setup("clients.create", { name }), { name, archived: false });
    let invoiceId, total;
    const listed = async () => {
        mark("payment-read");
        const found = await owner.invoicePayments.list({ invoiceId, "page-size": 50 });
        last().response = null;
        if (!Array.isArray(found) || !found.every((item) => isPaymentId(item.id))) throw new Error("unconfirmed_payment");
        return found;
    };
    const unpaid = async () => {
        mark("invoice-read");
        const current = await owner.invoices.get({ invoiceId }).catch((error) => {
            if (!missing(error)) throw error;
        });
        last().response = null;
        return current?.id === invoiceId && current.status === "UNSENT" && (current.paid ?? 0) === 0 && current.amount === total;
    };
    try {
        const created = await setup("invoices.create", { clientId, currency, number: name, issuedDate: seconds(Date.now()),
            dueDate: seconds(Date.now() + 7 * day) });
        if (!isId(created?.id) || existing.has(created.id) || created.id === clientId) throw new Error("unconfirmed_fixture");
        invoiceId = created.id;
        await eventually(async () => {
            mark("invoice-read");
            return owner.invoices.get({ invoiceId }).catch((error) => {
                if (!missing(error)) throw error;
            });
        }, (current) => current?.id === invoiceId && current.number === name, "invoice_not_visible");
        await setup("invoiceItems.create", { invoiceId,
            ...invoiceItemToWire({ description: name + "-item", applyTaxes: "NONE", itemType: "Service", quantity: 1, unitPrice: 1000 }) });
        const current = await eventually(async () => {
            mark("invoice-read");
            return owner.invoices.get({ invoiceId });
        }, (invoice) => invoice.items?.length === 1 && invoice.amount > 100, "invoice_item_not_visible");
        last().response = null;
        total = current.amount;
        if (!await unpaid()) throw new Error("unexpected_invoice_state");
        for (const role of roles) {
            const body = { invoiceId, amount: 100, paymentDate: seconds(Date.now()), note: name };
            const paid = await attempt(role, "invoicePayments.create", { invoiceStatus: "UNSENT" }, body);
            if (!paid.ok) await setup("invoicePayments.create", body);
            const [payment] = await eventually(listed, (found) => found.length === 1 && found[0].amount === 100, "payment_not_visible");
            const ref = { invoiceId, paymentId: payment.id };
            const removed = await attempt(role, "invoicePayments.delete", {}, ref);
            if (!removed.ok) await setup("invoicePayments.delete", ref);
            await eventually(listed, (found) => !found.length, "payment_not_removed");
            await eventually(unpaid, Boolean, "invoice_not_unsent");
        }
    } finally {
        if (invoiceId) {
            for (const payment of await listed()) await setup("invoicePayments.delete", { invoiceId, paymentId: payment.id });
            await setup("invoices.delete", { invoiceId });
        }
        const closed = await setup("clients.update", { clientId, name, archived: true });
        if (closed?.id !== clientId || closed.archived !== true) throw new Error("client_not_archived");
        await setup("clients.delete", { clientId });
    }
    await eventually(invoices, (now) => !inventoryChanges(existing, now).length, "existing_records_changed");
}

async function userStatus({ ctx, owner, roles, target, attempt, setup, mark, last, entityOf, pause }) {
    const statusOf = async () => (await readRoster(ctx, target.name)).find((user) => user.id === target.id)?.memberships
        .find((item) => item.targetId === ctx.workspaceId && item.membershipType === "WORKSPACE")?.membershipStatus;
    const is = (expected) => (status) => status === expected;
    const policies = async () => {
        if (ctx.workspace.workspaceSettings.timeOff?.active === false) return [];
        mark("policy-read");
        const found = await owner.timeOffPolicies.list({ "page-size": 200, status: "ALL" });
        last().response = null;
        if (!Array.isArray(found) || found.length >= 200) throw new Error("incomplete_inventory");
        return canonical(found.map(({ id, archived, userIds, userGroupIds, everyoneIncludingNew }) => ({ id, archived, userIds, userGroupIds, everyoneIncludingNew })));
    };
    const memberOf = await policies();
    const original = userFacts(target);
    for (const role of roles) {
        const input = (status) => ({ userId: target.id, status });
        try {
            await pause(statusSpacingMs);
            const off = await attempt(role, "workspaces.updateUserStatus", entityOf(role), input("INACTIVE"));
            if (off.ok) {
                await eventually(statusOf, is("INACTIVE"), "status_change_unconfirmed");
                await pause(statusSpacingMs);
                await attempt(role, "workspaces.updateUserStatus", entityOf(role), input("ACTIVE"));
            }
        } finally {
            if (!is("ACTIVE")(await statusOf())) {
                await pause(statusSpacingMs);
                await setup("workspaces.updateUserStatus", input("ACTIVE"));
            }
            await eventually(statusOf, is("ACTIVE"), "target_user_not_restored");
        }
        await eventually(async () => userFacts(await targetUser(ctx, target.name, {})), (now) => isDeepStrictEqual(now, original), "target_user_changed");
        await eventually(policies, (now) => isDeepStrictEqual(now, memberOf), "policy_membership_changed");
    }
}

/** The current values, with only the fields that the update accepts. The live
 * API also requires the `totalAmount` label, which the spec calls
 * `totalAmountDue`, and refuses the body before it checks the caller. */
export function settingsBody(current) {
    const { properties } = operations().get("invoiceSettings.update").input.properties.body;
    const body = {};
    for (const [group, schema] of Object.entries(properties)) {
        const entries = Object.entries(current?.[group] ?? {}).filter(([key, value]) => Object.hasOwn(schema.properties, key) && value != null);
        const fields = Object.fromEntries(entries);
        if (entries.length && (schema.required ?? []).every((key) => Object.hasOwn(fields, key))) body[group] = fields;
    }
    if (!body.labels) throw new Error("incomplete_invoice_settings");
    const { totalAmount } = current.labels;
    if (totalAmount) body.labels.totalAmount = totalAmount;
    return body;
}

async function settingsRefusals({ ctx, owner, roles, attempt, mark, last }) {
    if (ctx.workspace.workspaceSettings.invoicingEnabled !== true) throw new Error("invoicing_not_active");
    const read = async () => {
        mark("invoice-settings-read");
        const current = await owner.invoiceSettings.get();
        last().response = null;
        return current;
    };
    const original = await read();
    const body = settingsBody(original);
    try {
        for (const role of roles.filter((name) => !administrators.includes(name))) {
            const tried = await attempt(role, "invoiceSettings.update", {}, body);
            if (tried.ok) throw new Error("unexpected_invoice_settings_write");
        }
    } finally {
        if (!isDeepStrictEqual(canonical(await read()), canonical(original))) {
            console.info("The invoice settings differ from the values before this run. Review them in the UI.");
            throw new Error("invoice_settings_changed");
        }
    }
}

const sections = {
    groups, balances, roles: roleGrants, payments, "user-status": userStatus, "invoice-settings-refusals": settingsRefusals,
};

/** One section with its own fixtures. It only yields evidence once everything is as it was before. */
export async function probeNewActions(ctx, writer, { section, roles, target: name, keys = [], pause = wait }) {
    const { clients, workspaceId, workspace, prefix, mark, last, project } = ctx;
    const owner = clients.owner.workspace(workspaceId);
    const settings = project(workspace.workspaceSettings);
    console.info("Changed settings", differences(settings).join(",") || "none");
    if (!Object.hasOwn(sections, section) || !confirmedDelta(settings, keys)) throw new Error("unconfirmed_settings_delta");
    await checkListeners(ctx);
    async function syntheticGroups() {
        mark("group-read");
        const found = await owner.userGroups.list({ name: fixturePrefix, "page-size": 200 });
        last().response = null;
        if (!Array.isArray(found)) throw new Error("incomplete_inventory");
        return found;
    }
    if ((await syntheticGroups()).length) throw new Error("test_group_left_behind");
    const { ids, users } = await identifyRoles(ctx, writer, roles);
    const target = await targetUser(ctx, name, ids);
    const original = userFacts(target);
    const { attempt: measure, promote } = createAttempts(ctx, writer);
    const surprises = [];
    async function attempt(role, action, entity, input) {
        const tried = await measure(role, action, entity, input);
        tried.row.response = tried.ok ? null : tried.row.response;
        if (administrators.includes(role) ? !tried.ok : tried.status !== 403) surprises.push([action, role, tried.status].join("/"));
        return tried;
    }
    const setup = (action, input) => {
        mark("new-actions-setup");
        return writer.send(ctx, "owner", action, input);
    };
    const entityOf = (role) => role === "admin" ? { targetRole: "other" } : {};
    await sections[section]({ ctx, writer, owner, roles, prefix, target, attempt, setup, mark, last, entityOf, pause, claim: createClaims(ctx, users) });

    await eventually(async () => userFacts(await targetUser(ctx, name, ids)), (now) => isDeepStrictEqual(now, original), "target_user_changed");
    last().observed = "target-user-unchanged";
    await eventually(syntheticGroups, (found) => !found.length, "leftover_test_fixture");
    await checkLeftovers(ctx, Object.values(ids));
    await closeSettings(ctx);
    return { ...promote(), surprises };
}

/** Each section is its own recording, so a failure costs one section. The next one only starts from a restored state. */
export async function runNewActions({ sections: chosen, ...options }, run = runElevation) {
    const results = {};
    for (const section of chosen) {
        const roles = section === "invoice-settings-refusals" ? options.roles.filter((role) => role !== "admin") : options.roles;
        const writer = createWriter();
        await run("capabilities", "sweep-new-actions-" + section, async (ctx) => {
            results[section] = await probeNewActions(ctx, writer, { ...options, section, roles });
            console.info("New action observations", section, results[section]);
        }, { beforeRequest: writer.beforeRequest, roles, allowNonTagWebhooks: true });
    }
    return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const results = await runNewActions(newActionsArguments(process.argv.slice(2)));
        if (Object.values(results).some((result) => result.surprises.length)) process.exitCode = 1;
    } catch (error) {
        failRun(error);
    }
}
