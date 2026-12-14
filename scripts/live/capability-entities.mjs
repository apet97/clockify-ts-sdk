// Supplemental entity controls run in a held-out sweep or a pinned reference section.
// Ordinary projects, named entities and entry field controls run in probeCore.
import { setTimeout as wait } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";

import { canPerform } from "@apet97/clockify115-sdk/capabilities";
import { clockifyErrorDetail } from "@apet97/clockify115-sdk/errors";
import { operations } from "@apet97/clockify115-sdk/operations";
import { entryLacks, refusedEntryFields, requiredEntryFields } from "@apet97/clockify115-sdk/timer";

import { completeRequiredFacts, linkedCreation } from "../lib/capability-requirements.mjs";
import { referenceSection } from "./capability-reference.mjs";
import { checkProject, checkTask, ownerOnlyMembership } from "./elevation-entities.mjs";
import { roleNames } from "./elevation.mjs";

const id = (v) => typeof v === "string" && /^[0-9a-f]{24}$/.test(v);
const ok = (row) => row.status >= 200 && row.status < 300;
const label = (role) => role.replace("_", "-");
const opId = (action) => operations().get(action).operationId;
const statusValues = ["ACTIVE", "DONE"];
const projectState = (role, visibility, archived) => ({
    visibility, archived, managed: role === "owner", ...(visibility === "private" && { projectMember: role === "owner" }),
});
const entryState = (role, visibility, archived, status) => ({
    subject: "self", approved: false, locked: false, mode: "manual", project: true, visibility, archived,
    ...(visibility === "private" && { projectMember: role === "owner" }),
    ...(status && { task: true, taskStatus: status }),
});

// A generic validation error is inconclusive. For deletes, demand the same
// actor on the same client or project, or a DONE sibling on the same project.
// For entry combinations compare both the actor's active public control and
// the owner's success with the exact target project and task in this sweep.
export function confirmedEntityRefusal(action, row, rows) {
    if (row.case !== "probe" || row.status !== 400 || row.code !== 501 || !row.settings || !row.entity ||
        !roleNames.includes(row.role) || !row.request?.path || operations().get(action)?.operationId !== row.operationId) return false;
    const controls = rows.filter((r) => r.case === "probe" && r.operationId === row.operationId && ok(r) &&
        r.settings === row.settings && r.plan === row.plan && r.tokenType === row.tokenType && r.region === row.region);
    const { role, entity, request } = row;
    const same = (r, state) => r.role === role && isDeepStrictEqual(r.entity, state);
    if (action === "clients.delete" || action === "projects.delete") {
        return entity.archived === false && controls.some((r) =>
            r.request?.path === request.path && same(r, { ...entity, archived: true }));
    }
    if (action === "tasks.delete") {
        const prefix = request.path.slice(0, request.path.lastIndexOf("/") + 1);
        return entity.taskStatus === "ACTIVE" && prefix.endsWith("/tasks/") && controls.some((r) =>
            r.request?.path?.startsWith(prefix) && id(r.request.path.slice(prefix.length)) &&
            same(r, { ...entity, taskStatus: "DONE" }));
    }
    if (action !== "timeEntries.create" || role === "owner") return false;
    const { visibility, archived, taskStatus } = entity;
    const body = request.body;
    if (!["private", "public"].includes(visibility) || typeof archived !== "boolean" ||
        (visibility === "public" && !archived && taskStatus !== "DONE") ||
        !isDeepStrictEqual(entity, entryState(role, visibility, archived, taskStatus)) ||
        !id(body?.projectId) || (taskStatus ? !statusValues.includes(taskStatus) || !id(body.taskId) : "taskId" in body) ||
        Date.parse(body.end) - Date.parse(body.start) !== 60000) return false;
    const shape = (b) => /^zz-sdk-test-\d{17}-/.test(b?.description) && b.start === body.start && b.end === body.end &&
        Object.keys(b).every((key) => ["start", "end", "projectId", "taskId", "description"].includes(key));
    if (!shape(body)) return false;
    const successful = controls.filter((r) => {
        const input = r.request?.body, saved = r.response;
        return r.request?.path === request.path && shape(input) && id(saved?.id) && saved.isLocked === false &&
            !saved.approvalRequestId && saved.description === input.description && saved.projectId === input.projectId &&
            (saved.taskId ?? undefined) === input.taskId;
    });
    const owner = entryState("owner", visibility, archived, taskStatus);
    const active = entryState(role, "public", false, taskStatus && "ACTIVE");
    return successful.some((r) => r.role === "owner" && isDeepStrictEqual(r.entity, owner) &&
        r.request.body.projectId === body.projectId && r.request.body.taskId === body.taskId) &&
        successful.some((r) => same(r, active) && id(r.request.body.projectId) && Boolean(r.request.body.taskId) === !!taskStatus);
}

