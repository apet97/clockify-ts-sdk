// One sequential sweep over fresh, workspace-local fixtures. The caller holds
// runElevation's pin, lock, role checks, redaction and shared request pacer.
import { setTimeout as wait } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";

import { operations } from "@apet97/clockify115-sdk/operations";
import { detailedEntries } from "@apet97/clockify115-sdk/reports";
import { entryLacks, refusedEntryFields, requiredEntryFields } from "@apet97/clockify115-sdk/timer";

import { linkedCreation } from "../lib/capability-requirements.mjs";
import { confirmSettings, roleNames } from "./elevation.mjs";
import { withEmptyGroup } from "./elevation-empty-group.mjs";
import { probeRequired } from "./elevation-required.mjs";

const id = (v) => typeof v === "string" && /^[0-9a-f]{24}$/.test(v);
const ok = (row) => row.status >= 200 && row.status < 300;
const own = { subject: "self", locked: false, approved: false };
const linked = { project: true, visibility: "public", archived: false };
const fields = { ...linked, task: true, taskStatus: "ACTIVE", tag: true };
const page = { page: 1, pageSize: 5 };
const named = (role) => role.replace("_", "-");
const projectState = (role) => ({ archived: false, visibility: "public", managed: role === "owner" });
const other = (role) => role === "owner" ? "member" : "owner";
const requirementModes = {
    forceDescription: "description", forceProjects: "project", forceTags: "tag", forceTasks: "project-task",
};

function check(value, expected) {
    if (!value || Object.keys(expected).some((k) => value[k] !== expected[k])) throw new Error("unexpected_core_fixture");
    return value;
}

// The bulk delete and timer PATCH address a user. The project membership
// endpoints can address people. Bind each of those calls to one exact wire
// request, including both query IDs and the verified empty group.
const guarded = new Set(["timeEntries.deleteMany", "timeEntries.markInvoiced", "timeEntries.updateForUser",
    "timeEntries.startTimer", "projects.setMembers", "projects.updateMemberships"]);

function dispatch(ctx) {
    const verify = ctx.observations?.().feature === "capabilities-validation";
    let expected;
    ctx.setGuard(({ role, op, url, dataSent }) => {
        const current = expected;
        expected = undefined;
        if (!current && !guarded.has(op.name)) return;
        if (!current || current.name !== op.name || current.role !== role || current.href !== url.href ||
            !isDeepStrictEqual(current.body, dataSent)) throw new Error("unexpected_core_request");
    });

    return async (role, name, input, entity = {}, visible, timerBody) => {
        const [resource, method] = name.split(".");
        const ws = ctx.clients[role].workspace(ctx.workspaceId);
        try {
            const request = async () => {
                if (guarded.has(name)) {
                    const op = operations().get(name);
                    const args = { workspaceId: ctx.workspaceId, ...input };
                    const path = op.path.replace(/\{(\w+)\}/g, (_, key) => {
                        const value = args[key];
                        if (!id(value)) throw new Error("invalid_core_target");
                        delete args[key];
                        return value;
                    });
                    const url = new URL(op.server + path);
                    if (op.method === "DELETE") {
                        const pair = args["time-entry-ids"];
                        if (pair.length !== 2 || !pair.every(id) || pair[0] === pair[1]) throw new Error("invalid_core_pair");
                        for (const value of pair) url.searchParams.append("time-entry-ids", value);
                    }
                    const body = op.method === "DELETE" ? undefined : structuredClone(args.body ?? args);
                    expected = { role, name, href: url.href, body };
                }
                let value;
                try {
                    value = await ws[resource][method](input);
                } catch (error) {
                    if (timerBody || ["timeEntries.create", "timeEntries.createForUser", "timeEntries.update",
                        "timeEntries.startTimer"].includes(name)) {
                        const [field, ...rest] = refusedEntryFields(error);
                        const required = requiredEntryFields(ctx.workspace.workspaceSettings);
                        if (field && !rest.length && entryLacks(required, timerBody ?? input.body?.[0] ?? input).includes(field)) {
                            ctx.last().observed = field === "project" ? "required-field" : "required-" + field;
                        }
                    }
                    throw error;
                }
                if (expected) throw new Error("missing_core_wire_check");
                if (visible && !visible(value)) {
                    ctx.last().case = "core-unconfirmed";
                    ctx.last().observed = "fixture-not-visible";
                }
                return value;
            };
            if (entity === null) {
                ctx.mark("core-timer-seed");
                return await request();
            }
            // A client read or template edit may precede the manager's
            // creation control. Retain the confirmed UI choice even if the
            // run stops here. Completed runs also check it against the POST.
            const flag = linkedCreation[name];
            if (verify && role === "team_manager" && flag && ctx.workspace.workspaceSettings[flag] === true) {
                const control = creation(ctx, flag === "onlyAdminsCreateTask" ? "tasks" : "projects");
                if (typeof control.teamManagerCreation !== "boolean") throw new Error("missing_creation_control");
                entity = { ...entity, ...control };
            }
            return await ctx.probe(role, name, entity, request);
        } finally {
            expected = undefined;
            ctx.mark("core-setup");
        }
    };
}

function creation(ctx, resource) {
    const key = { projects: "Project", clients: "Project", tasks: "Task", tags: "Tag" }[resource];
    if (!ctx.workspace.workspaceSettings["onlyAdminsCreate" + key]) return {};
    const flag = ctx.teamManagerCreation;
    const value = typeof flag === "boolean" ? flag : flag?.[resource + ".create"];
    return typeof value === "boolean" ? { teamManagerCreation: value } : {};
}

