// Only the pinned module runner may change the setting. A disabled module can
// deny even an unfiltered owner read. Give every write its own one-use target
// and reconcile the complete inventory with creation receipts after restoration.
import { isDeepStrictEqual } from "node:util";

import { operations } from "@apet97/clockify115-sdk/operations";

import { verifiedActors } from "./capability-domains.mjs";
import { createAssignmentProbe } from "./elevation-assignment.mjs";
import { checkedHookInventory } from "./elevation-hook-inventory.mjs";
import { roleNames } from "./elevation.mjs";

const id = (value) => typeof value === "string" && /^[a-f0-9]{24}$/.test(value);
const ok = (row) => row.status >= 200 && row.status < 300;
const draft = { start: "2099-06-15T00:00:00Z", end: "2099-06-17T00:00:00Z" };
const scan = { start: "2099-06-12T00:00:00Z", end: "2099-06-21T00:00:00Z", page: 1, "page-size": 50 };
const one = { seriesUpdateOption: "THIS_ONE" };
const methods = ["createRecurring", "updateRecurring", "copy", "changeRecurringPeriod", "deleteRecurring"];

// Bind each request to one role, exact URL and body, including the unfiltered
// scans, project readbacks and THIS_ONE deletes. This lane cannot publish.
async function dispatch(ctx, role, action, input, marker) {
    const op = operations().get(action);
    if (!op || !roleNames.includes(role) || action === "scheduling.publish") throw new Error("invalid_schedule_dispatch");
    const fields = structuredClone(input);
    const path = op.path.replace(/\{(\w+)\}/g, (_, key) => {
        const value = key === "workspaceId" ? ctx.workspaceId : fields[key];
        if (!id(value)) throw new Error("invalid_schedule_target");
        delete fields[key];
        return value;
    });
    const url = new URL(op.server + path);
    const query = op.method === "GET" || op.method === "DELETE";
    if (query) for (const [key, value] of Object.entries(fields)) url.searchParams.set(key, String(value));
    const body = query ? undefined : fields;
    let pending = true;
    ctx.setGuard((wire) => {
        if (!pending || wire.role !== role || wire.op.name !== action || wire.url.href !== url.href ||
            !isDeepStrictEqual(wire.dataSent, body)) throw new Error("unverified_schedule_request");
        pending = false;
    });
    const [resource, method] = action.split(".");
    const send = () => ctx.clients[role].workspace(ctx.workspaceId)[resource][method](input);
    const before = ctx.calls();
    try {
        let value;
        if (typeof marker === "string") {
            ctx.mark(marker);
            value = await send();
        } else {
            try {
                value = await ctx.probe(role, action, marker, send);
            } finally {
                if (ctx.calls() > before) ctx.last().case = "assignment-attempt";
            }
        }
        if (pending || ctx.calls() !== before + 1 || ctx.last().operationId !== op.operationId ||
            ctx.last().role !== role) throw new Error("unconfirmed_schedule_dispatch");
        return value;
    } finally {
        ctx.setGuard(undefined);
    }
}

function confirmDraft(record, target, listed = false) {
    if (!id(record?.id) || record.id !== target.id || record.workspaceId !== target.workspaceId ||
        record.projectId !== target.projectId || record.userId !== target.userId || record.taskId ||
        record.projectArchived === true || (record.note && record.note !== target.note) ||
        record.hoursPerDay !== target.hoursPerDay ||
        Date.parse(record.period?.start) !== Date.parse(draft.start) || Date.parse(record.period?.end) !== Date.parse(draft.end) ||
        ((!listed || "published" in record) && record.published !== false) ||
        ((!listed || "recurring" in record) && record.recurring !== null && record.recurring?.repeat !== false)) {
        throw new Error("unconfirmed_schedule_draft");
    }
}