function panel(ctx, lookup) {
    const { workspaceId, workspace, prefix, ids, users, clients } = ctx;
    const run = ctx.observations();
    const profile = run.rows.at(-1)?.settings;
    const settings = run.settings[profile];
    const reference = referenceSection(ctx) === "entities";
    if ((!reference && run.feature !== "capabilities-validation") || !settings || !/^zz-sdk-test-\d{17}-$/.test(prefix) ||
        !id(workspaceId) || workspace.id !== workspaceId || !Array.isArray(users) || !ids ||
        new Set(roleNames.map((role) => ids[role])).size !== roleNames.length) throw new Error("invalid_entity_batch");
    for (const role of roleNames) {
        const matches = users.filter((u) => u.id === ids[role]);
        const roles = matches[0]?.roles;
        const required = role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase();
        if (!id(ids[role]) || ids[role] === workspaceId || matches.length !== 1 || !Array.isArray(roles) ||
            (role === "member" ? roles.length : !roles.some((r) => r.role === required))) throw new Error("incorrect_entity_role");
    }
    const issued = new Set([workspaceId, ...users.map((u) => u.id)]);
    function claim(value, expected) {
        if (!id(value?.id) || issued.has(value.id) ||
            Object.entries(expected).some(([key, item]) => value[key] !== item)) throw new Error("unconfirmed_entity_id");
        issued.add(value.id);
        return value.id;
    }
    const prior = [...run.rows.entries()].filter(([, r]) => r.case === "probe" && r.settings === profile);
    // The primary has the creation control. An entity supplement may have
    // no POST by this manager, so carry its confirmed grant into both the
    // selection and the receipt without adding anything to the wire body.
    function facts(role, action, entity) {
        const flag = linkedCreation[action];
        if (role !== "team_manager" || !flag || settings[flag] !== true) return entity;
        if (typeof ctx.teamManagerCreation !== "boolean") throw new Error("missing_creation_control");
        return { ...entity, teamManagerCreation: ctx.teamManagerCreation };
    }
    function needed(role, action, target) {
        const entity = facts(role, action, target);
        const operation = opId(action);
        if (reference) return !ctx.commonEntity(operation, role, entity);
        if (prior.some(([index, r]) => r.role === role && r.operationId === operation &&
            isDeepStrictEqual(completeRequiredFacts(run, index, action, r.entity), entity))) return false;
        return lookup(action, { role, entity, settings, region: "global", tokenType: "apiKey",
            plan: workspace.featureSubscriptionType }).status !== "unknown";
    }
    async function attempt(role, action, target, body) {
        const entity = facts(role, action, target);
        const [resource, method] = action.split(".");
        const ws = clients[role].workspace(workspaceId);
        try {
            return await ctx.probe(role, action, entity, async () => {
                try {
                    return await ws[resource][method](body);
                } catch (error) {
                    if (action === "timeEntries.create" && error?.statusCode === 400) {
                        const [field, ...rest] = refusedEntryFields(error);
                        if (field && !rest.length && entryLacks(requiredEntryFields(settings), body).includes(field)) {
                            ctx.last().observed = field === "project" ? "required-field" : "required-" + field;
                        } else if (entity.archived && /archived project|project (?:is|has been) archived/i.test(clockifyErrorDetail(error))) {
                            ctx.last().observed = "archived";
                        }
                    }
                    throw error;
                }
            });
        } finally {
            ctx.mark("entity-fixture");
        }
    }
    return { ...ctx, settings, claim, needed, attempt, reference, owner: clients.owner.workspace(workspaceId) };
}