async function reads({ probe, ids, range }) {
    for (const role of roleNames) {
        const user = { userId: ids[role] };
        const self = { subject: "self" };
        await probe(role, "workspaces.get", {});
        await probe(role, "users.list", { "include-roles": true, "page-size": 5 });
        await probe(role, "users.filterWorkspaceUsers", page);
        await probe(role, "users.findUserTeamManagers", user, self);
        await probe(role, "memberProfiles.get", user, self);
        for (const resource of ["projects", "clients", "tags"]) await probe(role, resource + ".list", { "page-size": 5 });
        await probe(role, "timeEntries.listInProgress", { "page-size": 5 });
        await probe(role, "approvals.list", { status: "PENDING", "page-size": 5 }, { approvalState: "PENDING" });
        await probe(role, "reports.attendance", { ...range, attendanceFilter: page });
        for (const method of ["listCreated", "listUpdated", "listDeleted"]) {
            await probe(role, "entityChangesExperimental." + method, {
                type: ["PROJECTS"], start: "2026-12-08T03:17:00Z", end: "2026-12-08T03:18:00Z", limit: "1",
            }, { changes: "PROJECTS" });
        }
    }
}

async function additionalReads(ctx) {
    const { probe, ids, users } = ctx;
    for (const role of roleNames) {
        const userId = ids[other(role)];
        const target = users.find((u) => u.id === userId);
        const state = { subject: "other", ...flag(ctx, role, "managerEntryVisibility") };
        await probe(role, "users.findUserTeamManagers", { userId }, state, (value) =>
            Array.isArray(value) && value.every((manager) => users.some((u) => u.id === manager?.id)));
        await probe(role, "memberProfiles.get", { userId }, state, (value) =>
            typeof value?.name === "string" && value.name === target.name &&
            (value.userId === undefined || value.userId === userId));
        for (const status of ["APPROVED", "WITHDRAWN_APPROVAL"]) {
            await probe(role, "approvals.list", { status, "page-size": 5 }, { approvalState: status });
        }
    }
}

async function namedCreation(ctx, role, resource) {
    const { owner, probe, claim, prefix, workspaceId, mark } = ctx;
    const name = prefix + named(role) + "-" + resource;
    const created = await probe(role, resource + ".create", { name }, creation(ctx, resource));
    if (!created) return;
    const key = claim(created, { name, workspaceId, archived: false });
    mark("core-cleanup");
    if (resource === "tags") {
        const ref = { tagId: key };
        // A POST can succeed before the disposable tag is readable. Only
        // repeat the owner's confirmation, never the actor's measurement.
        mark("core-tag-confirm");
        let current;
        try {
            current = await owner.tags.get(ref);
        } catch (error) {
            if (error.statusCode !== 404 || ctx.last().status !== 404) throw error;
            await wait(1000);
            current = await owner.tags.get(ref);
        }
        check(current, { id: key, workspaceId, name, archived: false });
        mark("core-cleanup");
        return owner.tags.delete(ref);
    }
    check(await owner.clients.update({ clientId: key, name, archived: true }), { id: key, workspaceId, archived: true });
    await owner.clients.delete({ clientId: key });
}

// Creation restrictions must never change who created the subsequent
// read, edit and delete targets. Older sweeps reused an actor's creation.
async function namedTarget(ctx, role, resource) {
    const { owner, probe, claim, prefix, workspaceId, last, mark } = ctx;
    const name = prefix + named(role) + "-" + resource + "-target";
    const store = owner[resource];
    mark("core-setup");
    const target = await store.create({ name });
    const key = claim(target, { name, workspaceId, archived: false });
    const ref = resource === "tags" ? { tagId: key } : { clientId: key };
    const active = { archived: false };
    let archived = false, deleted = false;
    async function archive() {
        check(await store.update({ ...ref, name, archived: true }), { id: key, workspaceId, archived: true });
        archived = true;
    }
    async function measure(method, input, state) {
        const value = await probe(role, resource + "." + method, input, state);
        last().observed = "owner-created-target";
        return value;
    }
    try {
        const read = await measure("get", ref, active);
        if (read) check(read, { id: key, workspaceId, archived: false });
        const edit = await measure("update", { ...ref, name: name + "-edit", archived: false }, active);
        if (edit) check(edit, { id: key, workspaceId, name: name + "-edit", archived: false });
        if (resource === "clients") await archive();
        await measure("delete", ref, { archived });
        deleted = ok(last());
    } finally {
        if (!deleted) {
            mark("core-cleanup");
            if (resource === "clients" && !archived) await archive();
            await store.delete(ref);
        }
    }
}

// Ownership always refers to creation in this run. No existing project is
// adopted by name. Recheck assignments before removal, including clones.
async function projectFixture(ctx, name, execute, { created, actor = "owner", group, isPublic = true } = {}) {
    const { owner, workspaceId, claim, ids, mark, probe, last } = ctx;
    mark("core-setup");
    const source = created ?? await owner.projects.create({ name, isPublic: true, billable: false });
    const projectId = claim(source, { name, workspaceId, public: isPublic, archived: false });
    const ref = { projectId };
    const allowed = [ids.owner, ids[actor], ...(group ? [group.groupId] : [])];
    let fresh = true;
    async function read() {
        // Only setup GETs for this newly created ID may lag behind its POST.
        // A measured read or a changed body is never retried.
        let current;
        for (const delay of [0, 750, 3000]) {
            if (delay) await wait(delay);
            try {
                current = await owner.projects.get(ref);
                break;
            } catch (error) {
                if (!fresh || delay === 3000 ||
                    !(error?.statusCode === 404 || (error?.statusCode === 400 && last().code === 501))) throw error;
            }
        }
        fresh = false;
        check(current, { id: projectId, workspaceId, public: isPublic, archived: false });
        if (![name, name + "-edit"].includes(current.name) || current.clientId || !Array.isArray(current.memberships) ||
            current.memberships.some((m) => !allowed.includes(m.userId) || m.membershipStatus !== "ACTIVE" ||
                (m.targetId && m.targetId !== projectId)) || current.userGroupIds?.some((id) => id !== group?.groupId)) {
            throw new Error("changed_core_project");
        }
        return current;
    }
    let removeAs;
    try {
        if (execute) {
            const current = await read();
            if (current.template || current.tasks?.length) throw new Error("nonempty_core_project");
            removeAs = await execute(ref, read);
        }
    } finally {
        if (group) await group.verify();
        mark("core-cleanup");
        const current = await read();
        if (current.template) await owner.projects.updateTemplate({ ...ref, isTemplate: false });
        check(await owner.projects.update({ ...ref, name, archived: true, isPublic }), {
            id: projectId, workspaceId, archived: true, public: isPublic,
        });
        if (!isPublic || name.endsWith("-default")) await wait(1000);
        if (removeAs) await probe(removeAs, "projects.delete", ref, { ...projectState(removeAs), archived: true });
        if (!removeAs || !ok(last())) {
            mark("core-cleanup");
            await owner.projects.delete(ref);
        }
    }
}

