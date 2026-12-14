// The web app's Force timer switch can reject even an owner's explicitly
// dated timer. Never rely on that operation to establish identity or set up
// the targets. Hold the elevation lock across both manual transitions.
import { createInterface } from "node:readline/promises";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual as equal } from "node:util";

import { operations } from "@apet97/clockify115-sdk/operations";

import { probeCore, readEntry, sameEntry } from "./capability-core.mjs";
import { switchedBatch } from "./capability-disabled.mjs";
import { probeDomains, verifiedActors } from "./capability-domains.mjs";
import { createProbe, differences, identifyAll } from "./capability-sweep.mjs";
import { checkedHookInventory } from "./elevation-hook-inventory.mjs";
import { confirmSettings, failRun, roleNames, runElevation } from "./elevation.mjs";

const id = (value) => typeof value === "string" && /^[0-9a-f]{24}$/.test(value);
const full = { subject: "self", approved: false, locked: false, project: true, visibility: "public",
    archived: false, task: true, taskStatus: "ACTIVE", tag: true };
const interval = { start: "2026-12-01T10:00:00.000Z", end: "2026-12-01T10:01:00.000Z" };
const projectless = { subject: "self", approved: false, locked: false, project: false };
const earlier = { start: "2026-11-17T10:00:00Z", end: "2026-11-17T10:01:00Z" };
const range = { dateRangeStart: "2026-12-01T00:00:00Z", dateRangeEnd: "2026-12-01T23:59:59.999Z" };
const subject = (role) => role === "owner" ? "member" : "owner";
const success = (row) => row.status >= 200 && row.status < 300;
const forced = "STOPWATCH_ONLY";
const standard = "DEFAULT";

export function timerOptions(args, tty) {
    const flags = ["--kiosk-off", "--managers-unchanged"];
    if (!tty || (!equal(args, flags) && !equal(args, [...flags, "--entries-only"]))) {
        throw new Error("confirm_timer_profile");
    }
    return { entriesOnly: args.length === 3 };
}

async function listeners(ctx) {
    ctx.mark("timer-hook-inventory");
    const hooks = await ctx.clients.owner.workspace(ctx.workspaceId).webhooks.list();
    ctx.last().response = null;
    if (checkedHookInventory(hooks, ctx.workspaceId).length) throw new Error("nonempty_hook_inventory");
}

async function settingsRead(ctx, mode, label) {
    const { workspace, workspaceId, clients, project } = ctx;
    ctx.mark(label);
    const current = await clients.owner.workspace(workspaceId).workspaces.get();
    const expected = { ...workspace, workspaceSettings: { ...workspace.workspaceSettings, timeTrackingMode: mode } };
    confirmSettings({ workspace: expected, project }, current);
    const row = ctx.last();
    if (row.role !== "owner" || row.status !== 200 || row.plan !== "TRIAL" ||
        row.operationId !== operations().get("workspaces.get").operationId ||
        !equal(ctx.observations().settings[row.settings], project(expected.workspaceSettings))) {
        throw new Error("unconfirmed_timer_profile");
    }
    return current;
}

export async function changeTimerMode(ctx, acknowledge, mode) {
    if (![standard, forced].includes(mode)) throw new Error("invalid_timer_transition");
    const message = "timeTrackingMode=" + mode;
    if (await acknowledge(message) !== message) throw new Error("timer_confirmation_required");
    try {
        return await settingsRead(ctx, mode, mode === forced ? "timer-enabled" : "timer-restored");
    } catch (error) {
        // A stale tab can redirect without saving. Offer one more manual
        // restore only if the API still shows the exact switched profile.
        const row = ctx.last();
        const expected = ctx.project({ ...ctx.workspace.workspaceSettings, timeTrackingMode: forced });
        if (mode !== standard || error.message !== "settings_changed" || row.status !== 200 || row.role !== "owner" ||
            row.plan !== "TRIAL" || row.response?.id !== ctx.project(ctx.workspaceId) ||
            !equal(ctx.observations().settings[row.settings], expected)) throw error;
        if (await acknowledge(message) !== message) throw new Error("timer_confirmation_required");
        return settingsRead(ctx, standard, "timer-restored");
    }
}