// Only fresh projects are eligible, even if a matching name already exists.
// Never add users. Read back the membership, visibility and task state after
// archival and before disposal. A changed target stops the run.
async function withProject(ctx, suffix, visibility, archived, statuses, execute) {
    const { prefix, workspaceId, owner, claim, ids, mark } = ctx;
    const name = prefix + "panel-" + suffix;
    const isPublic = visibility === "public";
    mark(ctx.reference ? "setup" : "entity-fixture");
    const source = await owner.projects.create({ name, isPublic });
    const projectId = claim(source, { workspaceId, name, public: isPublic, archived: false });
    const ref = { projectId };
    const tasks = new Map(), owned = new Set();
    let closed = false, deleted = false;
    function verify(project) {
        checkProject(project, projectId, workspaceId, closed, isPublic);
        const member = ownerOnlyMembership(project, ids.owner, ids.owner);
        if ((!isPublic && !member) || ![name, name + "-edit"].includes(project.name) || project.clientId ||
            project.userGroupIds?.length || project.tasks?.some((t) => !owned.has(t.id))) throw new Error("changed_entity_project");
        return project;
    }
    const read = async () => verify(await owner.projects.get(ref));
    // A successful create can precede the first readable copy. Only retry
    // this owner setup GET on the same returned ID. Never retry an actor
    // probe, a write, or a successful read with conflicting project facts.
    async function firstRead() {
        for (const delay of [500, 1500, 3000]) {
            try {
                return await read();
            } catch (error) {
                if (![400, 404].includes(error?.statusCode) || ctx.last().code !== 501) throw error;
                await wait(delay);
            }
        }
        return read();
    }
    async function archive() {
        const frozen = await owner.projects.update({ ...ref, name, isPublic, archived: true });
        checkProject(frozen, projectId, workspaceId, true, isPublic);
        closed = true;
    }
    function keepTask(item, taskName) {
        const taskId = claim(item, { projectId, name: taskName });
        owned.add(taskId);
        return taskId;
    }
    try {
        if ((await firstRead()).template) throw new Error("unexpected_entity_template");
        for (const status of statuses) {
            const taskName = name + "-" + status.toLowerCase();
            let task = await owner.tasks.create({ ...ref, name: taskName, status });
            const taskId = keepTask(task, taskName);
            if (status === "DONE" && task.status === "ACTIVE") {
                task = await owner.tasks.update({ ...ref, taskId, name: taskName, status });
            }
            checkTask(task, projectId, taskId, status);
            tasks.set(status, taskId);
        }
        if (archived) {
            await archive();
            await read();
            for (const [status, taskId] of tasks) {
                checkTask(await owner.tasks.get({ ...ref, taskId }), projectId, taskId, status);
            }
        }
        deleted = await execute({ ref, name, tasks, keepTask, read, archive });
    } finally {
        if (!deleted) {
            mark("entity-cleanup");
            const current = await read();
            if (current.template) {
                await owner.projects.updateTemplate({ ...ref, isTemplate: false });
                if ((await read()).template !== false) throw new Error("entity_template_cleanup_failed");
            }
            if (!closed) await archive();
            await owner.projects.delete(ref);
        }
    }
}

