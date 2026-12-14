// Select the corresponding settings in the sandbox UI before running. This script never changes
// settings. It checks them before the first write and again before the observations are compiled.
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { operations } from "@apet97/clockify115-sdk/operations";
import { entryLacks, refusedEntryFields, requiredEntryFields } from "@apet97/clockify115-sdk/timer";

import { confirmSettings, failRun, roleNames, runElevation } from "./elevation.mjs";
import { checkedHookInventory } from "./elevation-hook-inventory.mjs";

const modes = {
    baseline: [], locked: [], automatic: [],
    project: ["project"], task: ["task"], tag: ["tag"], description: ["description"],
    "project-task": ["project", "task"], "tag-description": ["tag", "description"],
    "project-tag": ["project", "tag"], "project-description": ["project", "description"],
    "project-tag-description": ["project", "tag", "description"],
    "project-task-tag": ["project", "task", "tag"], "project-task-description": ["project", "task", "description"],
    all: ["project", "task", "tag", "description"],
};
const switches = ["forceProjects", "forceTasks", "forceTags", "forceDescription"];
const assigned = { owner: "WORKSPACE_OWN", project_manager: "PROJECT_MANAGER", team_manager: "TEAM_MANAGER" };
const isId = (value) => typeof value === "string" && /^[a-f0-9]{24}$/.test(value);
const operationId = operations().get("timeEntries.create").operationId;

function checkProfile(mode, settings, row) {
    if (!Object.hasOwn(modes, mode) || switches.some((key) => typeof settings[key] !== "boolean") ||
        !isDeepStrictEqual(requiredEntryFields(settings), modes[mode])) throw new Error("unexpected_required_fields");

    const { lockTimeEntries, automaticLock } = settings;
    const explicit = typeof lockTimeEntries === "string" && /(?:Z|[+-]\d\d:\d\d)$/i.test(lockTimeEntries)
        && Number.isFinite(Date.parse(lockTimeEntries));
    if (mode === "automatic") {
        const projected = row.response?.workspaceSettings;
        if (!automaticLock || !explicit || !isDeepStrictEqual(projected?.automaticLock, automaticLock) ||
            projected?.lockTimeEntries !== lockTimeEntries) {
            row.observed = !automaticLock ? "automatic-not-visible" : !explicit
                ? "automatic-no-explicit-cutoff" : "automatic-incomplete-projection";
            if (automaticLock && explicit) {
                const unknownKeys = Object.keys(automaticLock).filter((key) =>
                    /^[a-zA-Z]{1,28}$/.test(key) && !Object.hasOwn(projected?.automaticLock ?? {}, key));
                console.info("Omitted automatic lock properties", unknownKeys);
            }
            return undefined;
        }
    } else if (automaticLock !== null || (mode === "locked" ? !explicit : lockTimeEntries !== null)) {
        throw new Error("unexpected_lock_profile");
    }
    return explicit ? Date.parse(lockTimeEntries) : null;
}

function samples(mode, cutoff) {
    const standard = { project: true, task: true, tag: false, description: true };
    if (cutoff !== null) {
        // Fresh positive control first. Keep each interval entirely on one side of the instant.
        return [2, -2, 0].flatMap((minutes) => [true, false].map((task) =>
            ({ ...standard, task, start: cutoff + minutes * 60000 })));
    }
    const start = Date.parse("2026-11-17T10:05:00Z");
    if (mode === "baseline") {
        return [true, false].flatMap((task) => [false, true].flatMap((tag) =>
            [true, false].map((description) => ({ ...standard, task, tag, description, start }))));
    }
    const required = modes[mode];
    const complete = { ...standard, task: required.includes("task"), tag: required.includes("tag"), start };
    const cases = [complete, ...required.map((field) => ({ ...complete, [field]: false }))];
    if (required.includes("task")) cases.push({ ...complete, project: false, task: false });
    else cases.push({ ...complete, task: true });
    if (!required.includes("task") && !required.includes("project")) {
        cases.push(...cases.filter((example) => !example.task).map((example) => ({ ...example, project: false })));
    }
    return cases;
}

function entityFor(sample, settings, cutoff) {
    return {
        subject: "self", approved: false, locked: cutoff !== null && sample.start < cutoff,
        project: sample.project, ...(sample.project && { archived: false }),
        ...((settings.forceTasks || sample.task) && { task: sample.task }),
        ...(sample.task && { taskStatus: "ACTIVE" }),
        ...((settings.forceTags || settings.forceDescription) && { kiosk: false }),
        ...((settings.forceTags || sample.tag) && { tag: sample.tag }),
        ...((settings.forceDescription || !sample.description) && { description: sample.description }),
    };
}