// Bind every call to the actor, route, expected wire body and exact list of
// IDs. Only a measured request can turn an HTTP refusal into an observation.
// Keep attempts out of the compiler until cleanup has been confirmed.
function dispatcher(ctx, attempts) {
    return async (role, action, args, marker, visible) => {
        const op = operations().get(action);
        const fields = { ...args, workspaceId: ctx.workspaceId };
        const path = op.path.replace(/\{(\w+)\}/g, (_, key) => {
            const value = fields[key];
            if (!id(value)) throw new Error("invalid_timer_target");
            delete fields[key];
            return value;
        });
        const url = new URL(op.server + path);
        const query = ["GET", "DELETE"].includes(op.method);
        if (query) {
            for (const [key, value] of Object.entries(fields)) {
                for (const item of [].concat(value)) url.searchParams.append(key, String(item));
            }
            url.searchParams.sort();
        }
        const expected = query || op.media !== "application/json" ? undefined : fields.body ?? fields;
        let sent = false, startOffsetMs;
        ctx.setGuard((wire) => {
            wire.url.searchParams.sort();
            if (sent || wire.role !== role || wire.op.name !== action || wire.op.method !== op.method ||
                wire.url.href !== url.href || !equal(wire.dataSent, expected)) throw new Error("unexpected_timer_request");
            // This is the age at the local SDK wire guard, before the shared
            // pacer. It makes no claim about server time or the UI's timer.
            if (action === "timeEntries.create" && marker.timerStart) {
                startOffsetMs = Date.now() - Date.parse(wire.dataSent.start);
                const offset = marker.timerStart === "current" ? 0 : 65000;
                if (!Number.isSafeInteger(startOffsetMs) || startOffsetMs < offset || startOffsetMs >= offset + 2000) {
                    throw new Error("stale_timer_start");
                }
            }
            sent = true;
        });
        try {
            const [resource, method] = action.split(".");
            const request = () => ctx.clients[role].workspace(ctx.workspaceId)[resource][method](args);
            const before = ctx.calls();
            const measured = typeof marker !== "string";
            if (!measured) ctx.mark(marker);
            const data = measured ? await ctx.probe(role, action, marker, request) : await request();
            const row = ctx.last();
            if (!sent || ctx.calls() !== before + 1 || row.operationId !== op.operationId || row.role !== role ||
                row.plan !== "TRIAL" || (!measured && !success(row))) throw new Error("unconfirmed_timer_dispatch");
            if (measured) {
                row.case = "timer-mode-attempt";
                if (startOffsetMs !== undefined) row.observed = { startOffsetMs };
                if (success(row) && visible && !visible(data)) {
                    row.case = "core-unconfirmed";
                    row.observed = "fixture-not-visible";
                }
                attempts.push(row);
            }
            return data;
        } finally {
            ctx.setGuard(undefined);
        }
    };
}

