// Exercise older entry shapes against a held-out workspace profile. All
// sections use the caller's pinned transport, serial pacer and recorder.
import { setTimeout as wait } from "node:timers/promises";
import { isDeepStrictEqual as equal } from "node:util";

import { operations } from "@apet97/clockify115-sdk/operations";
import { requiredEntryFields } from "@apet97/clockify115-sdk/timer";

import { refusedBillableStart } from "../lib/capability-requirements.mjs";
import { verifiedActors } from "./capability-domains.mjs";
import { referenceSection } from "./capability-reference.mjs";
import { createBatchProbe } from "./elevation-batch.mjs";
import { createBillableProbe, probeBillableStart } from "./elevation-billable.mjs";
import { checkedHookInventory } from "./elevation-hook-inventory.mjs";
import { createProjectTimerProbe } from "./elevation-project-timers.mjs";
import { probeRequired } from "./elevation-required.mjs";
import { probeTime } from "./elevation-time.mjs";
import { confirmSettings, roleNames } from "./elevation.mjs";

const id = (v) => typeof v === "string" && /^[a-f0-9]{24}$/.test(v);
const op = (method) => operations().get("timeEntries." + method).operationId;
const minute = { start: "2026-12-01T10:00:00Z", end: "2026-12-01T10:01:00Z" };

// On these routes a bare 400/501 says nothing about permissions. Check
// independent same-run controls on the projected responses at scoring time.
function unchangedBillable(row, rows) {
    const at = rows.indexOf(row);
    const first = rows[at - 2], before = rows[at - 1], after = rows[at + 1];
    const edit = row.request?.body;
    if (row.entity?.subject !== "self" || row.entity.project !== false || row.entity.changesBillable !== true ||
        row.entity.billable !== false || edit?.billable !== true ||
        !["refused-unchanged", "billable-refused-unchanged"].includes(row.observed) ||
        !/^zz-sdk-test-\d{17}-billable-[a-z-]+-change$/.test(edit.description)) return false;
    const control = { ...edit, billable: false, description: edit.description.replace(/-change$/, "-control") };
    if (first?.observed !== "description-only-confirmed" || first.case !== "probe" || first.status !== 200 ||
        first.role !== row.role || first.operationId !== row.operationId || first.settings !== row.settings ||
        first.request.path !== row.request.path || !equal(first.request.body, control) ||
        !equal(first.entity, { ...row.entity, changesBillable: false })) return false;
    const saved = before?.response;
    if (!id(saved?.id) || !id(saved.userId) || !id(saved.workspaceId) ||
        saved.description !== control.description || saved.billable !== false ||
        saved.projectId || saved.taskId || saved.tagIds?.length || saved.approvalRequestId || saved.isLocked !== false ||
        saved.id !== first.response?.id || saved.userId !== first.response.userId ||
        row.request.path !== "/workspaces/" + saved.workspaceId + "/time-entries/" + saved.id ||
        Date.parse(saved.timeInterval?.start) !== Date.parse(edit.start) ||
        Date.parse(saved.timeInterval?.end) !== Date.parse(edit.end)) return false;
    return [before, after].every((r) => r?.case === "billable-readback" && r.status === 200 && r.role === "owner" &&
        r.operationId === op("get") && r.settings === row.settings && r.request.path === row.request.path &&
        equal(saved, r.response));
}