function refusal(row, error, body, settings) {
    if (row.status === 403 && row.code === 1003 && row.entity?.locked === true) return "locked";
    // Code 501 alone cannot identify a field. Never call a supplied field missing.
    const fields = refusedEntryFields(error);
    if (fields.length !== 1 || !entryLacks(requiredEntryFields(settings), body).includes(fields[0])) return undefined;
    return fields[0] === "project" ? "required-field" : "required-" + fields[0];
}

// A successful manual POST can precede owner visibility, even after a
// pause. Only retry reads of this exact ID. A blank description can come
// back as either null or an empty string.
async function confirmCleanup({ mark, last }, owner, entry) {
    for (const delay of [0, 500, 1500, 4000]) {
        if (delay) await wait(delay);
        mark("field-cleanup-readback");
        let saved;
        try {
            saved = await owner.timeEntries.get({ timeEntryId: entry.id });
        } catch (error) {
            if (delay < 4000 && (error?.statusCode === 404 || (error?.statusCode === 400 && last().code === 501))) continue;
            throw error;
        }
        if (saved?.id !== entry.id || saved.userId !== entry.userId || saved.workspaceId !== entry.workspaceId ||
            (saved.description ?? "") !== (entry.description ?? "") || (saved.projectId ?? null) !== (entry.projectId ?? null) ||
            (saved.taskId ?? null) !== (entry.taskId ?? null) || !isDeepStrictEqual(saved.tagIds ?? [], entry.tagIds ?? []) ||
            saved.approvalRequestId || saved.billable !== entry.billable || saved.isLocked !== entry.isLocked ||
            Date.parse(saved.timeInterval?.start) !== Date.parse(entry.timeInterval?.start) ||
            Date.parse(saved.timeInterval?.end) !== Date.parse(entry.timeInterval?.end)) throw new Error("changed_cleanup_entry");
        return;
    }
}

