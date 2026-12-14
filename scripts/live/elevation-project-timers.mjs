// Project-linked counterpart to elevation-time.mjs. No role edits, assignments or invitations.
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { operations } from "@apet97/clockify115-sdk/operations";
import { entryLacks, refusedEntryFields, requiredEntryFields, runningEntryOf } from "@apet97/clockify115-sdk/timer";

import { referenceSection } from "./capability-reference.mjs";
import { confirmSettings, failRun, roleNames, runElevation } from "./elevation.mjs";
import { identify } from "./elevation-entities.mjs";

const id = (value) => typeof value === "string" && /^[a-f0-9]{24}$/.test(value);
const empty = (values) => Array.isArray(values) && values.length === 0;
const manual = { start: "2026-12-03T10:00:00Z", end: "2026-12-03T10:01:00Z" };
const instant = (offset = 0) => new Date(Math.floor(Date.now() / 1000) * 1000 + offset).toISOString();
const supplementalEntries = new Set(["timeEntries.get", "timeEntries.create", "timeEntries.createForUser", "timeEntries.listForUser",
    "timeEntries.update", "timeEntries.startTimer", "timeEntries.updateForUser", "timeEntries.duplicate", "timeEntries.delete"]);

// A PATCH addresses a user, not an entry. Only the exact one-shot request following
// a successful current-timer check may reach the guarded workspace transport.
export function createProjectTimerProbe(verify = false) {
    let pending;
    function beforeRequest({ role, op, url, dataSent }) {
        const expected = pending;
        pending = undefined;
        if (!expected && role === "owner" && op.name === "workspaces.get" && op.method === "GET" &&
            !url.search && dataSent === undefined) return;
        url.searchParams.sort();
        if (!expected || role !== expected.role || op.name !== expected.name || op.method !== expected.method ||
            url.href !== expected.url || !isDeepStrictEqual(dataSent, expected.body)) throw new Error("unexpected_timer_request");
    }
    async function execute(ctx, supplement) {
        if (supplement && referenceSection(ctx) !== "entries" && ctx.observations?.().feature !== "capabilities-validation") {
            throw new Error("expected_held_out_capture");
        }
        async function send(role, name, request = {}) {
            const op = operations().get(name);
            if (pending || !roleNames.includes(role) || !op?.path.startsWith("/workspaces/{workspaceId}")) {
                throw new Error("invalid_timer_operation");
            }
            const fields = { ...request, workspaceId: ctx.workspaceId };
            const path = op.path.replace(/\{(\w+)\}/g, (_, key) => {
                const value = fields[key];
                if (!id(value)) throw new Error("invalid_timer_target");
                delete fields[key];
                return value;
            });
            const url = new URL(op.server + path);
            // The duplicate POST has path and query inputs only.
            const query = !Object.hasOwn(op.input.properties, "body");
            if (query) for (const [key, value] of Object.entries(fields)) url.searchParams.set(key, String(value));
            url.searchParams.sort();
            const body = name === "timeEntries.startTimer" ? fields.body : fields;
            pending = { role, name, method: op.method, url: url.href, body: query ? undefined : structuredClone(body) };
            const [resource, method] = name.split(".");
            try {
                const result = await ctx.clients[role].workspace(ctx.workspaceId)[resource][method](request);
                if (pending) throw new Error("missing_timer_wire_check");
                return result;
            } finally {
                pending = undefined;
            }
        }
        return await probe(ctx, send, verify, supplement);
    }
    return { execute, beforeRequest };
}

