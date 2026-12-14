// Exercise the existing manager relationship without assigning a user or
// changing a role. The enclosing sweep already checked all four credentials.
import { setTimeout as wait } from "node:timers/promises";
import { isDeepStrictEqual as equal } from "node:util";

import { operations } from "@apet97/clockify115-sdk/operations";

import { verifiedActors } from "./capability-domains.mjs";
import { checkedHookInventory } from "./elevation-hook-inventory.mjs";
import { roleNames } from "./elevation.mjs";

const id = (s) => typeof s === "string" && /^[0-9a-f]{24}$/.test(s);
const ok = (row) => row.status >= 200 && row.status < 300;
const label = (role) => role.replace("_", "-");
const candidates = ["member", "owner", "project_manager"];
// A target label only. This person can never be selected as an actor.
const unmanagedMember = "unmanaged_member";
const interval = { start: "2026-12-01T10:00:00.000Z", end: "2026-12-01T10:01:00.000Z" };
const plain = { start: "2026-11-17T10:00:00Z", end: "2026-11-17T10:01:00Z" };

// One exact actor, URL and serialized body, including the NOTES-only
// multipart edit already allowed by workspaceOnlyFetch.
function dispatcher(ctx, probes) {
    return async (role, action, args, marker) => {
        const op = operations().get(action);
        const fields = { ...args, workspaceId: ctx.workspaceId };
        const path = op.path.replace(/\{(\w+)\}/g, (_, key) => {
            const value = fields[key];
            if (!id(value)) throw new Error("invalid_managed_target");
            delete fields[key];
            return value;
        });
        const url = new URL(op.server + path);
        if (op.method === "GET") {
            for (const [key, value] of Object.entries(fields)) url.searchParams.set(key, String(value));
            url.searchParams.sort();
        }
        if (action === "expenses.update") fields.changeFields = "NOTES";
        const body = ["GET", "DELETE"].includes(op.method) ? undefined : structuredClone(fields);
        let sent = false;
        ctx.setGuard((wire) => {
            wire.url.searchParams.sort();
            if (sent || wire.role !== role || wire.op.name !== action || wire.op.method !== op.method ||
                wire.url.href !== url.href || !equal(wire.dataSent, body)) throw new Error("unexpected_managed_request");
            sent = true;
        });
        const [resource, method] = action.split(".");
        const request = () => ctx.clients[role].workspace(ctx.workspaceId)[resource][method](args);
        const before = ctx.calls();
        const measured = typeof marker !== "string";
        try {
            if (!measured) ctx.mark(marker);
            const data = measured ? await ctx.probe(role, action, marker, request) : await request();
            const row = ctx.last();
            if (!sent || ctx.calls() !== before + 1 || row.operationId !== op.operationId || row.role !== role) {
                throw new Error("unconfirmed_managed_dispatch");
            }
            if (measured) {
                row.case = "managed-attempt";
                probes.push(row);
            }
            return data;
        } finally {
            ctx.setGuard(undefined);
        }
    };
}