function fixtureStore(ctx) {
    const { probe, last, prefix, ids, users, workspaceId } = ctx;
    const issued = new Set([workspaceId, ...users.map((user) => user.id)]);
    const pending = new Map();
    const labels = prefix + "clock-";
    const owner = (action, body, name) => probe("owner", action, body, name);
    const projectName = labels + "project", taskName = labels + "task", tagName = labels + "tag";
    let projectId, taskId, tagId;

    function claim(record, expected) {
        if (last().status !== 201 || !id(record?.id) || issued.has(record.id) ||
            Object.keys(expected).some((key) => record[key] !== expected[key])) throw new Error("invalid_timer_receipt");
        issued.add(record.id);
        return record.id;
    }

    function matches(value, item, body = item.body) {
        return value?.id === item.id && sameEntry(value, body, workspaceId, item.userId) &&
            value.billable === false && !value.invoiced && !value.invoiceId && value.type === "REGULAR";
    }

    function keep(value, body, userId) {
        const key = claim(value, { workspaceId, userId, description: body.description });
        const item = { id: key, userId, body };
        if (!body.description.startsWith(labels) || !matches(value, item)) throw new Error("changed_timer_receipt");
        pending.set(key, item);
        return item;
    }

    // A mutating 2xx is insufficient without the exact target. Do not adopt
    // entries discovered by listing, including on a refused duplicate.
    async function inventory() {
        for (const userId of Object.values(ids)) {
            const expected = [...pending.values()].filter((item) => item.userId === userId);
            for (const delay of [0, 500, 1500, 3000]) {
                if (delay) await wait(delay);
                const rows = await owner("timeEntries.listForUser", { userId, description: labels, "page-size": 100 },
                    "timer-inventory");
                last().response = null;
                if (!Array.isArray(rows) || last().lastPage !== true ||
                    new Set(rows.map((v) => v.id)).size !== rows.length || rows.some((v) => !issued.has(v.id))) {
                    throw new Error("unexpected_timer_inventory");
                }
                if (rows.length === expected.length && expected.every((item) => matches(rows.find((v) => v.id === item.id), item))) {
                    last().response = ctx.project(rows);
                    break;
                }
                if (delay === 3000) throw new Error("incomplete_timer_inventory");
            }
        }
    }

    async function readback(item) {
        if (pending.get(item.id) !== item) throw new Error("unowned_timer_entry");
        for (const delay of [0, 500, 1500]) {
            if (delay) await wait(delay);
            try {
                const value = await owner("timeEntries.get", { timeEntryId: item.id }, "timer-entry-check");
                if (matches(value, item)) return value;
                if (value?.id !== item.id || value.userId !== item.userId || value.workspaceId !== workspaceId ||
                    !value.description?.startsWith(labels) || delay === 1500) throw new Error("changed_timer_entry");
            } catch (error) {
                if (![404, 400].includes(error.statusCode) || last().code !== 501 || delay === 1500) throw error;
            }
        }
    }

    async function checkProject(archived) {
        const project = await owner("projects.get", { projectId }, "timer-project-check");
        if (project?.id !== projectId || project.workspaceId !== workspaceId || project.name !== projectName ||
            project.public !== true || project.archived !== archived || project.billable !== false || project.template ||
            project.clientId || project.userGroupIds?.length || project.tasks?.some((task) => task.id !== taskId) ||
            !Array.isArray(project.memberships) || project.memberships.some((m) => m.userId !== ids.owner ||
                m.membershipStatus !== "ACTIVE" || (m.targetId && m.targetId !== projectId))) {
            throw new Error("changed_timer_project");
        }
    }

    async function create() {
        await inventory();
        const project = await owner("projects.create", { name: projectName, isPublic: true, billable: false }, "timer-project");
        projectId = claim(project, { workspaceId, name: projectName, public: true, archived: false, billable: false });
        await checkProject(false);
        const task = await owner("tasks.create", { projectId, name: taskName }, "timer-task");
        taskId = claim(task, { projectId, name: taskName, status: "ACTIVE" });
        const tag = await owner("tags.create", { name: tagName }, "timer-tag");
        tagId = claim(tag, { name: tagName, workspaceId, archived: false });
        return { projectId, taskId, tagIds: [tagId] };
    }

    async function cleanup() {
        await listeners(ctx);
        let failed = false;
        for (const item of pending.values()) {
            try {
                await readback(item);
                await owner("timeEntries.delete", { timeEntryId: item.id }, "timer-cleanup");
                if (last().status !== 204) throw new Error("incomplete_timer_delete");
                pending.delete(item.id);
            } catch (error) {
                if (![400, 404].includes(error.statusCode) && error.message !== "changed_timer_entry") throw error;
                failed = true;
            }
        }
        if (failed) throw new Error("incomplete_timer_cleanup");
        await inventory();
        if (tagId) {
            const tag = await owner("tags.get", { tagId }, "timer-tag-check");
            if (tag?.id !== tagId || tag.workspaceId !== workspaceId || tag.name !== tagName ||
                tag.archived !== false) throw new Error("changed_timer_tag");
            await owner("tags.delete", { tagId }, "timer-cleanup");
        }
        if (projectId) {
            await checkProject(false);
            if (taskId) {
                const task = await owner("tasks.get", { projectId, taskId }, "timer-task-check");
                if (task?.id !== taskId || task.name !== taskName || task.projectId !== projectId ||
                    task.status !== "ACTIVE") throw new Error("changed_timer_task");
            }
            await owner("projects.update", { projectId, name: projectName, isPublic: true, archived: true }, "timer-archive");
            await checkProject(true);
            await owner("projects.delete", { projectId }, "timer-cleanup");
        }
    }

    return { labels, matches, keep, readback, inventory, create, cleanup, removed: (item) => pending.delete(item.id) };
}