// Exercise the actual name-only payload used by projects.ensure. Record
// explicit private creation separately, even when the result looks the same.
async function projectVisibility(ctx) {
    for (const actor of roleNames) {
        for (const useDefault of [true, false]) {
            const name = ctx.prefix + named(actor) + (useDefault ? "-default" : "-private");
            const body = useDefault ? { name } : { name, isPublic: false };
            const facts = useDefault ? { usesProjectDefault: true } : { visibility: "private" };
            const created = await ctx.probe(actor, "projects.create", body, { ...creation(ctx, "projects"), ...facts });
            if (!created) {
                if (ctx.last().status !== 403) throw new Error("unconfirmed_visibility_refusal");
                continue;
            }
            if (typeof created.public !== "boolean") throw new Error("missing_created_visibility");
            await wait(850);
            await projectFixture(ctx, name, undefined, { created, actor, isPublic: created.public });
            if (!useDefault && created.public) throw new Error("unexpected_private_creation");
        }
    }
}

async function projectActions(ctx, role) {
    const { prefix, owner, probe, claim, ids, workspaceId } = ctx;
    const state = projectState(role);
    const name = prefix + named(role) + "-project";
    await projectFixture(ctx, name, async (ref) => {
        const { projectId } = ref;
        const read = await probe(role, "projects.get", ref, state);
        if (read) check(read, { id: projectId, name, public: true, archived: false, workspaceId });
        await probe(role, "tasks.list", { ...ref, "page-size": 5 }, state);
        const taskName = name + "-task";
        const created = await probe(role, "tasks.create", { ...ref, name: taskName }, { ...state, ...creation(ctx, "tasks") });
        if (created) claim(created, { name: taskName, projectId, status: "ACTIVE" });

        // Keep a separate owner-created task even if the role can create one.
        const target = await owner.tasks.create({ ...ref, name: name + "-target" });
        const taskId = claim(target, { name: name + "-target", projectId, status: "ACTIVE" });
        const task = { ...ref, taskId };
        for (const [method, body] of [["get", {}], ["updateBillableRate", { amount: 110 }], ["updateCostRate", { amount: 100 }],
            ["update", { name: name + "-renamed", status: "ACTIVE" }]]) {
            const result = await probe(role, "tasks." + method, { ...task, ...body }, { ...state, taskStatus: "ACTIVE" });
            if (result) check(result, { id: taskId, projectId, status: "ACTIVE" });
        }
        const done = await owner.tasks.update({ ...task, name: name + "-target", status: "DONE" });
        check(done, { id: taskId, projectId, status: "DONE" });
        await probe(role, "tasks.delete", task, { ...state, taskStatus: "DONE" });
        const member = { ...state, subject: role === "owner" ? "self" : "other" };
        for (const method of ["updateUserHourlyRate", "updateUserCostRate"]) {
            await probe(role, "projects." + method, { ...ref, userId: ids.owner, amount: 125 }, member);
        }
        await probe(role, "projects.updateEstimate", { ...ref,
            timeEstimate: { active: true, estimate: "PT10H", type: "MANUAL", includeNonBillable: true },
            budgetEstimate: { active: false },
        }, state);
        const edited = await probe(role, "projects.update", { ...ref, name: name + "-edit", isPublic: true }, state);
        if (edited) check(edited, { id: projectId, workspaceId, public: true, archived: false });
        return role;
    });
}

async function templateAndMembership(ctx, role, group) {
    const { prefix, owner, probe } = ctx;
    const state = projectState(role);
    const label = prefix + named(role);
    const { groupId, verify } = group;
    const userGroups = { contains: "CONTAINS", ids: [groupId], status: "ACTIVE" };
    for (const method of ["setMembers", "updateMemberships"]) {
        await projectFixture(ctx, label + "-" + method.toLowerCase(), async (ref, read) => {
            if (method === "setMembers") {
                const enable = { ...ref, isTemplate: true };
                const result = await probe(role, "projects.updateTemplate", enable, { ...state, template: false });
                const enabled = ok(ctx.last()) ? result : await owner.projects.updateTemplate(enable);
                check(enabled, { id: ref.projectId, workspaceId: ctx.workspaceId, template: true });
                // D returned the new flag on PATCH, then the old flag twice.
                // Check the same verified project again. Never repeat the edit.
                let source = await read();
                for (const delay of [1000, 3000]) {
                    if (source.template !== false) break;
                    await wait(delay);
                    source = await read();
                }
                check(source, { template: true });
                const name = label + "-clone";
                const clone = await probe(role, "projects.createFromTemplate", {
                    name, templateProjectId: ref.projectId, isPublic: true,
                }, { ...state, template: true, ...creation(ctx, "projects") });
                if (clone) await projectFixture(ctx, name, undefined, { created: clone, actor: role });
                const cleared = await owner.projects.updateTemplate({ ...ref, isTemplate: false });
                check(cleared, { id: ref.projectId, workspaceId: ctx.workspaceId, template: false });
                // A successful clear can leave the previous flag on the first
                // read. Repeat only that owner read after the fixture checks.
                let current = await read();
                if (current.template === true) {
                    await wait(1000);
                    current = await read();
                }
                check(current, { template: false });
            }
            await verify();
            const selection = method === "setMembers" ? { userIds: [], remove: false } : { memberships: [] };
            await probe(role, "projects." + method, { ...ref, ...selection, userGroups }, { ...state, empty: true });
        }, { group });
    }
}