async function blankProject(ctx, role, visibility) {
    const { attempt, owner, last, needed } = ctx;
    const state = projectState(role, visibility, false);
    const archived = { ...state, archived: true };
    const template = visibility === "public" && needed(role, "projects.updateTemplate", { ...state, template: true });
    const activeDelete = needed(role, "projects.delete", state);
    const archivedDelete = needed(role, "projects.delete", archived);
    if (!template && !activeDelete && !archivedDelete) return;
    await withProject(ctx, label(role) + "-" + visibility + "-empty", visibility, false, [], async ({ ref, read, archive }) => {
        if (template) {
            await owner.projects.updateTemplate({ ...ref, isTemplate: true });
            if ((await read()).template !== true) throw new Error("entity_template_not_enabled");
            await attempt(role, "projects.updateTemplate", { ...state, template: true }, { ...ref, isTemplate: false });
            if (!ok(last())) await owner.projects.updateTemplate({ ...ref, isTemplate: false });
            if ((await read()).template !== false) throw new Error("entity_template_not_disabled");
        }
        if (activeDelete) {
            await attempt(role, "projects.delete", state, ref);
            if (ok(last())) return true;
        }
        if (archivedDelete || (activeDelete && last().status === 400)) {
            await archive();
            await read();
            await attempt(role, "projects.delete", archived, ref);
            return ok(last());
        }
        return false;
    });
}

async function projectActions(ctx, role, visibility, archived) {
    const { attempt, needed, workspaceId, settings } = ctx;
    const state = projectState(role, visibility, archived);
    const creation = settings.onlyAdminsCreateTask ? { ...state, teamManagerCreation: ctx.teamManagerCreation } : state;
    const selected = new Set(["projects.get", "projects.updateEstimate", "projects.update", "tasks.list",
        "tasks.create", "customFields.listForProject"].filter((a) => needed(role, a, a === "tasks.create" ? creation : state)));
    const operationsByStatus = new Map();
    for (const taskStatus of statusValues) {
        const actions = ["tasks.get", "tasks.updateCostRate", "tasks.updateBillableRate", "tasks.update", "tasks.delete"];
        const picked = actions.filter((action) => needed(role, action, { ...state, taskStatus }));
        if (picked.length) operationsByStatus.set(taskStatus, picked);
    }
    if (!selected.size && !operationsByStatus.size) return;
    const statuses = new Set(operationsByStatus.keys());
    if (selected.has("tasks.list")) statuses.add("ACTIVE");
    if (operationsByStatus.get("ACTIVE")?.includes("tasks.delete")) statuses.add("DONE");
    const suffix = label(role) + "-" + visibility + (archived ? "-closed" : "-open");
    await withProject(ctx, suffix, visibility, archived, statuses, async ({ ref, tasks, name, keepTask }) => {
        const { projectId } = ref;
        const verify = (v) => checkProject(v, projectId, workspaceId, archived, visibility === "public");
        if (selected.has("projects.get")) {
            const project = await attempt(role, "projects.get", state, ref);
            if (ok(ctx.last())) verify(project);
        }
        if (selected.has("tasks.list")) {
            const list = await attempt(role, "tasks.list", state, { ...ref, "page-size": 50 });
            if (ok(ctx.last()) && (!Array.isArray(list) || !list.some((t) =>
                t.id === tasks.get("ACTIVE") && t.projectId === projectId && t.status === "ACTIVE"))) {
                ctx.last().case = "core-unconfirmed";
                ctx.last().observed = "fixture-not-visible";
            }
        }
        if (selected.has("customFields.listForProject")) {
            await attempt(role, "customFields.listForProject", state, { ...ref, "page-size": 50 });
            if (ok(ctx.last())) ctx.last().response = null;
        }
        if (selected.has("tasks.create")) {
            const taskName = name + "-new";
            const value = await attempt(role, "tasks.create", creation, { ...ref, name: taskName });
            if (ok(ctx.last())) checkTask(value, projectId, keepTask(value, taskName), "ACTIVE");
        }
        let pair = false;
        for (const taskStatus of statusValues) {
            const taskId = tasks.get(taskStatus);
            const entity = { ...state, taskStatus };
            const input = {
                "tasks.get": {}, "tasks.updateCostRate": { amount: 125 }, "tasks.updateBillableRate": { amount: 225 },
                "tasks.update": { name: name + "-" + taskStatus.toLowerCase() + "-edit", status: taskStatus }, "tasks.delete": {},
            };
            for (const [action, body] of Object.entries(input)) {
                if (!operationsByStatus.get(taskStatus)?.includes(action) && !(pair && action === "tasks.delete")) continue;
                const value = await attempt(role, action, entity, { ...ref, taskId, ...body });
                if (action === "tasks.delete") pair = ctx.last().status === 400;
                else if (ok(ctx.last())) checkTask(value, projectId, taskId, taskStatus);
            }
        }
        if (selected.has("projects.updateEstimate")) {
            const result = await attempt(role, "projects.updateEstimate", state, { ...ref,
                timeEstimate: { active: true, estimate: "PT10H", type: "MANUAL", includeNonBillable: true },
                budgetEstimate: { active: false },
            });
            if (ok(ctx.last())) verify(result);
        }
        if (selected.has("projects.update")) {
            const result = await attempt(role, "projects.update", state, {
                ...ref, name: name + "-edit", isPublic: visibility === "public", archived,
            });
            if (ok(ctx.last())) verify(result);
        }
    });
}