async function idle(ctx) {
    ctx.mark("timer-idle");
    const records = await ctx.clients.owner.workspace(ctx.workspaceId).timeEntries.listInProgress({ "page-size": 200 });
    ctx.last().response = null;
    if (!Array.isArray(records) || records.length || ctx.last().lastPage === false) throw new Error("active_timers");
    ctx.last().response = [];
}

async function timerStarts(ctx, store, links, baseline) {
    for (const role of roleNames) {
        const userId = ctx.ids[role];
        async function active() {
            const rows = await ctx.probe(role, "timeEntries.listForUser", { userId, "in-progress": true, "page-size": 2 },
                "timer-running-check");
            if (!Array.isArray(rows) || rows.length > 1 || ctx.last().lastPage !== true) throw new Error("ambiguous_timer");
            return rows[0];
        }
        for (const timerStart of ["backdated", "current"]) {
            if (await active()) throw new Error("active_timers");
            const start = Math.floor(Date.now() / 1000) * 1000 - (timerStart === "current" ? 0 : 65000);
            const body = { ...links, description: store.labels + role.replace("_", "-") + "-timer-" + timerStart,
                start: new Date(start).toISOString() };
            const value = await ctx.probe(role, "timeEntries.create", body, { ...full, mode: "timer", timerStart });
            if (!success(ctx.last())) {
                if (baseline || (await active())) throw new Error("unconfirmed_timer_start");
                continue;
            }
            const item = store.keep(value, body, userId);
            if (start + 1000 > Date.now()) await wait(start + 1000 - Date.now());
            if (!store.matches(await active(), item)) throw new Error("changed_running_timer");
            const end = new Date(Math.floor(Date.now() / 1000) * 1000).toISOString();
            const stopped = await ctx.probe(role, "timeEntries.updateForUser", { userId, end }, { ...full, running: true });
            if (success(ctx.last())) {
                item.body = { ...body, end };
                if (!store.matches(stopped, item)) throw new Error("unconfirmed_timer_stop");
            } else if (baseline) throw new Error("failed_timer_control");
            await store.readback(item);
        }
    }
}

// The read targets and duplicate source survive both phases. A successful
// edit or delete would change its own control, so give those operations
// separate, identically provisioned entries on the two sides of the switch.
async function seedControls(ctx, store, links) {
    const records = {};
    for (const role of roleNames) {
        const label = store.labels + role.replace("_", "-");
        const linked = { ...interval, ...links, billable: false };
        const tagged = { ...interval, tagIds: links.tagIds, billable: false };
        async function seed(name, fields = linked, actor = role) {
            const body = { ...fields, description: label + "-" + name };
            const value = await ctx.probe(actor, "timeEntries.create", body, "timer-entry-seed");
            return store.keep(value, body, ctx.ids[actor]);
        }
        const record = { label, read: await seed("read"), plain: await seed("plain", tagged), copy: await seed("copy"),
            legacyCopy: await seed("legacy-copy", earlier) };
        for (const mode of [standard, forced]) {
            record[mode] = {
                edit: await seed("edit"), other: await seed("other", linked, subject(role)), bulk: await seed("bulk"),
                remove: await seed("remove"), pair: [await seed("first"), await seed("second")],
                legacy: { edit: await seed("legacy-edit", earlier), bulk: await seed("legacy-bulk", earlier),
                    remove: await seed("legacy-remove", earlier) },
            };
        }
        records[role] = record;
    }
    await store.inventory();
    return records;
}

async function measureEntries(ctx, store, records, mode) {
    const { probe } = ctx;
    for (const role of roleNames) {
        await probe(role, "timeEntries.listInProgress", { "page-size": 5 }, {});
        for (const actor of [role, subject(role)]) {
            for (const entry of [records[actor].read, records[actor].plain]) {
                await readEntry(ctx, role, actor, { ...entry.body, id: entry.id, userId: entry.userId });
            }
        }
    }

    for (const role of roleNames) {
        await measureWrites(ctx, store, role, records[role], mode, full);
        await measureWrites(ctx, store, role, records[role], mode, projectless);
    }
    await store.inventory();
}