// Only a complete owner read can establish a negative relationship. Retain
// the projected manager IDs for the comparison, never a returned user record.
async function relationships(ctx, select = false) {
    const { owner, last, workspaceId, ids } = ctx;
    const users = await owner("users.list", { "include-roles": true, "page-size": 200 }, select ? "managed-select-roster" : "managed-roster");
    const roster = last();
    roster.response = null;
    if (!Array.isArray(users) || users.length >= 200 || last().lastPage !== true ||
        users.length !== ctx.users.length || new Set(users.map((u) => u.id)).size !== users.length ||
        users.some((u) => !id(u.id) || !ctx.users.some((known) => known.id === u.id))) {
        throw new Error("incomplete_managed_roster");
    }
    const actors = verifiedActors({ ...ctx, users });
    for (const actor of actors.values()) {
        if (users.find((u) => u.id === actor)?.status !== "ACTIVE") throw new Error("inactive_managed_actor");
    }
    async function managers(userId) {
        const list = await owner("users.findUserTeamManagers", {
            userId, page: 1, "page-size": 200,
        }, select ? "managed-select-relationship" : "managed-relationship");
        last().response = null;
        if (!Array.isArray(list) || list.length >= 200 || last().lastPage !== true ||
            new Set(list.map((m) => m.id)).size !== list.length ||
            list.some((m) => !users.some((u) => u.id === m.id) || (m.workspaceId && m.workspaceId !== workspaceId))) {
            throw new Error("incomplete_managed_relationship");
        }
        last().response = ctx.project(list.map(({ id }) => ({ id })));
        last().observed = list.some((m) => m.id === ids.team_manager) ? "managed-by-team-manager" : "not-managed-by-team-manager";
        return list;
    }
    const managedByRole = {};
    for (const role of candidates) {
        const list = await managers(ids[role]);
        managedByRole[role] = list.some((m) => m.id === ids.team_manager);
    }
    if (!ctx.discoverUnmanaged || candidates.some((role) => !managedByRole[role])) return { managedByRole };

    // All three credentialed targets have the same manager. Establish
    // uniqueness across every remaining active regular workspace member,
    // including those reporting to someone other than our test manager.
    const eligible = [];
    for (const user of users) {
        if (typeof user.status !== "string" || !Array.isArray(user.roles) || user.id === workspaceId ||
            (user.workspaceId !== undefined && user.workspaceId !== workspaceId)) throw new Error("incomplete_managed_roster");
        if (user.status !== "ACTIVE" || user.roles.length || [...actors.values()].includes(user.id)) continue;
        const known = ctx.users.find((item) => item.id === user.id);
        if (known?.status !== "ACTIVE" || !Array.isArray(known.roles) || known.roles.length) {
            throw new Error("changed_managed_roster");
        }
        if (!(await managers(user.id)).length) eligible.push(user.id);
    }
    if (ctx.twoUnmanaged) {
        // The predicate is an empty manager list, not the identity of
        // someone from a past run. Pin one of exactly two verified members
        // in memory before setup. List ordering can change across reads.
        if (eligible.length !== 2) throw new Error("expected_two_unmanaged_members");
        eligible.sort();
    } else if (eligible.length !== 1) throw new Error("expected_unique_unmanaged_member");
    roster.response = ctx.project(users.map(({ id, status, roles }) => ({
        id, status, roles: roles.map(({ role }) => ({ role })),
    })));
    return { managedByRole, unmanagedId: eligible[0], ...(ctx.twoUnmanaged && { eligible }) };
}

function facts(ctx, role, target, action) {
    const { settings, managedByRole } = ctx;
    const other = { subject: "other" };
    if (role === "team_manager") other.managedUser = target === unmanagedMember ? false : managedByRole[target];
    if (!role.endsWith("_manager")) return other;
    if (settings.onlyAdminsSeeAllTimeEntries || ctx.explicitManagers) {
        const state = ctx.managerEntryVisibility;
        const visibility = typeof state === "string" ? state : state?.[role];
        if (!["all", "public", "own"].includes(visibility)) throw new Error("missing_managed_visibility");
        other.managerEntryVisibility = visibility;
    }
    if (settings.onlyAdminsCanChangeBillableStatus && action === "timeEntries.update") {
        const state = ctx.managerBillableEdit;
        const enabled = typeof state === "boolean" ? state : state?.[role];
        if (typeof enabled !== "boolean") throw new Error("missing_managed_billability");
        other.managerBillableEdit = enabled;
    }
    return other;
}

// A replica can briefly miss a new record or still list a deleted one.
// Only repeat reads. An unrelated row or a partial page always aborts.
async function inventory(read, expected) {
    for (const delay of [0, 500, 1500, 3000]) {
        if (delay) await wait(delay);
        const item = await read();
        if (!expected && !item) return;
        if (item && (!expected || expected.id !== item.id)) throw new Error("unexpected_managed_record");
        if (item && !expected.deleted) return item;
        if (expected?.deleted && !item) return;
    }
    throw new Error("unconfirmed_managed_inventory");
}