export async function probeDisabledScheduling(ctx, change) {
    const { workspaceId, workspace, prefix, last } = ctx;
    const actors = verifiedActors(ctx);
    const settings = ctx.observations().settings[last().settings];
    if (typeof change !== "function" || workspace.featureSubscriptionType !== "TRIAL" ||
        workspace.workspaceSettings?.schedulingEnabled !== true || settings?.schedulingEnabled !== true ||
        Date.now() >= Date.parse(scan.start)) throw new Error("expected_enabled_schedule_profile");
    const owner = (action, args, marker) => dispatch(ctx, "owner", action, args, marker);
    const issued = new Set([workspaceId, ...ctx.users.map((user) => user.id)]);
    const assignments = new Map(), projects = new Map(), probes = [];
    let enabled = true, disabledProfile, readable;

    async function transition(value) {
        const before = ctx.calls();
        await change("schedulingEnabled", value);
        const row = last();
        const target = { ...settings, schedulingEnabled: value };
        if (settings.schedulingSettings?.enabled === true) {
            target.schedulingSettings = { ...settings.schedulingSettings, enabled: value };
        }
        if (ctx.calls() <= before || row.role !== "owner" || row.operationId !== operations().get("workspaces.get").operationId ||
            row.plan !== "TRIAL" || row.status !== 200 || !isDeepStrictEqual(ctx.observations().settings[row.settings], target)) {
            throw new Error("unconfirmed_schedule_settings");
        }
        enabled = value;
        if (!value) disabledProfile = row.settings;
    }

    async function noHooks() {
        const hooks = await owner("webhooks.list", {}, "assignment-hook-inventory");
        last().response = null;
        if (checkedHookInventory(hooks, workspaceId).length) throw new Error("nonempty_hook_inventory");
    }

    async function checkWindow(allowRefusal = false) {
        let items;
        try {
            items = await owner("scheduling.list", scan, "assignment-window");
        } catch (error) {
            if (allowRefusal && error?.statusCode === 403 && last().status === 403 &&
                last().settings === disabledProfile) return false;
            throw error;
        }
        const row = last();
        row.response = null;
        if (!Array.isArray(items) || row.status !== 200 || row.lastPage !== true ||
            items.length !== assignments.size || new Set(items.map((a) => a.id)).size !== items.length ||
            items.some((a) => !assignments.has(a.id))) throw new Error("unexpected_schedule_inventory");
        for (const item of items) confirmDraft(item, assignments.get(item.id), true);
        // Keep only identities in repeated scans. Full states are recorded
        // on verified creates, updates, copies and disposal.
        row.response = ctx.project(items.map(({ id }) => ({ id })));
        return true;
    }

    async function checkProject({ projectId, name }, archived = false) {
        const data = await owner("projects.get", { projectId }, "assignment-project-check");
        if (data?.id !== projectId || data.workspaceId !== workspaceId || data.archived !== archived || data.name !== name ||
            data.public !== true || data.template || data.clientId || data.userGroupIds?.length || data.tasks?.length ||
            !Array.isArray(data.memberships) || data.memberships.some((m) => m.userId !== actors.get("owner") ||
                m.membershipStatus !== "ACTIVE" || (m.targetId && m.targetId !== projectId))) {
            throw new Error("changed_schedule_project");
        }
    }

    function claim(record) {
        if (!id(record?.id) || issued.has(record.id) || record.workspaceId !== workspaceId) {
            throw new Error("invalid_schedule_identity");
        }
        issued.add(record.id);
        return record.id;
    }

    function created(items, target) {
        if (!Array.isArray(items) || items.length !== 1) throw new Error("ambiguous_schedule_creation");
        const receipt = { ...target, id: claim(items[0]) };
        confirmDraft(items[0], receipt);
        assignments.set(receipt.id, receipt);
        return receipt;
    }

    function form({ userId, projectId, hoursPerDay, note }) {
        return { ...draft, userId, projectId, hoursPerDay, note, recurringAssignment: { repeat: false, weeks: 1 } };
    }

    // Isolate actions by project and actors by assignment. An update,
    // successful or refused, cannot change the input to any later control.
    async function seed(method) {
        const name = prefix + "assignment-" + method.toLowerCase();
        const record = await owner("projects.create", { name, isPublic: true }, "assignment-project");
        if (last().status !== 201 || record?.name !== name || record.public !== true || record.archived !== false) {
            throw new Error("unverified_schedule_project");
        }
        const project = { projectId: claim(record), name, targets: new Map() };
        projects.set(method, project);
        await checkProject(project);
        for (const [role, userId] of actors) {
            // In the enabled sweep the owner's edit succeeded before the
            // copy, period and delete attempts. Other actors had one hour.
            const edited = role === "owner" && ["copy", "changeRecurringPeriod", "deleteRecurring"].includes(method);
            const target = { workspaceId, userId, projectId: project.projectId, hoursPerDay: edited ? 2 : 1,
                note: prefix + "assignment-" + role.replace("_", "-") };
            if (method === "createRecurring") {
                project.targets.set(role, target);
                continue;
            }
            const result = await owner("scheduling.createRecurring", form(target), "assignment-seed");
            if (last().status !== 201) throw new Error("unconfirmed_schedule_seed");
            project.targets.set(role, created(result, target));
            await checkWindow();
        }
    }

    function confirmEdit(value, target) {
        if (!Array.isArray(value) || value.length !== 1) throw new Error("ambiguous_schedule_edit");
        confirmDraft(value[0], target);
    }

    async function measure(method, project) {
        await checkProject(project);
        for (const [role, target] of project.targets) {
            const assignmentId = target.id;
            if (enabled || !disabledProfile || target.userId !== actors.get(role) ||
                (method !== "createRecurring" && assignments.get(assignmentId) !== target)) {
                throw new Error("unverified_schedule_target");
            }
            const entity = { subject: "self", visibility: "public", archived: false,
                managed: role === "owner", published: false, recurring: false };
            const input = {
                createRecurring: form(target),
                updateRecurring: { assignmentId, ...draft, ...one, hoursPerDay: 2, note: target.note },
                copy: { assignmentId, ...one, userId: target.userId },
                changeRecurringPeriod: { assignmentId, repeat: false, weeks: 1 },
                deleteRecurring: { assignmentId, ...one },
            }[method];
            const result = await dispatch(ctx, role, "scheduling." + method, input, entity);
            const row = last();
            if (row.settings !== disabledProfile) throw new Error("unexpected_schedule_profile");
            probes.push(row);
            if (ok(row)) {
                if (method === "createRecurring" || method === "copy") created(result, target);
                else if (method === "deleteRecurring") {
                    if (row.status !== 204) confirmEdit(result, target);
                    assignments.delete(assignmentId);
                } else {
                    if (method === "updateRecurring") target.hoursPerDay = 2;
                    confirmEdit(result, target);
                }
            }
            if (readable) await checkWindow();
        }
    }

    // A refusal to list is never an empty window. Even a successful but
    // filtered list could conceal assignments, so first require every seeded
    // June draft. The normal publish guard independently requires its padded
    // July window to be empty immediately before and after each silent call.
    async function publishIfReadable() {
        if (!readable) return;
        const section = createAssignmentProbe({ publish: true });
        const observed = new Set();
        ctx.setGuard(section.beforeRequest);
        try {
            await section.execute({ ...ctx, last() {
                const row = last();
                if (row.case === "assignment-attempt") observed.add(row);
                return row;
            } }, actors);
        } finally {
            ctx.setGuard(undefined);
            for (const row of observed) row.case = "assignment-attempt";
        }
        if (observed.size !== actors.size || [...observed].some((r) => r.settings !== disabledProfile)) {
            throw new Error("unconfirmed_schedule_publish");
        }
        probes.push(...observed);
    }

    async function cleanup() {
        await noHooks();
        await checkWindow();
        for (const project of projects.values()) await checkProject(project);
        for (const [assignmentId, target] of assignments) {
            const deleted = await owner("scheduling.deleteRecurring", { assignmentId, ...one }, "assignment-cleanup");
            if (last().status !== 204) confirmEdit(deleted, target);
            assignments.delete(assignmentId);
            await checkWindow();
        }
        for (const project of projects.values()) {
            await checkProject(project);
            const { projectId, name } = project;
            const closed = await owner("projects.update", { projectId, name, isPublic: true, archived: true },
                "assignment-project-archive");
            if (closed?.id !== projectId || closed.workspaceId !== workspaceId || closed.archived !== true) {
                throw new Error("unconfirmed_schedule_archive");
            }
            await checkProject(project, true);
            await owner("projects.delete", { projectId }, "assignment-project-cleanup");
        }
        await checkWindow();
    }

    await noHooks();
    await checkWindow();
    try {
        for (const method of methods) await seed(method);
        await checkWindow();
        try {
            enabled = false;
            await transition(false);
            await noHooks();
            readable = await checkWindow(true);
            await publishIfReadable();
            for (const [method, project] of projects) await measure(method, project);
        } finally {
            await transition(true);
        }
    } finally {
        if (enabled && projects.size) await cleanup();
    }
    for (const row of probes) row.case = "probe";
    return { probes: probes.length, supported: probes.filter(ok).length, restricted: probes.filter((r) => r.status === 403).length,
        unmeasured: readable ? [] : ["scheduling.publish"] };
}