async function measureWrites(ctx, store, role, record, mode, state) {
    const { ids, probe, last } = ctx;
    const { label, read } = record;
    const targets = state.project ? record[mode] : record[mode].legacy;
    const copy = state.project ? record.copy : record.legacyCopy;
    const userId = ids[role];
    const own = state.project ? { ...full, description: true, kiosk: false } : state;
    const other = { ...full, subject: "other" };
    const input = (name) => state.project ? { ...read.body, description: label + "-" + name } :
        { ...earlier, description: label + "-legacy-" + name };
    const requireBaseline = () => {
        if (mode === standard && !success(last())) throw new Error("failed_timer_control");
    };
    for (const [method, target, name, entity] of [
        ["create", role, "manual", { ...state, mode: "manual" }],
        ["createForUser", role, "manual-self", own],
        ["createForUser", subject(role), "manual-other", other],
    ]) {
        if (target !== role && !state.project) continue;
        const body = input(name);
        const args = method === "create" ? body : { ...body, userId: ids[target] };
        const value = await probe(role, "timeEntries." + method, args, entity);
        if (target === role) requireBaseline();
        if (success(last())) store.keep(value, body, ids[target]);
    }
    for (const [item, entity, name] of [[targets.edit, own, "edited"], [targets.other, other, "edited-other"],
        [targets.bulk, state.project ? { ...own, tag: false } : own, "edited-bulk"]]) {
        if (entity === other && !state.project) continue;
        await store.readback(item);
        const body = { ...input(name), billable: false };
        const bulk = targets.bulk === item;
        if (bulk) delete body.tagIds;
        const value = bulk ? await probe(role, "timeEntries.startTimer", { userId, body: [{ id: item.id, ...body }] }, entity)
            : await probe(role, "timeEntries.update", { timeEntryId: item.id, ...body }, entity);
        if (item !== targets.other) requireBaseline();
        if (success(last())) {
            item.body = body;
            if ((bulk && (!Array.isArray(value) || value.length !== 1)) ||
                !store.matches(bulk ? value[0] : value, item)) throw new Error("changed_timer_edit");
        }
        await store.readback(item);
    }

    await store.readback(copy);
    const duplicate = await probe(role, "timeEntries.duplicate", { userId, timeEntryId: copy.id }, state);
    requireBaseline();
    if (success(last())) {
        const values = Array.isArray(duplicate) ? duplicate : [duplicate];
        if (values.length !== 1) throw new Error("unexpected_timer_copy");
        store.keep(values[0], copy.body, userId);
    }
    await store.readback(targets.remove);
    await probe(role, "timeEntries.delete", { timeEntryId: targets.remove.id }, state);
    requireBaseline();
    if (success(last())) {
        if (last().status !== 204) throw new Error("unconfirmed_timer_delete");
        store.removed(targets.remove);
    }
    if (!state.project) return;
    const timeEntryIds = targets.pair.map((item) => item.id);
    for (const item of targets.pair) await store.readback(item);
    await probe(role, "timeEntries.markInvoiced", { timeEntryIds, invoiced: false }, { ...full, invoiced: false });
    for (const item of targets.pair) await store.readback(item);
    const result = await probe(role, "timeEntries.deleteMany", { userId, "time-entry-ids": timeEntryIds }, full);
    requireBaseline();
    if (success(last())) {
        for (const item of targets.pair) store.removed(item);
        if (!Array.isArray(result) || result.some((v) => !timeEntryIds.includes(v?.id)) ||
            new Set(result.map((v) => v.id)).size !== result.length) throw new Error("changed_timer_batch");
    }
}

function promote(attempts) {
    for (const row of attempts) {
        if (row.case === "timer-mode-attempt") row.case = "probe";
    }
    return { tested: attempts.length, supported: attempts.filter((row) => row.case === "probe" && success(row)).length,
        restricted: attempts.filter((row) => row.status === 403).length };
}