// Creation is independent of edit permission. Each edit targets a separate
// entry logged by its subject or a separate expense seeded by the owner.
async function exercise(ctx, role, target, spec) {
    const { owner, send, last, claim } = ctx;
    const { resource, create, seed, read, check, body, update, entity, remove } = spec;
    const probe = (action, args) => send(role, action, args, { ...entity(action), ...facts(ctx, role, target, action) });
    let active;
    function keep(record, data) {
        const key = claim(record);
        active = { id: key, ref: spec.ref(key), data };
        check(record, data, key);
    }
    async function verify(cleanup = false) {
        const row = await inventory(read, active);
        if (row) {
            const current = spec.confirm ? await spec.confirm(active.ref) : row;
            // After an ambiguous PUT, only the original fixture and its exact
            // proposed edit still authorize cleanup. Neither proves success.
            if (cleanup && active.editAttempted) {
                const key = resource === "timeEntries" ? "description" : "notes";
                check(current, current[key] === update[key] ? update : seed.data, active.id);
            } else check(current, active.data, active.id);
        }
    }
    async function dispose(measure) {
        const item = active;
        active = undefined; // Never retry a deletion if its response was lost.
        const action = resource + ".delete";
        if (measure) await probe(action, item.ref);
        else await owner(action, item.ref, "managed-cleanup");
        if (ok(last())) await inventory(read, { id: item.id, deleted: true });
        else {
            active = item;
            await verify();
        }
    }
    await verify();
    try {
        const made = await probe(create, body);
        if (ok(last())) keep(made, body);
        await verify();
        if (active) await dispose(false);
        const seeded = await send(seed.role, seed.action ?? resource + ".create", seed.data, "managed-seed");
        keep(seeded, seed.data);
        await verify();
        active.editAttempted = true;
        const changed = await probe(resource + ".update", { ...update, ...active.ref });
        if (ok(last())) {
            check(changed, update, active.id);
            active.data = update;
        }
        await verify();
        if (remove) await dispose(true);
    } finally {
        if (active) {
            await verify(true);
            await dispose(false);
        }
    }
}

function entry(ctx, role, target, links) {
    const { owner, ids, prefix, workspaceId, settings } = ctx;
    const userId = ids[target];
    const name = prefix + label(role) + (links ? "-managed-linked" : "-managed-plain");
    const description = name + "-other";
    const body = links ? { ...interval, ...links, description, billable: false } : { ...plain, description };
    const seed = { ...body, billable: false, description: name + "-edit" };
    const state = links ? { project: true, visibility: "public", archived: false, task: true, taskStatus: "ACTIVE", tag: true } :
        { project: false };
    return {
        resource: "timeEntries", create: "timeEntries.createForUser", body: { ...body, userId },
        seed: target === unmanagedMember ?
            { role: "owner", action: "timeEntries.createForUser", data: { ...seed, userId } } :
            { role: target, data: seed },
        update: { ...body, billable: false }, ref: (timeEntryId) => ({ timeEntryId }), remove: !links,
        entity: (action) => ({ approved: false, locked: false, ...state,
            ...(settings.forceDescription && action !== "timeEntries.delete" && { description: true }) }),
        async read() {
            const rows = await owner("timeEntries.listForUser", { userId, description: name, "page-size": 5 }, "managed-entries");
            if (!Array.isArray(rows) || rows.length > 1 || ctx.last().lastPage !== true) throw new Error("incomplete_managed_entries");
            return rows[0];
        },
        check(row, data, key) {
            if (row?.id !== key || row.workspaceId !== workspaceId || row.userId !== userId || row.type !== "REGULAR" ||
                row.description !== data.description || row.billable !== false || row.isLocked !== false ||
                row.approvalRequestId || row.invoiceId || row.invoiced || (row.projectId ?? undefined) !== links?.projectId ||
                (row.taskId ?? undefined) !== links?.taskId || !equal(row.tagIds ?? [], links?.tagIds ?? []) ||
                Date.parse(row.timeInterval?.start) !== Date.parse(data.start) ||
                Date.parse(row.timeInterval?.end) !== Date.parse(data.end)) throw new Error("unexpected_managed_entry");
        },
    };
}