// The owner and the acting role use the very same link, one entry at a
// time. The public positive control changes only the project and task state.
async function entryActions(ctx) {
    const { needed, attempt, ids, settings, workspaceId, claim, mark, owner, last } = ctx;
    const action = "timeEntries.create";
    const cases = new Map();
    function include(role, visibility, archived, taskStatus) {
        const key = visibility + (archived ? "-closed" : "-open");
        if (!cases.has(key)) cases.set(key, { visibility, archived, rows: new Map() });
        cases.get(key).rows.set(role + "/" + taskStatus, { role, taskStatus });
    }
    for (const role of roleNames) for (const visibility of ["public", "private"]) {
        for (const archived of [false, true]) for (const taskStatus of [undefined, ...statusValues]) {
            // Ask about the request we will send. Every fixture below has a
            // description and no tags. Scoring verifies the actual wire body.
            const entity = entryState(role, visibility, archived, taskStatus);
            if (settings.forceDescription === true) entity.description = true;
            if (settings.forceTags === true) entity.tag = false;
            if (settings.forceTasks === true) entity.task = Boolean(taskStatus);
            if (!needed(role, action, entity)) continue;
            if (role !== "owner" && (visibility === "private" || archived || taskStatus === "DONE")) {
                include(role, "public", false, taskStatus && "ACTIVE");
                include("owner", visibility, archived, taskStatus);
            }
            include(role, visibility, archived, taskStatus);
        }
    }
    if (!cases.size) return;
    const cutoff = settings.lockTimeEntries ? Date.parse(settings.lockTimeEntries) : 0;
    const anchor = Math.max(Date.parse("2026-11-17T10:04:00Z"), cutoff + 120000);
    if (!Number.isFinite(anchor) || anchor + 60000 > Date.now()) throw new Error("invalid_entity_window");
    const interval = { start: new Date(anchor).toISOString(), end: new Date(anchor + 60000).toISOString() };
    for (const [key, { visibility, archived, rows }] of cases) {
        const statuses = new Set([...rows.values()].map((r) => r.taskStatus).filter(Boolean));
        await withProject(ctx, "entry-" + key, visibility, archived, statuses, async ({ ref, tasks, name }) => {
            for (const { role, taskStatus } of rows.values()) {
                const description = name + "-" + label(role) + "-" + (taskStatus?.toLowerCase() ?? "taskless");
                const entity = entryState(role, visibility, archived, taskStatus);
                const taskId = tasks.get(taskStatus);
                const body = { ...interval, ...ref, description, ...(taskStatus && { taskId }) };
                const saved = await attempt(role, action, entity, body);
                if (!ok(last())) continue;
                const timeEntryId = claim(saved, { workspaceId, userId: ids[role], description, projectId: ref.projectId });
                try {
                    if ((saved.taskId ?? undefined) !== taskId || saved.tagIds?.length || saved.approvalRequestId ||
                        saved.isLocked !== false || Date.parse(saved.timeInterval?.start) !== anchor ||
                        Date.parse(saved.timeInterval?.end) !== anchor + 60000) throw new Error("unexpected_entity_entry");
                } finally {
                    mark("entity-entry-cleanup");
                    await owner.timeEntries.delete({ timeEntryId });
                }
            }
        });
    }
}