function flag(ctx, role, kind) {
    const settings = ctx.workspace.workspaceSettings;
    if (!role.endsWith("_manager")) return {};
    const active = kind === "managerEntryVisibility" ? settings.onlyAdminsSeeAllTimeEntries :
        settings.onlyAdminsCanChangeBillableStatus;
    const value = ctx[kind];
    const selected = value && typeof value === "object" ? value[role] : value;
    return active && selected !== undefined ? { [kind]: selected } : {};
}

export function sameEntry(value, body, workspaceId, userId) {
    return value?.workspaceId === workspaceId && value.userId === userId && id(value.id) &&
        (value.description ?? "") === (body.description ?? "") && (value.projectId || null) === (body.projectId || null) &&
        (value.taskId || null) === (body.taskId || null) && isDeepStrictEqual(value.tagIds ?? [], body.tagIds ?? []) &&
        !value.approvalRequestId && value.isLocked === false &&
        Date.parse(value.timeInterval?.start) === Date.parse(body.start) && (body.end
            ? Date.parse(value.timeInterval?.end) === Date.parse(body.end) : value.timeInterval?.end === null);
}

// All mutation and cleanup targets come from a confirmed create, never a list
// search. An intentionally blank description still has a project, an actor
// and an exact interval. A duplicate must be a new ID with the same facts.
function entryFixtures(ctx) {
    const { workspaceId, mark, owner, claim } = ctx;
    const pending = new Set();
    function keep(value, body, userId) {
        const confirmed = sameEntry(value, body, workspaceId, userId);
        // A changed field invalidates the comparison, but a fresh ID and
        // this run's exact synthetic label can still establish cleanup scope.
        if (!confirmed && (!body.description?.startsWith(ctx.prefix) || value?.description !== body.description)) {
            throw new Error("unconfirmed_core_entry");
        }
        const key = claim(value, { workspaceId, userId });
        pending.add(key);
        if (!confirmed) throw new Error("unconfirmed_core_entry");
        return key;
    }
    async function cleanup() {
        mark("core-cleanup");
        let failed = false;
        for (const timeEntryId of pending) {
            try {
                await owner.timeEntries.delete({ timeEntryId });
                pending.delete(timeEntryId);
            } catch { failed = true; }
        }
        if (failed) throw new Error("core_entry_cleanup_failed");
    }
    return { keep, cleanup, removed: (key) => pending.delete(key) };
}

function reportVisible(method, value, { userId, projectId, id }) {
    if (value?.totals?.length !== 1 || value.totals[0]?.totalTime !== 60 || value.totals[0].entriesCount !== 1) return false;
    if (method === "detailed") {
        const entries = detailedEntries(value);
        const row = entries[0];
        return entries.length === 1 && row?._id === id && row.userId === userId && (row.projectId ?? null) === (projectId ?? null);
    }
    const group = value.groupOne?.[0];
    const child = group?.children?.[0];
    return value.groupOne?.length === 1 && group?.duration === 60 && group.children?.length === 1 &&
        child?.duration === 60 && (method === "summary"
            ? group._id === (projectId ?? null) && child._id === (projectId ? userId : null)
            : group._id === userId && child._id === (projectId ?? null));
}

export async function readEntry(ctx, role, target, entry, repair = false) {
    const { probe, range, workspaceId } = ctx;
    const { id, userId, projectId, description } = entry;
    const subject = target === role ? "self" : "other";
    const state = { subject, ...(projectId && linked), ...(subject === "other" && flag(ctx, role, "managerEntryVisibility")) };
    // The earlier projectless list and report probes specified only subject.
    // Single and multiple-ID lookups recorded project:false explicitly.
    const simple = { ...state, project: Boolean(projectId), approved: false, locked: false };
    const matches = (r) => r?.id === id && r.userId === userId && (r.projectId ?? null) === (projectId ?? null) &&
        r.workspaceId === workspaceId &&
        r.description === description && !r.approvalRequestId && r.isLocked === false;
    const single = (rows) => Array.isArray(rows) && rows.length === 1 && matches(rows[0]);
    if (!repair) {
        await probe(role, "timeEntries.get", { timeEntryId: id }, simple, matches);
        await probe(role, "timeEntries.getMultipleTimeEntries", { timeEntryIds: [id] }, simple, single);
        await probe(role, "timeEntries.listForUser", {
            userId, description, ...(projectId && { project: projectId }), "page-size": 5,
        }, state, single);
    }
    const report = {
        ...range, users: { ids: [userId], contains: "CONTAINS", status: "ALL" },
        ...(projectId && { projects: { ids: [projectId], contains: "CONTAINS" } }), description, timeZone: "UTC",
        exportType: "JSON", rounding: false,
    };
    for (const [method, filter] of [["summary", { groups: ["PROJECT", projectId ? "USER" : "TASK"] }], ["detailed", page],
        ["weekly", { group: "USER", subgroup: "TIME" }]]) {
        if (method === "weekly") {
            // Clockify requires exactly seven calendar days on this route.
            const sunday = Date.parse(range.dateRangeStart) - new Date(range.dateRangeStart).getUTCDay() * 86400000;
            report.dateRangeStart = new Date(sunday).toISOString();
            report.dateRangeEnd = new Date(sunday + 7 * 86400000 - 1).toISOString();
        }
        for (const measure of ["HIDE_AMOUNT", "EARNED", "COST", "PROFIT"]) {
            if (repair && method !== "weekly" && measure === "HIDE_AMOUNT") continue;
            await probe(role, "reports." + method, { ...report, amountShown: measure, [method + "Filter"]: filter },
                { ...state, measure }, (value) => reportVisible(method, value, entry));
        }
    }
}