function expense(ctx, role, target, categoryId) {
    const { owner, ids, prefix, workspaceId, last } = ctx;
    const userId = ids[target];
    const notes = prefix + label(role) + "-other";
    const date = new Date(Date.now() - 600000).toISOString().slice(0, 19) + "Z";
    const body = { userId, categoryId, amount: 1, billable: false, date, notes };
    return {
        resource: "expenses", create: "expenses.create", body, seed: { role: "owner", data: body },
        update: { ...body, notes: notes + "-edit", changeFields: ["NOTES"] }, ref: (expenseId) => ({ expenseId }), remove: true,
        confirm: (ref) => owner("expenses.get", ref, "managed-expense-check"),
        entity: (action) => ({ billable: false, project: false, ...(action !== "expenses.create" && { locked: false }) }),
        async read() {
            const data = await owner("expenses.list", { "user-id": userId, "page-size": 200 }, "managed-expenses");
            last().response = null;
            const rows = data?.expenses?.expenses;
            if (!Array.isArray(rows) || rows.length >= 200 || data.expenses.count !== rows.length ||
                last().lastPage === false) throw new Error("incomplete_managed_expenses");
            const ours = rows.filter((e) => (e.category?.id ?? e.categoryId) === categoryId || e.notes?.startsWith(notes));
            if (ours.length > 1 || ours.some((e) => e.workspaceId !== workspaceId || e.userId !== userId ||
                (e.category?.id ?? e.categoryId) !== categoryId)) throw new Error("unexpected_managed_expenses");
            last().response = { expenses: ctx.project(ours.map(({ id }) => ({ id }))) };
            return ours[0];
        },
        check(row, data, key) {
            if (row?.id !== key || row.workspaceId !== workspaceId || row.userId !== userId ||
                (row.category?.id ?? row.categoryId) !== categoryId || row.notes !== data.notes ||
                row.billable !== false || row.locked !== false || row.fileId || row.projectId || row.taskId ||
                row.invoiced || row.approvalRequestId || Date.parse(row.date) !== Date.parse(date)) {
                throw new Error("unexpected_managed_expense");
            }
        },
    };
}

async function absent(ctx, resource, name) {
    for (const archived of [false, true]) {
        const data = await ctx.owner(resource + ".list", { name, archived, "page-size": 200 }, "managed-absence");
        ctx.last().response = null;
        const list = resource === "expenseCategories" ? data?.categories : data;
        if (!Array.isArray(list) || ctx.last().lastPage === false || list.length >= 200 ||
            (resource === "expenseCategories" && data.count !== list.length) || list.some((r) => r.name === name)) {
            throw new Error("unconfirmed_managed_absence");
        }
        ctx.last().observed = "managed-target-absent";
    }
}

async function withCategory(ctx, pairs) {
    const { owner, prefix, claim, workspaceId } = ctx;
    const name = prefix + "managed-expenses";
    await absent(ctx, "expenseCategories", name);
    const category = await owner("expenseCategories.create", { name }, "managed-category");
    const categoryId = claim(category);
    function check(value, archived) {
        if (value?.id !== categoryId || value.workspaceId !== workspaceId || value.archived !== archived ||
            value.name !== name || value.hasUnitPrice === true) throw new Error("unexpected_managed_category");
    }
    check(category, false);
    try {
        for (const [role, target] of pairs) await exercise(ctx, role, target, expense(ctx, role, target, categoryId));
    } finally {
        // A failed or lost POST must never authorize removal of a category
        // that could still hold an unverified transaction.
        for (const [role, target] of pairs) await inventory(expense(ctx, role, target, categoryId).read);
        const data = await owner("expenseCategories.list", { name, archived: false, "page-size": 200 }, "managed-category-check");
        ctx.last().response = null;
        if (!Array.isArray(data?.categories) || data.count !== data.categories.length || ctx.last().lastPage === false) {
            throw new Error("incomplete_managed_categories");
        }
        check(data.categories.find((r) => r.id === categoryId), false);
        check(await owner("expenseCategories.archive", { categoryId, archived: true }, "managed-cleanup"), true);
        await owner("expenseCategories.delete", { categoryId }, "managed-cleanup");
        await absent(ctx, "expenseCategories", name);
    }
}