async function named(ctx, role, resource) {
    const { needed, prefix, mark, owner, claim, workspaceId, attempt, last } = ctx;
    const active = { archived: false }, archived = { archived: true };
    const remove = resource + ".delete";
    const activeDelete = resource === "clients" && needed(role, remove, active);
    const actions = ["get", "update", "delete"].filter((m) => needed(role, resource + "." + m, archived));
    if (!activeDelete && !actions.length) return;
    const name = prefix + "panel-" + label(role) + "-" + resource;
    mark("entity-fixture");
    const store = owner[resource];
    const key = claim(await store.create({ name }), { name, workspaceId, archived: false });
    const ref = resource === "clients" ? { clientId: key } : { tagId: key };
    function confirm(value, expected) {
        if (value?.id !== key || value.name !== expected || value.workspaceId !== workspaceId || value.archived !== true) {
            throw new Error("changed_named_entity");
        }
    }
    // A fresh client can still be missing when the owner tries to
    // archive it. Wait for the exact GET, without repeating a role probe.
    async function activeClient() {
        for (const delay of [0, 750, 2000, 5000]) {
            if (delay) await wait(delay);
            try {
                const item = await store.get(ref);
                if (item?.id !== key || item.name !== name || item.workspaceId !== workspaceId ||
                    item.archived !== false) throw new Error("changed_named_entity");
                return;
            } catch (error) {
                if (![400, 404].includes(error?.statusCode) || last().code !== 501) throw error;
            }
        }
        throw new Error("unconfirmed_active_client");
    }
    if (resource === "clients") await activeClient();
    let closed = false, deleted = false, archiving = false;
    try {
        if (activeDelete) {
            await attempt(role, remove, active, ref);
            if (ok(last())) {
                deleted = true;
                return;
            }
            if (last().status === 400 && !actions.includes("delete")) actions.push("delete");
        }
        archiving = true;
        confirm(await store.update({ ...ref, name, archived: true }), name);
        archiving = false;
        closed = true;
        for (const method of actions) {
            const body = method === "update" ? { ...ref, name: name + "-edit", archived: true } : ref;
            const result = await attempt(role, resource + "." + method, archived, body);
            if (!ok(last())) continue;
            if (method === "delete") deleted = true;
            else confirm(result, body.name ?? name);
        }
    } finally {
        // A lost PUT has an unknown outcome. Keep the receipt for a
        // verified inventory instead of sending the archive twice.
        if (!deleted && !archiving) {
            mark("entity-cleanup");
            if (!closed && resource === "clients") {
                await activeClient();
                confirm(await store.update({ ...ref, name, archived: true }), name);
            }
            await store.delete(ref);
        }
    }
}

export async function probeEntities(context, lookup = canPerform) {
    const ctx = panel(context, lookup);
    await entryActions(ctx);
    for (const role of roleNames) {
        for (const visibility of ["public", "private"]) {
            for (const archived of [false, true]) await projectActions(ctx, role, visibility, archived);
            await blankProject(ctx, role, visibility);
        }
        for (const resource of ["clients", "tags"]) await named(ctx, role, resource);
    }
}