async function timer(ctx, role, input, state, seed) {
    const { probe, ids, clients, workspaceId, mark, last } = ctx;
    const api = clients[role].workspace(workspaceId).timeEntries;
    const userId = ids[role];
    const current = async () => {
        mark("core-timer-check");
        const entries = await api.listForUser({ userId, "in-progress": true, "page-size": 2 });
        if (!Array.isArray(entries) || last().lastPage !== true || entries.length > 1) throw new Error("ambiguous_core_timer");
        return entries[0];
    };
    if (await current()) throw new Error("active_core_timer");
    const fixtures = seed?.fixtures ?? entryFixtures(ctx);
    const instant = (offset) => new Date(Math.floor(Date.now() / 1000) * 1000 + offset).toISOString();
    const body = seed ? input : { ...input, start: instant(-65000) };
    try {
        const created = await probe(role, "timeEntries.create", body, seed ? null : { ...state, mode: "timer" });
        if (!created) return;
        const key = fixtures.keep(created, body, userId);
        let active = await current();
        // Only an empty, complete page immediately after our own POST may
        // be stale. Never stop a different timer or repeat the creation.
        for (const delay of [600, 1500]) {
            if (active) break;
            ctx.last().case = "core-timer-pending";
            await wait(delay);
            active = await current();
        }
        if (active?.id !== key || !sameEntry(active, body, workspaceId, userId)) throw new Error("changed_core_timer");
        const end = seed?.end ?? instant(0);
        const matches = (saved) => saved?.id === key && sameEntry(saved, { ...body, end }, workspaceId, userId);
        const stopped = await probe(role, "timeEntries.updateForUser", { userId, end },
            seed ? null : { ...state, running: true }, matches, body);
        if (seed && !matches(stopped)) throw new Error("changed_core_seed");
        return stopped;
    } finally {
        if (!seed) await fixtures.cleanup();
    }
}

// A stopwatch-only profile can reject a completed POST. Retain that
// measurement separately. Create fixtures by starting, rereading and then
// stopping an exact timer, keeping all three setup requests out of the table.
async function seedEntry(ctx, role, body, fixtures) {
    if (ctx.stopwatch) {
        const { end, ...start } = body;
        return timer(ctx, role, start, undefined, { end, fixtures });
    }
    const entry = await ctx.clients[role].workspace(ctx.workspaceId).timeEntries.create(body);
    fixtures.keep(entry, body, ctx.ids[role]);
    return entry;
}

// Changing entry visibility can expose a public project while hiding entries
// with no project. Keep the description and tag supplied in every profile.
async function projectlessReads(ctx) {
    const { workspace, owner, prefix, interval, claim, workspaceId, mark } = ctx;
    const settings = workspace.workspaceSettings;
    if (settings.forceProjects !== false || settings.forceTasks !== false) return;
    const fixtures = entryFixtures(ctx);
    const records = {};
    const name = prefix + "projectless-tag";
    mark("core-setup");
    const tagId = claim(await owner.tags.create({ name }), { name, workspaceId, archived: false });
    try {
        for (const role of roleNames) {
            mark("core-setup");
            records[role] = await seedEntry(ctx, role, {
                ...interval, description: prefix + named(role) + "-projectless", tagIds: [tagId], billable: false,
            }, fixtures);
        }
        for (const role of roleNames) {
            await readEntry(ctx, role, role, records[role], false);
            await readEntry(ctx, role, other(role), records[other(role)], false);
        }
    } finally {
        try {
            await fixtures.cleanup();
        } finally {
            mark("core-cleanup");
            await owner.tags.delete({ tagId });
        }
    }
}

// Marking the pair non-invoiced exercises the operation without importing
// entries into invoices. Both IDs must survive the mark and disappear after
// a successful delete. Never use a returned or listed ID for a bulk call.
async function batch(ctx, role, links) {
    const { owner, probe, workspaceId, ids, interval, prefix, mark, last } = ctx;
    const userId = ids[role];
    const name = prefix + named(role) + "-pair-";
    const pair = new Map();
    const fixtures = entryFixtures(ctx);
    // In one capture the first owner list was empty immediately after two
    // 201s. Repeat only a missing setup read. A foreign or changed record,
    // an incomplete page or an unconfirmed mutation still stops the run.
    async function ready() {
        for (const delay of [0, 500, 1500]) {
            if (delay) await wait(delay);
            if (await inspect() === 2) return true;
        }
        return false;
    }
    async function inspect() {
        mark("core-pair-check");
        const rows = await owner.timeEntries.listForUser({ userId, description: name, "page-size": 5 });
        if (!Array.isArray(rows) || last().lastPage === false || new Set(rows.map((e) => e.id)).size !== rows.length ||
            rows.some((e) => !pair.has(e.id) || e.invoiced || e.invoiceId ||
                !sameEntry(e, pair.get(e.id), workspaceId, userId))) throw new Error("changed_core_batch");
        return rows.length;
    }
    try {
        mark("core-pair");
        for (const index of [1, 2]) {
            const body = { ...interval, ...links, description: name + index, billable: false };
            const entry = await seedEntry(ctx, role, body, fixtures);
            pair.set(entry.id, body);
        }
        if (!await ready()) throw new Error("incomplete_core_pair");
        const timeEntryIds = [...pair.keys()];
        const state = { ...own, ...fields };
        await probe(role, "timeEntries.markInvoiced", { timeEntryIds, invoiced: false }, { ...state, invoiced: false });
        if (await inspect() !== 2) throw new Error("changed_core_pair");
        const result = await probe(role, "timeEntries.deleteMany", { userId, "time-entry-ids": timeEntryIds }, state);
        const row = last();
        // The list can show the two deleted IDs for a short time. Never
        // follow a successful bulk delete with another delete of either
        // target. Reconcile only through checked reads. A persistent
        // discrepancy stops the sweep for a separate inventory.
        if (ok(row)) {
            for (const key of pair.keys()) fixtures.removed(key);
            if (!Array.isArray(result) || result.some((v) => !pair.has(v?.id)) ||
                new Set(result.map((v) => v.id)).size !== result.length) throw new Error("incomplete_core_delete");
        }
        let remaining = await inspect();
        if (ok(row)) {
            for (const delay of [500, 1500, 3000]) {
                if (!remaining) break;
                await wait(delay);
                remaining = await inspect();
            }
        }
        if (remaining !== (ok(row) ? 0 : 2)) throw new Error("incomplete_core_delete");
        row.observed = remaining ? "both-entries-preserved" : "both-entries-absent";
    } finally {
        await fixtures.cleanup();
    }
}