async function withLinkedProject(ctx, pairs) {
    const { owner, prefix, claim, workspaceId, ids } = ctx;
    const name = prefix + "managed-project", tag = prefix + "managed-tag", task = prefix + "managed-task";
    await absent(ctx, "projects", name);
    await absent(ctx, "tags", tag);
    const project = await owner("projects.create", { name, isPublic: true, billable: false }, "managed-project");
    const projectId = claim(project);
    let taskId;
    const check = (p, archived) => {
        if (p?.id !== projectId || p.workspaceId !== workspaceId || p.name !== name || p.archived !== archived ||
            p.public !== true || p.template || p.clientId || p.userGroupIds?.length || !Array.isArray(p.memberships) ||
            p.tasks?.some((t) => !taskId || t.id !== taskId) ||
            p.memberships.some((m) => m.userId !== ids.owner || m.membershipStatus !== "ACTIVE" ||
                (m.targetId && m.targetId !== projectId))) throw new Error("unexpected_managed_project");
    };
    const checkTag = (row) => {
        if (row?.workspaceId !== workspaceId || row.name !== tag || row.archived !== false) throw new Error("unexpected_managed_tag");
    };
    let clear = true;
    check(project, false);
    try {
        for (const delay of [0, 500, 1500, 3000]) {
            if (delay) await wait(delay);
            try {
                check(await owner("projects.get", { projectId }, "managed-project-check"), false);
                break;
            } catch (error) {
                if (delay === 3000 || ![400, 404].includes(error?.statusCode) || ctx.last().code !== 501) throw error;
            }
        }
        const made = await owner("tasks.create", { projectId, name: task }, "managed-task");
        taskId = claim(made, projectId);
        if (made.name !== task || made.status !== "ACTIVE") throw new Error("unexpected_managed_task");
        const created = await owner("tags.create", { name: tag }, "managed-tag");
        const tagId = claim(created);
        checkTag(created);
        try {
            clear = false;
            const links = { projectId, taskId, tagIds: [tagId] };
            for (const [role, target] of pairs) await exercise(ctx, role, target, entry(ctx, role, target, links));
        } finally {
            for (const target of new Set(pairs.map(([, name]) => name))) {
                const items = await owner("timeEntries.listForUser", {
                    userId: ids[target], project: projectId, "page-size": 5,
                }, "managed-project-entries");
                ctx.last().response = null;
                if (!Array.isArray(items) || items.length || ctx.last().lastPage !== true) throw new Error("managed_project_not_empty");
            }
            clear = true;
            const current = await owner("tags.get", { tagId }, "managed-tag-check");
            checkTag(current);
            if (current.id !== tagId) throw new Error("unexpected_managed_tag");
            await owner("tags.delete", { tagId }, "managed-cleanup");
            await absent(ctx, "tags", tag);
        }
    } finally {
        // The only task belongs to this fresh project and is removed with it.
        if (clear) {
            check(await owner("projects.get", { projectId }, "managed-project-check"), false);
            const body = { projectId, name, isPublic: true, archived: true };
            check(await owner("projects.update", body, "managed-cleanup"), true);
            await owner("projects.delete", { projectId }, "managed-cleanup");
            await absent(ctx, "projects", name);
        }
    }
}