// A task without its parent receives an unnamed error. Require the complete
// four-way comparison, including the two independently named omissions.
function taskWithoutProject(row, rows) {
    const body = row.request?.body;
    if (row.entity?.subject !== "self" || row.entity?.project !== false || row.entity.task !== true ||
        row.entity.mode !== "manual" || row.observed !== undefined || !id(body?.taskId) || body.projectId ||
        !/^zz-sdk-test-\d{17}-fields-\d+$/.test(body.description) ||
        Date.parse(body.end) - Date.parse(body.start) !== 60000) return false;
    const prefix = body.description.replace(/\d+$/, "");
    const family = rows.filter((r) => r.case === "probe" && r.operationId === row.operationId &&
        r.role === row.role && r.settings === row.settings && r.request?.path === row.request.path &&
        r.request.body?.description?.startsWith(prefix));
    const shape = ({ description: _description, ...rest }) => rest;
    const positives = family.filter((r) => r.status === 201 && id(r.request.body.projectId) &&
        equal(shape(r.request.body), { ...shape(body), projectId: r.request.body.projectId }));
    const accepted = positives[0], value = accepted?.response;
    if (positives.length !== 1 || rows.indexOf(accepted) >= rows.indexOf(row) || !id(value?.id) || !id(value.userId) ||
        value.projectId !== accepted.request.body.projectId || value.taskId !== body.taskId ||
        !equal(value.tagIds ?? [], body.tagIds ?? []) || value.description !== accepted.request.body.description ||
        value.isLocked !== false || value.approvalRequestId ||
        Date.parse(value.timeInterval?.start) !== Date.parse(body.start) ||
        Date.parse(value.timeInterval?.end) !== Date.parse(body.end)) return false;
    const { taskId: _taskId, ...missing } = shape(body);
    const witnessed = (input, marker) => family.filter((r) => r.status === 400 && r.code === 501 &&
        r.observed === marker && equal(shape(r.request.body), input)).length === 1;
    return witnessed(missing, "required-field") &&
        witnessed({ ...missing, projectId: value.projectId }, "required-task") &&
        rows.slice(rows.indexOf(accepted) + 1, rows.indexOf(row)).some((r) => r.case === "cleanup" &&
            r.operationId === op("delete") && r.role === "owner" && r.status === 204 &&
            r.request?.path === row.request.path + "/" + value.id);
}

export function isEntryRestriction(row, rows) {
    if (row?.case !== "probe" || row.status !== 400 || row.code !== 501 || !roleNames.includes(row.role) ||
        !equal(row.response, { code: 501 }) || !Array.isArray(rows) || !rows.includes(row)) return false;
    if (row.operationId === op("update")) return unchangedBillable(row, rows);
    if (row.operationId === op("create")) return refusedBillableStart(row, rows) || taskWithoutProject(row, rows);
    return false;
}

// These cases predate the project/task/tag flags on the entry actions.
// Use the same public, unmanaged-by-other-actors project checked by the
// linked timer section. No IDs are selected from an unfiltered entry list.
async function publicEntries(ctx, actors, send, projectId) {
    const { workspaceId, workspace, prefix, mark, probe } = ctx;
    const issued = new Set([workspaceId, projectId, ...actors.values()]);
    const pause = ctx.pause ?? wait;
    const check = (entry, userId, description, key) => {
        if (!id(entry?.id) || (key && entry.id !== key) || entry.workspaceId !== workspaceId ||
            entry.userId !== userId || entry.description !== description || entry.projectId !== projectId ||
            entry.taskId || entry.tagIds?.length || entry.approvalRequestId || entry.isLocked !== false ||
            Date.parse(entry.timeInterval?.start) !== Date.parse(minute.start) ||
            Date.parse(entry.timeInterval?.end) !== Date.parse(minute.end)) throw new Error("unexpected_public_entry");
    };
    for (const role of roleNames) {
        const userId = actors.get(role), otherId = actors.get(role === "member" ? "owner" : "member");
        const description = prefix + "linked-" + role.replace("_", "-");
        const setup = { ...minute, projectId, description: description + "-original" };
        const body = { ...minute, projectId, description };
        const state = { subject: "self", locked: false, approved: false, archived: false,
            visibility: "public", managed: role === "owner" };
        const pending = [];
        function keep(value, user, name) {
            // Exact attribution permits cleanup even if Clockify changed
            // another returned field and the comparison has to abort.
            if (!id(value?.id) || issued.has(value.id) || value.workspaceId !== workspaceId ||
                value.userId !== user || value.description !== name || value.projectId !== projectId) {
                throw new Error("unverified_validation_entry");
            }
            issued.add(value.id);
            pending.push(value.id);
            check(value, user, name);
        }
        const attempt = (method, entity, input) => probe(role, "timeEntries." + method, entity,
            () => send(role, "timeEntries." + method, input));
        try {
            const other = await attempt("createForUser", { ...state, subject: "other" }, { ...body, userId: otherId });
            if (other) keep(other, otherId, description);
            mark("linked-entry-setup");
            const source = await send(role, "timeEntries.create", setup);
            keep(source, userId, setup.description);
            const timeEntryId = source.id;
            const manager = workspace.workspaceSettings.onlyAdminsCanChangeBillableStatus && role.endsWith("_manager");
            const edit = await attempt("update", {
                ...state, ...(manager && { managerBillableEdit: ctx.managerBillableEdit }),
            }, { ...body, timeEntryId });
            if (edit) {
                check(edit, userId, description, timeEntryId);
                // A duplicate immediately after a successful edit copied the
                // old description. Confirm the new value on a separate read.
                mark("linked-entry-confirm");
                for (const delay of [2500, 5000, 10000, 20000]) {
                    await pause(delay);
                    const read = await send("owner", "timeEntries.get", { timeEntryId });
                    if (read?.description === setup.description && delay < 20000) {
                        check(read, userId, setup.description, timeEntryId);
                        continue;
                    }
                    check(read, userId, description, timeEntryId);
                    break;
                }
            }
            const copy = await attempt("duplicate", state, { userId, timeEntryId });
            if (copy) {
                const items = Array.isArray(copy) ? copy : [copy];
                if (items.length !== 1) throw new Error("unexpected_public_duplicate");
                // Retain an exact copy of the old fixture for cleanup even
                // if the duplicate service still saw the old value.
                if (edit && items[0]?.description === setup.description) {
                    keep(items[0], userId, setup.description);
                    throw new Error("stale_public_duplicate");
                }
                const expected = edit ? description : setup.description;
                keep(items[0], userId, expected);
                // The list included the duplicate before the project counted
                // it. Leave time for propagation before any fixture deletion.
                await pause(6000);
                mark("linked-copy-confirm");
                const copied = await send("owner", "timeEntries.get", { timeEntryId: items[0].id });
                check(copied, userId, expected, items[0].id);
            }
        } finally {
            mark("linked-entry-cleanup");
            let failed = false;
            for (const timeEntryId of pending) {
                try { await send("owner", "timeEntries.delete", { timeEntryId }); }
                catch { failed = true; }
            }
            if (failed) throw new Error("linked_entry_cleanup_failed");
            await pause(5000);
        }
    }
}