// Hold each missing field fixed across profiles, even on the baseline. The
// task-less control lets us remove a project without an invalid orphan task.
// Record the requested target fields on replacement, not the old values.
async function entryControls(ctx, role, links, repair, bulkProject = false) {
    const { probe, prefix, ids, interval, workspaceId, mark } = ctx;
    const userId = ids[role];
    const stem = prefix + named(role) + "-field-";
    const full = { ...interval, ...links, billable: false };
    const assignments = [
        ["all", fields], ["task", { ...linked, task: false, tag: true }],
        ["project", { project: false, task: false, tag: true }],
        ["tag", { ...fields, tag: false }], ["description", fields],
    ];
    const fixtures = entryFixtures(ctx);
    try {
        for (const [omitted, state] of assignments) {
            if (bulkProject && omitted !== "all" && omitted !== "project") continue;
            const description = stem + omitted;
            const supplied = {
                ...(state.project && { projectId: links.projectId }),
                ...(state.task && { taskId: links.taskId }), ...(state.tag && { tagIds: links.tagIds }),
                ...(omitted !== "description" && { description }),
            };
            const entity = { ...own, ...state, description: omitted !== "description",
                ...(typeof ctx.kiosk === "boolean" && { kiosk: ctx.kiosk }) };
            if (!bulkProject && omitted !== "all") await timer(ctx, role, supplied, entity);
            if (repair) continue;
            const target = { ...interval, billable: false, ...supplied };
            for (const method of bulkProject ? [] : ["create", "createForUser"]) {
                const body = method === "create" ? target : { ...target, userId };
                const value = await probe(role, "timeEntries." + method, body,
                    method === "create" ? { ...entity, mode: "manual" } : entity);
                if (value) fixtures.keep(value, target, userId);
            }
            for (const bulk of bulkProject ? [true] : [false, true]) {
                // The catalog's startTimer method is a bulk PUT. Its request
                // schema has no tagIds. The default bulk control omits tags.
                if (bulk && omitted === "tag") continue;
                mark("core-edit-setup");
                const body = { ...full, description: description + (bulk ? "-bulk" : "-edit") };
                const { id: key } = await seedEntry(ctx, role, body, fixtures);
                if (bulk) {
                    if (bulkProject) {
                        mark("core-edit-confirm");
                        const current = await ctx.owner.timeEntries.get({ timeEntryId: key });
                        if (current.id !== key || !sameEntry(current, body, workspaceId, userId)) {
                            throw new Error("changed_bulk_entry");
                        }
                    }
                    const { tagIds: _tags, ...input } = target;
                    await probe(role, "timeEntries.startTimer", { userId, body: [{ id: key, ...input }] },
                        { ...entity, tag: false }, (result) => Array.isArray(result) && result.length === 1 &&
                            result[0]?.id === key && result[0].userId === userId && result[0].workspaceId === workspaceId);
                } else {
                    await probe(role, "timeEntries.update", { timeEntryId: key, ...target },
                        { ...entity, ...flag(ctx, role, "managerBillableEdit") },
                        (result) => result?.id === key && result.userId === userId && result.workspaceId === workspaceId);
                }
            }
            await fixtures.cleanup();
        }
    } finally {
        await fixtures.cleanup();
    }
}

async function editOther(ctx, links, fixtures, role, description) {
    const { probe, ids, interval, mark, workspaceId } = ctx;
    const otherId = ids[other(role)];
    const counterpart = { ...own, ...fields, subject: "other", ...flag(ctx, role, "managerEntryVisibility") };
    const body = { ...interval, ...links, description: description + "-other", billable: false };
    const result = await probe(role, "timeEntries.createForUser", { ...body, userId: otherId }, counterpart);
    if (result) fixtures.keep(result, body, otherId);
    mark("core-edit-other");
    const control = { ...body, description: body.description + "-edit" };
    const { id: key } = await seedEntry(ctx, other(role), control, fixtures);
    await probe(role, "timeEntries.update", { ...body, timeEntryId: key },
        { ...counterpart, ...flag(ctx, role, "managerBillableEdit") },
        (saved) => saved?.id === key && sameEntry(saved, body, workspaceId, otherId));

    // Exercise each additional question about another user's time on its
    // own fixture. Use the same role editor confirmations as the full run.
    if (!ctx.managersSeeAll || !["member", "project_manager"].includes(role)) return;
    if (ctx.observations().feature !== "capabilities-validation" || ctx.managerBillableEdit !== true ||
        ctx.workspace.workspaceSettings.onlyAdminsCanChangeBillableStatus !== false) {
        throw new Error("unconfirmed_other_time_control");
    }
    const described = { ...counterpart, description: true };
    const extra = { ...body, description: body.description + "-described" };
    const created = await probe(role, "timeEntries.createForUser", { ...extra, userId: otherId }, described);
    if (created) fixtures.keep(created, extra, otherId);
    const edits = [described];
    if (role === "project_manager") edits.push({ ...counterpart, managerBillableEdit: true });
    for (const [index, entity] of edits.entries()) {
        mark("core-edit-other");
        const input = { ...body, description: body.description + "-variant-" + index };
        const target = await seedEntry(ctx, other(role), { ...input, description: input.description + "-original" }, fixtures);
        await probe(role, "timeEntries.update", { ...input, timeEntryId: target.id }, entity,
            (saved) => saved?.id === target.id && sameEntry(saved, input, workspaceId, otherId));
    }
}