export async function probeManagedWrites(batch, { includeUnmanaged = false, unmanagedOnly = false, twoUnmanaged = false } = {}) {
    const { workspace, workspaceId, observations } = batch;
    const actors = verifiedActors(batch);
    const settings = workspace.workspaceSettings;
    if (typeof twoUnmanaged !== "boolean" || (twoUnmanaged && (observations().feature !== "capabilities-validation" ||
        includeUnmanaged !== true || unmanagedOnly !== false))) throw new Error("invalid_two_member_validation");
    if (typeof includeUnmanaged !== "boolean" || typeof unmanagedOnly !== "boolean" ||
        !["capabilities", "capabilities-validation"].includes(observations().feature) ||
        workspace.featureSubscriptionType !== "TRIAL" || settings.timeTrackingMode !== "DEFAULT" ||
        settings.lockTimeEntries !== null || settings.automaticLock !== null || settings.expensesEnabled !== true ||
        ["canManagerEditUsersTime", "forceTags", "forceProjects", "forceTasks", "forceDescription",
            "onlyAdminsSeeAllTimeEntries", "onlyAdminsCanChangeBillableStatus"].some((k) => typeof settings[k] !== "boolean")) {
        throw new Error("unexpected_managed_profile");
    }
    const issued = new Set([workspaceId, ...batch.users.map((u) => u.id)]);
    const probes = [];
    const send = dispatcher(batch, probes);
    const owner = (action, args, marker) => send("owner", action, args, marker);
    function claim(value, projectId) {
        if (batch.last().status !== 201 || !id(value?.id) || issued.has(value.id) ||
            (value.workspaceId !== undefined && value.workspaceId !== workspaceId) ||
            (projectId ? value.projectId !== projectId : value.workspaceId !== workspaceId)) {
            throw new Error("unverified_managed_receipt");
        }
        issued.add(value.id);
        return value.id;
    }
    const ctx = { ...batch, settings, owner, send, claim, twoUnmanaged, discoverUnmanaged: includeUnmanaged || unmanagedOnly };
    const hooks = await owner("webhooks.list", {}, "managed-hooks");
    batch.last().response = null;
    if (checkedHookInventory(hooks, workspaceId).length) throw new Error("nonempty_hook_inventory");
    const pin = twoUnmanaged ? await relationships(ctx, true) : undefined;
    if (twoUnmanaged && !pin.unmanagedId) throw new Error("expected_two_unmanaged_members");
    const proof = await relationships(ctx);
    if (pin && !equal(pin, proof)) throw new Error("changed_managed_relationship");
    const { managedByRole, unmanagedId } = proof;
    ctx.managedByRole = managedByRole;
    const managed = candidates.find((role) => managedByRole[role]);
    if (!managed || (unmanagedOnly && !unmanagedId)) return { probes: 0, unconfirmed: 0, managedByRole };
    const unmanaged = ["owner", "member", "project_manager"].find((role) => !managedByRole[role]);
    const pairs = unmanagedOnly ? [] :
        roleNames.map((role) => [role, role === "team_manager" ? managed : role === "owner" ? "member" : "owner"]);
    if (unmanaged) pairs.push(["team_manager", unmanaged]);
    if (unmanagedId) {
        ctx.ids = { ...batch.ids, [unmanagedMember]: unmanagedId };
        pairs.push(["team_manager", unmanagedMember]);
    }
    for (const [role, target] of pairs) {
        if (!actors.has(role) || actors.get(role) === ctx.ids[target] ||
            (target === unmanagedMember && (role !== "team_manager" || !unmanagedId || [...actors.values()].includes(unmanagedId)))) {
            throw new Error("unexpected_managed_subject");
        }
        facts(ctx, role, target, "timeEntries.update");
    }
    await withLinkedProject(ctx, pairs);
    if (!settings.forceProjects && !settings.forceTasks && !settings.forceTags) {
        for (const [role, target] of pairs) await exercise(ctx, role, target, entry(ctx, role, target));
    }
    await withCategory(ctx, pairs);
    if (!equal(await relationships(ctx), proof)) throw new Error("changed_managed_relationship");
    let unconfirmed = 0;
    for (const row of probes) {
        if (ok(row) || row.status === 403) row.case = "probe";
        else {
            row.case = "core-unconfirmed";
            unconfirmed++;
        }
    }
    return { probes: probes.length, unconfirmed, managedByRole };
}