async function section(ctx, guard, options) {
    ctx.setGuard(guard.beforeRequest);
    try {
        await guard.execute(ctx, options);
    } finally {
        ctx.setGuard(undefined);
    }
}

export async function probeEntries(ctx) {
    const reference = referenceSection(ctx) === "entries";
    if (!reference && ctx.observations?.().feature !== "capabilities-validation") throw new Error("expected_held_out_capture");
    const actors = verifiedActors(ctx);
    const { workspaceId, workspace, clients, mark } = ctx;
    const settings = workspace.workspaceSettings;
    const owner = clients.owner.workspace(workspaceId);
    const fields = requiredEntryFields(settings);
    const kioskOff = settings.forceTags || settings.forceDescription;
    const locked = Boolean(settings.lockTimeEntries || settings.automaticLock);
    if (workspace.featureSubscriptionType !== "TRIAL" || settings.timeTrackingMode !== "DEFAULT" ||
        ["forceProjects", "forceTasks", "forceTags", "forceDescription"].some((key) => typeof settings[key] !== "boolean") ||
        (locked && fields.length) || (kioskOff && ctx.kiosk !== false)) throw new Error("unexpected_entry_profile");
    mark("entry-listeners");
    if (checkedHookInventory(await owner.webhooks.list(), workspaceId).length) throw new Error("unexpected_entry_listener");
    mark("entry-settings");
    confirmSettings(ctx, await owner.workspaces.get());
    const mode = locked ? settings.automaticLock ? "automatic" : "locked" :
        fields.length === 4 ? "all" : fields.join("-") || "baseline";
    await probeRequired(ctx, mode, { kioskOff, supplement: !reference });
    if (locked) return;

    // All historical projectless edits, invoice marks and deletions require
    // an untagged projectless seed. A description is always supplied.
    const projectless = !settings.forceProjects && !settings.forceTasks && !settings.forceTags;
    // The fresh billable training section has dedicated final readbacks.
    if (projectless && !reference) {
        const adminsOnly = settings.onlyAdminsCanChangeBillableStatus;
        if (adminsOnly && typeof ctx.managerBillableEdit !== "boolean") throw new Error("unchecked_billable_switch");
        for (const initial of adminsOnly ? [false] : [false, true]) {
            const guard = createBillableProbe({ adminsOnly, managersEnabled: adminsOnly && ctx.managerBillableEdit, initial });
            await section(ctx, guard, { supplement: true });
        }
        if (adminsOnly) await probeBillableStart(ctx);
    }
    if (projectless && settings.invoicingEnabled === true) await section(ctx, createBatchProbe(), actors);
    await section(ctx, createProjectTimerProbe(), {
        actors,
        async entries(send, projectId) {
            if (projectless) await probeTime(ctx, "all", { send, actors });
            if (!settings.forceTasks && !settings.forceTags) await publicEntries(ctx, actors, send, projectId);
        },
    });
}