async function entries(ctx, links, repair) {
    const { probe, ids, prefix, interval, mark, last } = ctx;
    const fixtures = entryFixtures(ctx);
    const records = {};
    try {
        if (ctx.explicitManagers) {
            for (const role of roleNames.filter((name) => name.endsWith("_manager"))) {
                await editOther(ctx, links, fixtures, role, prefix + named(role) + "-read");
            }
            return;
        }
        for (const role of roleNames) {
            const body = { ...interval, ...links, description: prefix + named(role) + "-read", billable: false };
            mark("core-setup");
            const record = !repair && await probe(role, "timeEntries.create", body, { ...own, ...fields, mode: "manual" });
            if (record) {
                fixtures.keep(record, body, ids[role]);
                records[role] = record;
            } else if (repair || ctx.stopwatch) {
                records[role] = await seedEntry(ctx, role, body, fixtures);
            } else throw new Error("missing_core_positive_control");
        }
        if (!ctx.entryWrites) {
            for (const role of roleNames) {
                await readEntry(ctx, role, role, records[role], repair);
                await readEntry(ctx, role, other(role), records[other(role)], repair);
            }
        }
        if (repair) {
            for (const role of roleNames) await entryControls(ctx, role, links, true);
            return;
        }
        for (const role of roleNames) {
            const { id: timeEntryId, userId, description } = records[role];
            const state = { ...own, ...fields };
            await editOther(ctx, links, fixtures, role, description);
            const copy = await probe(role, "timeEntries.duplicate", { userId, timeEntryId }, state);
            if (copy) {
                const values = Array.isArray(copy) ? copy : [copy];
                if (values.length !== 1) throw new Error("unexpected_core_duplicate");
                fixtures.keep(values[0], { ...interval, ...links, description }, userId);
            }
            await probe(role, "timeEntries.delete", { timeEntryId }, state);
            if (ok(last())) fixtures.removed(timeEntryId);
        }
    } finally {
        await fixtures.cleanup();
    }
    for (const role of roleNames) {
        await timer(ctx, role, { ...links, description: prefix + named(role) + "-timer" }, { ...own, ...fields });
        await batch(ctx, role, links);
        await entryControls(ctx, role, links, false);
    }
}