async function runPanel(batch, acknowledge, entriesOnly) {
    const { workspace } = batch;
    const mode = workspace.workspaceSettings.timeTrackingMode;
    if (workspace.featureSubscriptionType !== "TRIAL" || mode !== standard || batch.kiosk !== false ||
        batch.explicitManagers) throw new Error("unexpected_timer_baseline");
    verifiedActors(batch);
    const attempts = [];
    const ctx = { ...batch, range, probe: dispatcher(batch, attempts) };
    const store = fixtureStore(ctx);
    await settingsRead(ctx, standard, "timer-baseline");
    await listeners(ctx);
    await idle(ctx);
    let restored = true;
    try {
        const links = await store.create();
        const records = acknowledge && await seedControls(ctx, store, links);
        if (records) await measureEntries(ctx, store, records, standard);
        await timerStarts(ctx, store, links, Boolean(acknowledge));
        await store.inventory();
        if (acknowledge) {
            await idle(ctx);
            await listeners(ctx);
            await settingsRead(ctx, standard, "timer-before");
            try {
                restored = false;
                const active = await changeTimerMode(ctx, acknowledge, forced);
                await listeners(ctx);
                await idle(ctx);
                await store.inventory();
                await measureEntries(ctx, store, records, forced);
                await timerStarts(ctx, store, links, false);
                await store.inventory();
                if (!entriesOnly) {
                    const other = switchedBatch(batch, active, "timeTrackingMode");
                    await probeCore(other, { timerCompanion: true });
                    await probeDomains(other, { readsOnly: true });
                }
                await settingsRead(ctx, forced, "timer-measured");
            } finally {
                batch.setGuard(undefined);
                await changeTimerMode(ctx, acknowledge, standard);
                restored = true;
            }
        }
    } finally {
        batch.setGuard(undefined);
        if (restored) {
            await settingsRead(ctx, standard, "timer-cleanup-settings");
            await store.cleanup();
            await idle(ctx);
            await settingsRead(ctx, standard, "timer-final");
        }
    }
    return promote(attempts);
}

// Reuse the two explicit timer shapes after the primary held-out sweep.
// No switch, identity setup or unverified operation enters this helper.
export async function probeTimerStarts(batch) {
    if (batch.observations().feature !== "capabilities-validation") throw new Error("expected_held_out_capture");
    return runPanel(batch, undefined, true);
}

export async function probeTimerMode(ctx, acknowledge, { entriesOnly = false } = {}) {
    const settings = ctx.project(ctx.workspace.workspaceSettings);
    if (typeof acknowledge !== "function" || ctx.observations().feature !== "capabilities" ||
        ctx.workspace.featureSubscriptionType !== "TRIAL" || settings.timeTrackingMode !== standard ||
        settings.kioskEnabled !== false || differences(settings).length || JSON.stringify(settings).includes('"redacted"')) {
        throw new Error("unexpected_timer_baseline");
    }
    ctx.last().observed = "ui-kiosk-off";
    await listeners(ctx);
    await idle(ctx);
    const owner = ctx.clients.owner.workspace(ctx.workspaceId);
    const actors = await identifyAll(ctx, owner);
    const batch = { ...ctx, ...actors, probe: createProbe(ctx), kiosk: false, teamManagerCreation: true,
        managerBillableEdit: true, managerEntryVisibility: "all" };
    const result = await runPanel(batch, acknowledge, entriesOnly);
    const { validateSweep } = await import("./capability-validation.mjs");
    const data = ctx.observations();
    for (const role of roleNames) {
        for (const mode of [standard, forced]) {
            const measured = data.rows.filter((row) => data.settings[row.settings]?.timeTrackingMode === mode &&
                row.role === role && row.case === "probe");
            for (const project of [false, true]) {
                if (!measured.some((row) => row.operationId === operations().get("timeEntries.get").operationId &&
                    row.entity?.subject === "self" && row.entity.project === project)) throw new Error("missing_timer_read");
            }
            for (const option of ["backdated", "current"]) {
                const starts = measured.filter((row) => row.entity?.timerStart === option);
                if (starts.length !== 1 || !Number.isSafeInteger(starts[0].observed?.startOffsetMs)) {
                    throw new Error("missing_timer_start");
                }
            }
        }
    }
    return { ...result, training: validateSweep(data, false) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const tty = createInterface({ input: process.stdin, output: process.stdout });
    try {
        const options = timerOptions(process.argv.slice(2), process.stdin.isTTY);
        const acknowledge = (message) =>
            tty.question("After changing only " + message + " in the sandbox, enter " + message + "\n");
        let guard;
        await runElevation("capabilities", "sweep-targets-timer-mode", async (ctx) => {
            const result = await probeTimerMode({ ...ctx, setGuard(value) { guard = value; } }, acknowledge, options);
            console.info("Timer mode controls", result);
        }, { beforeRequest(wire) {
            if (wire.dataSent?.notifyUsers === true || wire.dataSent?.sendEmail === true) throw new Error("notification_forbidden");
            guard?.(wire);
        } });
    } catch (error) {
        failRun(error);
    } finally {
        tty.close();
    }
}