export async function probeRequired(context, mode, { kioskOff = false, supplement = false } = {}) {
    const { clients, workspaceId, workspace, prefix, mark, last } = context;
    if (supplement && context.observations?.().feature !== "capabilities-validation") throw new Error("expected_held_out_capture");
    const settings = workspace.workspaceSettings;
    const cutoff = checkProfile(mode, settings, last());
    if (Boolean(settings.forceTags || settings.forceDescription) !== kioskOff) throw new Error("unexpected_kiosk_control");
    if (kioskOff) last().observed = "ui-kiosk-off";
    if (cutoff === undefined) {
        console.info({ explicitCutoff: false, probes: 0 });
        return;
    }
    const cases = samples(mode, cutoff);
    const owner = clients.owner.workspace(workspaceId);
    const observations = [];
    const actors = new Set();
    const created = new Set();
    let project;
    let tag;
    try {
        mark("field-roster");
        const users = await owner.users.list({ "include-roles": true, "page-size": 200 });
        mark("setup");
        const name = prefix + "fields";
        project = await owner.projects.create({ name, isPublic: true });
        if (!isId(project?.id) || project.workspaceId !== workspaceId || project.name !== name ||
            project.archived !== false || project.public !== true) throw new Error("unexpected_project");
        const task = await owner.tasks.create({ projectId: project.id, name: name + "-task" });
        if (!isId(task?.id) || task.projectId !== project.id || task.status !== "ACTIVE") throw new Error("unexpected_task");
        if (cases.some((item) => item.tag)) {
            tag = await owner.tags.create({ name });
            if (!isId(tag?.id) || tag.workspaceId !== workspaceId || tag.name !== name || tag.archived !== false) {
                throw new Error("unexpected_tag");
            }
        }
        for (const role of roleNames) {
            const ws = clients[role].workspace(workspaceId);
            let actor;
            for (const sample of cases) {
                const body = {
                    start: new Date(sample.start).toISOString(), end: new Date(sample.start + 60000).toISOString(),
                    ...(sample.description && { description: name + "-" + observations.length }),
                    ...(sample.project && { projectId: project.id }), ...(sample.task && { taskId: task.id }),
                    ...(sample.tag && { tagIds: [tag.id] }),
                };
                mark("field-attempt", { entity: entityFor(sample, settings, cutoff) });
                let entry;
                try {
                    entry = await ws.timeEntries.create(body);
                } catch (error) {
                    if (![400, 403, 404, 409, 422].includes(error?.statusCode)) throw error;
                    const observed = refusal(last(), error, body, settings);
                    if (observed) last().observed = observed;
                }
                const row = last();
                if (row.operationId !== operationId || row.role !== role) throw new Error("operation_mismatch");
                if (entry) {
                    const interval = Date.parse(entry.timeInterval?.start) === sample.start &&
                        Date.parse(entry.timeInterval?.end) === sample.start + 60000;
                    // Only remove a verified synthetic entry. The deliberately blank,
                    // projectless control must match the previously confirmed actor and interval.
                    const ours = sample.description ? entry.description === body.description :
                        interval && ((sample.project && entry.projectId === project.id) ||
                            (sample.tag && entry.tagIds?.includes(tag.id)) || (actor && actor === entry.userId));
                    if (!isId(entry.id) || entry.workspaceId !== workspaceId || created.has(entry.id) || !ours) {
                        throw new Error("unverified_entry");
                    }
                    created.add(entry.id);
                    try {
                        if (!actor) {
                            const user = users.find((u) => u.id === entry.userId);
                            const roles = user?.roles?.map((r) => r.role);
                            if (!isId(user?.id) || actors.has(user.id) || !roles ||
                                (role === "member" ? roles.length !== 0 : !roles.includes(assigned[role]))) {
                                throw new Error("incorrect_role_assignment");
                            }
                            actors.add(user.id);
                            actor = user.id;
                        }
                        if (entry.userId !== actor || entry.approvalRequestId || !interval ||
                            (sample.project && entry.projectId !== project.id) || (sample.task && entry.taskId !== task.id) ||
                            (sample.tag && !entry.tagIds?.includes(tag.id))) throw new Error("unexpected_entry_state");
                    } finally {
                        if (supplement) await confirmCleanup(context, owner, entry);
                        mark("cleanup");
                        await owner.timeEntries.delete({ timeEntryId: entry.id });
                    }
                }
                if (!actor) throw new Error("positive_control_failed");
                observations.push(row);
            }
        }
        // An automatic cutoff may roll during a run. Retain the cassette, but never promote stale rows.
        mark("field-settings-check");
        const after = await owner.workspaces.get();
        confirmSettings(context, after);
        if (checkProfile(mode, after.workspaceSettings, last()) !== cutoff ||
            !isDeepStrictEqual(after.workspaceSettings.automaticLock, settings.automaticLock) ||
            after.workspaceSettings.lockTimeZone !== settings.lockTimeZone) throw new Error("settings_changed");
    } finally {
        mark("cleanup");
        try {
            if (isId(tag?.id) && tag.workspaceId === workspaceId && tag.name === prefix + "fields") {
                await owner.tags.delete({ tagId: tag.id });
            }
        } finally {
            if (isId(project?.id) && project.workspaceId === workspaceId && project.name === prefix + "fields") {
                await owner.projects.update({ projectId: project.id, name: project.name, archived: true });
                await owner.projects.delete({ projectId: project.id });
            }
        }
    }
    for (const row of observations) {
        if (supplement) {
            // The independent held-out scorer consumes the SDK's public
            // entity shape. Do not pass a validation run to the compiler.
            row.entity = { ...row.entity, mode: "manual", ...(row.entity.project && { visibility: "public" }) };
            row.case = "probe";
        } else row.case = "settings-probe";
    }
    console.info({
        probes: observations.length, accepted: observations.filter((row) => row.status === 201).length,
        named: observations.filter((row) => row.observed).length,
    });
}

// The standalone panel also needs the complete current workspace response.
// The other callers already guard their own listener inventory.
export async function recordRequired(ctx, mode, kioskOff) {
    const { workspace, workspaceId, clients, mark, last } = ctx;
    if (kioskOff) {
        if (workspace.workspaceSettings.kioskEnabled !== false) throw new Error("unexpected_kiosk_control");
        last().observed = "ui-kiosk-off";
    }
    const owner = clients.owner.workspace(workspaceId);
    mark("field-hook-inventory");
    if (checkedHookInventory(await owner.webhooks.list(), workspaceId).length) throw new Error("nonempty_hook_inventory");
    mark("field-profile");
    confirmSettings(ctx, await owner.workspaces.get());
    return probeRequired(ctx, mode, { kioskOff });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const mode = process.argv[2];
    const kioskOff = process.argv[3] === "--kiosk-off";
    if (process.argv.length !== (kioskOff ? 4 : 3) || !Object.hasOwn(modes, mode)) throw new Error("unknown_required_profile");
    await runElevation("capabilities", "fields-" + mode, (ctx) => recordRequired(ctx, mode, kioskOff),
        { expanded: true }).catch(failRun);
}