// The first control used a single day for weekly reports (HTTP 400). Its
// supplement uses a full week and adds explicit measures and timer omissions.
// A separate supplement fills in the projectless and owner-created controls.
export async function probeCore(context, {
    repair = false, additionalOnly = false, linkedCreation, projectDefaults, entryWrites, timerCompanion = false, bulkProject = false,
    holdout, timersOnly = false,
} = {}) {
    // The public project, creation-policy and change-history controls stay
    // together. The linked entry fixture has its own targets and cleanup.
    if (holdout !== undefined && (context.observations?.().feature !== "capabilities-validation" ||
        context.explicitManagers || repair || additionalOnly || linkedCreation || entryWrites || timerCompanion || bulkProject ||
        !["primary", "core-entries"].includes(holdout) ||
        projectDefaults !== (holdout === "primary" ? "include" : undefined))) {
        throw new Error("invalid_holdout_core");
    }
    if (projectDefaults && (repair || additionalOnly || linkedCreation || context.explicitManagers ||
        !["only", "include"].includes(projectDefaults))) throw new Error("unexpected_project_defaults");
    if (timersOnly && (timersOnly !== true || !repair || context.observations?.().feature !== "capabilities" ||
        context.explicitManagers || context.workspace.workspaceSettings.timeTrackingMode !== "DEFAULT" ||
        context.workspace.workspaceSettings.kioskEnabled !== context.kiosk || typeof context.kiosk !== "boolean")) {
        throw new Error("unexpected_timer_comparison");
    }
    if (repair && additionalOnly) throw new Error("conflicting_core_supplements");
    if (linkedCreation && (repair || additionalOnly || context.teamManagerCreation !== false ||
        !["projects", "tasks"].includes(linkedCreation))) throw new Error("unexpected_creation_control");
    const { prefix, workspaceId, workspace, users, ids, clients, mark } = context;
    // The Force timer panel owns the pre-switch entries. Calling seedEntry
    // here would require a successful backdated timer merely to test reads.
    if (timerCompanion && (repair || additionalOnly || linkedCreation || projectDefaults || entryWrites ||
        context.explicitManagers || context.observations?.().feature !== "capabilities" ||
        workspace.workspaceSettings.timeTrackingMode !== "STOPWATCH_ONLY" || context.kiosk !== false ||
        workspace.workspaceSettings.kioskEnabled !== false || workspace.featureSubscriptionType !== "TRIAL")) {
        throw new Error("unexpected_timer_companion");
    }
    if (bulkProject && (timerCompanion || repair || additionalOnly || linkedCreation || projectDefaults || entryWrites ||
        context.explicitManagers || context.observations?.().feature !== "capabilities" || context.kiosk !== false ||
        workspace.workspaceSettings.forceProjects !== true || workspace.workspaceSettings.canSeeTimeSheet !== true ||
        workspace.workspaceSettings.timeTrackingMode !== "DEFAULT" || workspace.featureSubscriptionType !== "TRIAL")) {
        throw new Error("unexpected_bulk_project_control");
    }
    if (entryWrites !== undefined) {
        const settings = workspace.workspaceSettings;
        const previous = context.last();
        if (!Object.hasOwn(requirementModes, entryWrites) || repair || additionalOnly || linkedCreation || projectDefaults ||
            context.explicitManagers || context.observations?.().feature !== "capabilities" ||
            previous?.case !== "requirement-enabled" || previous.role !== "owner" || previous.status !== 200 ||
            previous.operationId !== operations().get("workspaces.get").operationId || previous.plan !== "TRIAL" ||
            workspace.featureSubscriptionType !== "TRIAL" || context.kiosk !== false || settings.kioskEnabled !== false ||
            settings.timeTrackingMode !== "DEFAULT" || settings.lockTimeEntries !== null || settings.automaticLock !== null ||
            Object.keys(requirementModes).some((key) =>
                settings[key] !== (key === entryWrites || (entryWrites === "forceTasks" && key === "forceProjects")))) {
            throw new Error("unexpected_entry_write_control");
        }
    }
    if (!/^zz-sdk-test-\d{17}-$/.test(prefix) || !id(workspaceId) || workspace.id !== workspaceId ||
        !Array.isArray(users) || !ids || new Set(roleNames.map((role) => ids[role])).size !== roleNames.length) {
        throw new Error("invalid_core_context");
    }
    for (const role of roleNames) {
        const matches = users.filter((u) => u.id === ids[role]);
        const roles = matches[0]?.roles;
        const expected = role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase();
        if (!id(ids[role]) || ids[role] === workspaceId || matches.length !== 1 || !Array.isArray(roles) ||
            (role === "member" ? roles.length > 0 : !roles.some((r) => r.role === expected))) {
            throw new Error("incorrect_core_role");
        }
    }
    const issued = new Set([workspaceId, ...users.map((u) => u.id)]);
    function claim(row, expected) {
        if (!id(row?.id) || issued.has(row.id)) throw new Error("invalid_core_id");
        check(row, expected);
        issued.add(row.id);
        return row.id;
    }
    const cutoff = workspace.workspaceSettings.lockTimeEntries;
    const stopwatch = workspace.workspaceSettings.timeTrackingMode === "STOPWATCH_ONLY";
    // Compare identical completed requests in both manual and timer-only workspaces.
    const anchor = Date.parse("2026-12-01T10:00:00Z");
    const instant = Math.max(anchor, cutoff ? Date.parse(cutoff) + 120000 : 0);
    if (!Number.isFinite(instant) || instant + 60000 > Date.now()) throw new Error("invalid_core_window");
    const interval = { start: new Date(instant).toISOString(), end: new Date(instant + 60000).toISOString() };
    const day = interval.start.slice(0, 10);
    const range = { dateRangeStart: day + "T00:00:00Z", dateRangeEnd: day + "T23:59:59.999Z" };
    const owner = clients.owner.workspace(workspaceId);
    const ctx = { ...context, claim, interval, range, stopwatch, owner, entryWrites, probe: dispatch(context) };
    try {
        mark("core-listeners");
        const listeners = await owner.webhooks.list();
        if (listeners?.workspaceWebhookCount !== 0 || !Array.isArray(listeners.webhooks) || listeners.webhooks.length) {
            throw new Error("unexpected_core_listener");
        }
        if (projectDefaults === "only") {
            for (const role of roleNames) await ctx.probe(role, "workspaces.get", {});
            return await projectVisibility(ctx);
        }
        // Only the team manager's checkbox changed. Repeat the affected
        // target fixtures against that same role, preserving the owner of
        // each target and the creation control used by the compiler.
        if (linkedCreation) {
            const role = "team_manager";
            await ctx.probe(role, "workspaces.get", {});
            if (linkedCreation === "tasks") return await projectActions(ctx, role);
            await namedTarget(ctx, role, "clients");
            await namedCreation(ctx, role, "clients");
            await withEmptyGroup(ctx, async (group) => templateAndMembership(ctx, role, group));
            const name = prefix + named(role) + "-created";
            const created = await ctx.probe(role, "projects.create", { name, isPublic: true }, creation(ctx, "projects"));
            if (created) await projectFixture(ctx, name, undefined, { created, actor: role });
            return;
        }
        if (entryWrites) {
            // The duplicate control already confirmed the single switch.
            // Keep role-specific reads on this profile and leave a fresh
            // owner read immediately before the older manual controls.
            for (const role of [...roleNames.filter((r) => r !== "owner"), "owner"]) {
                confirmSettings(ctx, await ctx.probe(role, "workspaces.get", {}));
            }
            await probeRequired(ctx, requirementModes[entryWrites], {
                kioskOff: entryWrites === "forceDescription" || entryWrites === "forceTags",
            });
        } else if (!repair && !ctx.explicitManagers && !bulkProject && holdout !== "core-entries") {
            if (!additionalOnly) await reads(ctx);
            await additionalReads(ctx);
            if (!timerCompanion) await projectlessReads(ctx);
            for (const role of roleNames) {
                await namedTarget(ctx, role, "clients");
                await namedTarget(ctx, role, "tags");
            }
            if (additionalOnly) return;
        }
        if (!timerCompanion && holdout !== "primary") await projectFixture(ctx, prefix + "entry-project", async ({ projectId }) => {
            const task = prefix + "entry-task";
            const tag = prefix + "entry-tag";
            const taskId = claim(await owner.tasks.create({ projectId, name: task }), { projectId, name: task, status: "ACTIVE" });
            const tagId = claim(await owner.tags.create({ name: tag }), { name: tag, workspaceId, archived: false });
            try {
                const links = { projectId, taskId, tagIds: [tagId] };
                if (bulkProject) await entryControls(ctx, "owner", links, false, true);
                else if (timersOnly) {
                    for (const role of roleNames) await entryControls(ctx, role, links, true);
                } else await entries(ctx, links, repair);
            } finally {
                mark("core-cleanup");
                await owner.tags.delete({ tagId });
            }
        });
        if (repair || entryWrites || bulkProject || holdout === "core-entries") return;
        if (ctx.explicitManagers) {
            for (const role of roleNames.filter((name) => name.endsWith("_manager"))) {
                await projectActions(ctx, role);
            }
            return;
        }
        for (const role of roleNames) {
            await namedCreation(ctx, role, "clients");
            await namedCreation(ctx, role, "tags");
            await projectActions(ctx, role);
        }
        await withEmptyGroup(ctx, async (group) => {
            for (const role of roleNames) await templateAndMembership(ctx, role, group);
        });
        // A creator may be a manager of their own project. Create and remove
        // those last, after all independent, owner-created project controls.
        for (const role of roleNames) {
            const name = prefix + named(role) + "-created";
            const created = await ctx.probe(role, "projects.create", { name, isPublic: true }, creation(ctx, "projects"));
            if (created) await projectFixture(ctx, name, undefined, { created, actor: role });
        }
        if (projectDefaults === "include") await projectVisibility(ctx);
    } finally {
        context.setGuard(undefined);
    }
}