async function probe(ctx, send, verify, supplement) {
    const { workspaceId, workspace, prefix, clients, mark, calls, last } = ctx;
    const settings = workspace.workspaceSettings;
    if (!id(workspaceId) || workspace.id !== workspaceId || !/^zz-sdk-test-\d{17}-$/.test(prefix) ||
        settings.lockTimeEntries !== null || settings.automaticLock !== null ||
        ["forceProjects", "forceTasks", "forceTags", "forceDescription"].some((key) =>
            supplement ? typeof settings[key] !== "boolean" : settings[key] !== false)) {
        throw new Error("unlocked_optional_fields_required");
    }
    const owner = (name, input) => send("owner", name, input);
    const observations = [];
    const counts = { supported: 0, restricted: 0, unknown: 0, mismatches: 0, skipped: 0 };
    async function noListeners() {
        mark("timer-listeners");
        const hooks = await owner("webhooks.list");
        if (hooks?.workspaceWebhookCount !== 0 || !empty(hooks.webhooks)) throw new Error("unexpected_timer_listener");
    }
    await noListeners();
    mark("timer-baseline");
    const initial = await owner("timeEntries.listInProgress", { "page-size": 1 });
    if (!empty(initial) || last().lastPage !== true) throw new Error("timer_baseline_not_empty");

    // Route the existing role check through the same one-use wire guard.
    const scoped = (role) => ({
        users: { list: (input) => send(role, "users.list", input) },
        timeEntries: {
            create: (input) => send(role, "timeEntries.create", input),
            delete: (input) => send(role, "timeEntries.delete", input),
        },
    });
    const identities = Object.fromEntries(roleNames.map((role) => [role, { workspace: () => scoped(role) }]));
    const actors = supplement?.actors ?? await identify({ ...ctx, clients: identities }, scoped("owner"));
    const issued = new Set([workspaceId, ...actors.values()]);
    const name = prefix + "timer-project", taskName = prefix + "timer-task", tagName = prefix + "timer-tag";
    let projectId, taskId, tagId;
    function claim(row, expectedName, parent) {
        if (last().status !== 201 || !id(row?.id) || issued.has(row.id) || row.name !== expectedName ||
            (parent ? row.projectId !== parent : row.workspaceId !== workspaceId)) throw new Error("unverified_timer_fixture");
        issued.add(row.id);
        return row.id;
    }
    async function absent() {
        mark("timer-absence");
        for (const [action, label] of [["projects.list", name], ["tags.list", tagName]]) {
            for (const archived of [false, true]) {
                const rows = await owner(action, { name: label, archived, "page-size": 1 });
                if (!empty(rows) || last().lastPage === false) throw new Error("timer_fixture_present");
            }
        }
    }
    // Only the first owner GET of each newly issued fixture can be
    // delayed. Nothing here retries a timer measurement or a mutation.
    const checked = new Set();
    async function ownerLink(action, ref) {
        if (checked.has(action)) return owner(action, ref);
        checked.add(action);
        for (const delay of [500, 1500, 3000]) {
            try {
                return await owner(action, ref);
            } catch (error) {
                if (![400, 404].includes(error?.statusCode) || last().code !== 501) throw error;
                await wait(delay);
            }
        }
        return owner(action, ref);
    }
    async function checkLinks(confirmMinute = false) {
        mark("timer-links");
        const project = await ownerLink("projects.get", { projectId });
        if (project?.id !== projectId || project.name !== name || project.workspaceId !== workspaceId ||
            project.public !== true || project.archived !== false || project.template || project.clientId || project.userGroupIds?.length ||
            !Array.isArray(project.memberships) || project.memberships.some((m) =>
                m.userId !== actors.get("owner") || m.membershipStatus !== "ACTIVE" || (m.targetId && m.targetId !== projectId))) {
            throw new Error("unexpected_timer_project");
        }
        // A just-deleted completed minute can still appear in the project
        // total. Check absence for all four actors and all running timers
        // before a single fresh read. It must confirm a zero duration.
        if (confirmMinute && project.duration === "PT1M") {
            await noEntries();
            await wait(500);
            return checkLinks();
        }
        if (project.duration !== "PT0S") throw new Error("unexpected_timer_project");
        if (taskId) {
            const task = await ownerLink("tasks.get", { projectId, taskId });
            if (task?.id !== taskId || task.projectId !== projectId || task.name !== taskName || task.status !== "ACTIVE" ||
                task.assigneeIds?.length || task.userGroupIds?.length || task.duration !== "PT0S") throw new Error("unexpected_timer_task");
        }
        if (tagId) {
            const tag = await ownerLink("tags.get", { tagId });
            if (tag?.id !== tagId || tag.workspaceId !== workspaceId || tag.name !== tagName || tag.archived !== false) {
                throw new Error("unexpected_timer_tag");
            }
        }
    }
    async function current(role) {
        const userId = actors.get(role);
        mark("timer-check");
        const rows = await send(role, "timeEntries.listForUser", { userId, "in-progress": true, "page-size": 2 });
        if (!Array.isArray(rows) || last().lastPage !== true || rows.length > 1) throw new Error("incomplete_timer_check");
        if (!rows.length) return null;
        const running = runningEntryOf(rows, userId);
        if (!id(running?.id) || running.workspaceId !== workspaceId) throw new Error("invalid_running_entry");
        return running;
    }
    async function measure(role, action, entity, request, active) {
        const predicted = verify && clients[role].workspace(workspaceId).can(action, {
            role, settings, plan: workspace.featureSubscriptionType, entity,
        });
        mark("project-timer-attempt", { entity });
        const before = calls();
        let data, refused;
        try { data = await send(role, action, request); }
        catch (error) {
            if (![400, 403, 404, 409, 422].includes(error?.statusCode)) throw error;
            refused = error.statusCode;
            if (supplement) {
                const [field, ...rest] = refusedEntryFields(error);
                if (field && !rest.length && entryLacks(requiredEntryFields(settings), active ?? request).includes(field)) {
                    last().observed = field === "project" ? "required-field" : "required-" + field;
                }
            }
        }
        const row = last();
        if (calls() !== before + 1 || row.role !== role || row.operationId !== operations().get(action).operationId ||
            row.status !== (refused ?? (action === "timeEntries.create" ? 201 : 200))) throw new Error("timer_operation_mismatch");
        const status = !refused ? "supported" : refused === 403 ? "restricted" : "unknown";
        observations.push({ row, predicted, status });
        if (!refused && !data) throw new Error("empty_timer_receipt");
        return data;
    }

    async function sample(role, task, tag, running) {
        const userId = actors.get(role);
        const suffix = role.replace("_", "-") + "-" + Number(task) + Number(tag) + (running ? "-timer" : "-manual");
        const description = prefix + suffix;
        const entity = {
            subject: "self", approved: false, locked: false, project: true, visibility: "public", archived: false,
            ...(task && { task: true, taskStatus: "ACTIVE" }), ...(tag && { tag: true }),
        };
        // Both the timer POST and the PATCH act on the caller's current timer.
        // Do not proceed if it is busy, ambiguous, changed or no longer ours.
        if (await current(role) !== null) {
            counts.skipped++;
            return false;
        }
        const body = {
            projectId, description, ...(task && { taskId }), ...(tag && { tagIds: [tagId] }),
            ...(running ? { start: instant(-65000) } : manual),
        };
        let timeEntryId, completed = false;
        function confirm(entry, end) {
            if (!id(entry?.id) || (timeEntryId && entry.id !== timeEntryId) || entry.workspaceId !== workspaceId ||
                entry.userId !== userId || entry.description !== description || entry.projectId !== projectId ||
                (entry.taskId ?? null) !== (body.taskId ?? null) || !isDeepStrictEqual(entry.tagIds ?? [], body.tagIds ?? []) ||
                entry.isLocked !== false || entry.approvalRequestId || Date.parse(entry.timeInterval?.start) !== Date.parse(body.start) ||
                (end ? Date.parse(entry.timeInterval.end) !== Date.parse(end) : entry.timeInterval.end !== null)) {
                throw new Error("unconfirmed_project_timer");
            }
        }
        try {
            const entry = await measure(role, "timeEntries.create", { ...entity, mode: running ? "timer" : "manual" }, body);
            if (!entry) {
                completed = true;
                return true;
            }
            confirm(entry, body.end);
            if (issued.has(entry.id)) throw new Error("duplicate_timer_id");
            issued.add(entry.id);
            timeEntryId = entry.id;
            if (running) {
                const active = await current(role);
                confirm(active);
                const end = instant();
                const stopped = await measure(role, "timeEntries.updateForUser", { ...entity, running: true }, { userId, end }, body);
                if (stopped) confirm(stopped, end);
            }
            completed = true;
            return true;
        } finally {
            // Cleanup never PATCHes a user, even when stopping failed or the active timer was replaced.
            // Recover a lost POST only by one full match in the fresh project. Never replay it.
            if (!completed) {
                mark("timer-recovery");
                const found = await owner("timeEntries.listForUser", { userId, project: projectId, description, "page-size": 2 });
                if (!Array.isArray(found) || found.length > 1 || last().lastPage === false) throw new Error("ambiguous_timer_cleanup");
                if (found.length) {
                    confirm(found[0], running ? found[0].timeInterval?.end : body.end);
                    if (!timeEntryId && issued.has(found[0].id)) throw new Error("reused_timer_id");
                    timeEntryId = found[0].id;
                } else timeEntryId = undefined;
            }
            if (timeEntryId) {
                mark("timer-cleanup");
                await owner("timeEntries.delete", { timeEntryId });
            }
        }
    }

    async function noEntries() {
        mark("timer-absence");
        for (const userId of actors.values()) {
            const entries = await owner("timeEntries.listForUser", { userId, description: prefix, "page-size": 2 });
            if (!empty(entries) || last().lastPage === false) throw new Error("timer_entries_remain");
        }
        // A newly running entry can have no elapsed duration on the project yet.
        // Preserve all fixtures if another caller started using one during this run.
        const active = await owner("timeEntries.listInProgress", { "page-size": 200 });
        if (!Array.isArray(active) || last().lastPage !== true || active.some((e) => e?.projectId === projectId ||
            (taskId && e?.taskId === taskId) || (tagId && e?.tagIds?.includes(tagId)))) throw new Error("timer_fixture_in_use");
    }
    await absent();
    mark("setup");
    projectId = claim(await owner("projects.create", { name, isPublic: true, billable: false }), name);
    try {
        await checkLinks();
        mark("setup");
        taskId = claim(await owner("tasks.create", { projectId, name: taskName, status: "ACTIVE" }), taskName, projectId);
        tagId = claim(await owner("tags.create", { name: tagName }), tagName);
        if (supplement) {
            await checkLinks();
            await supplement.entries((role, name, input) => {
                if (!supplementalEntries.has(name)) throw new Error("invalid_validation_operation");
                return send(role, name, input);
            }, projectId);
        }
        for (const role of roleNames) {
            await noListeners();
            await checkLinks(supplement && role === "owner");
            for (const [task, tag] of [[false, false], [true, false], [false, true], [true, true]]) {
                // The sweep already measured fully linked timers. Its
                // required-field panel covers the completed POST variants.
                if (supplement && task && tag) continue;
                if (!await sample(role, task, tag, true)) break;
                if (tag && !supplement && !await sample(role, task, tag, false)) break;
            }
            // A task total can still include the just-deleted timer after
            // the project has reached zero. Keep both zero checks intact.
            if (supplement) await wait(2000);
        }
    } finally {
        await noListeners();
        await noEntries();
        await checkLinks();
        mark("timer-cleanup");
        if (taskId) {
            const done = await owner("tasks.update", { projectId, taskId, name: taskName, status: "DONE" });
            if (done?.id !== taskId || done.projectId !== projectId || done.name !== taskName || done.status !== "DONE" ||
                done.assigneeIds?.length || done.userGroupIds?.length) throw new Error("timer_task_changed");
            await owner("tasks.delete", { projectId, taskId });
        }
        for (const active of [false, true]) {
            const list = await owner("tasks.list", { projectId, "is-active": active, "page-size": 1 });
            if (!empty(list) || last().lastPage === false) throw new Error("timer_tasks_remain");
        }
        if (tagId) await owner("tags.delete", { tagId });
        const archived = await owner("projects.update", { projectId, name, archived: true, isPublic: true });
        if (archived?.id !== projectId || archived.name !== name || archived.workspaceId !== workspaceId ||
            archived.archived !== true) throw new Error("timer_archive_unconfirmed");
        await owner("projects.delete", { projectId });
        await absent();
    }
    mark("timer-settings");
    confirmSettings(ctx, await owner("workspaces.get"));
    for (const { row, predicted, status } of observations) {
        if (status !== "unknown" || supplement) row.case = verify ? "project-timer-verified" : "probe";
        counts[status]++;
        if (verify && predicted.status !== status) counts.mismatches++;
    }
    if (supplement && counts.skipped) throw new Error("incomplete_validation_timers");
    if (counts.mismatches) throw new Error("project_timer_predictions_changed");
    return counts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const flags = process.argv.slice(2);
    if (flags.some((flag) => flag !== "--verify")) failRun(new Error("invalid_timer_flags"));
    else {
        const verify = flags.includes("--verify");
        const { beforeRequest, execute } = createProjectTimerProbe(verify);
        await runElevation(verify ? "capabilities-validation" : "capabilities", "project-timers", async (ctx) => {
            console.info("Project timer observations", await execute(ctx));
        }, { beforeRequest }).catch(failRun);
    }
}
