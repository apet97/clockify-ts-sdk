// Only disposable, projectless entries on the unlocked baseline. --entries and --timers
// can run separately. No workspace discovery, user changes, deleteMany or notifications.
import { pathToFileURL } from "node:url";

import { operations } from "@apet97/clockify115-sdk/operations";
import { runningEntryOf } from "@apet97/clockify115-sdk/timer";

import { referenceSection } from "./capability-reference.mjs";
import { failRun, roleNames, runElevation } from "./elevation.mjs";

const id = (x) => typeof x === "string" && /^[0-9a-f]{24}$/.test(x);
const asRole = { owner: "WORKSPACE_OWN", team_manager: "TEAM_MANAGER", project_manager: "PROJECT_MANAGER" };
const state = (subject) => ({ subject, approved: false, locked: false, project: false });
const interval = { start: "2026-11-17T10:00:00Z", end: "2026-11-17T10:01:00Z" };
const refused = new Set([400, 403, 404, 409, 422]);

export async function probeTime(context, mode = "all", supplement) {
    const { workspaceId, workspace, clients, prefix, mark, last, calls } = context;
    const settings = workspace.workspaceSettings;
    if (supplement && referenceSection(context) !== "entries" && context.observations?.().feature !== "capabilities-validation") {
        throw new Error("expected_held_out_capture");
    }
    if (!["all", "--entries", "--timers"].includes(mode) || settings.lockTimeEntries !== null ||
        settings.automaticLock !== null || (!supplement && settings.forceDescription !== false) ||
        ["forceProjects", "forceTasks", "forceTags"]
            .some((key) => settings[key] !== false)) throw new Error("unlocked_baseline_required");
    // The validation sweep reuses the project-timer guard, including its
    // one-use checks on the final PATCH and single-item bulk PUT bodies.
    const send = (role, method, input) => supplement
        ? supplement.send(role, "timeEntries." + method, input)
        : clients[role].workspace(workspaceId).timeEntries[method](input);
    const owner = clients.owner.workspace(workspaceId);
    const actors = supplement?.actors ?? new Map();
    const issued = new Set([workspaceId, ...actors.values()]);
    const pending = new Set();
    const counts = { probes: 0, accepted: 0, forbidden: 0, other: 0, timersSkipped: 0 };
    let serial = 0;
    const name = () => prefix + "time-" + ++serial;

    function confirm(entry, userId, timeEntryId, running = false) {
        if (!id(entry?.id) || entry.id !== timeEntryId || entry.workspaceId !== workspaceId || entry.userId !== userId ||
            entry.isLocked !== false || entry.approvalRequestId || entry.projectId || entry.taskId || entry.tagIds?.length ||
            !entry.timeInterval?.start || (entry.timeInterval.end == null) !== running) throw new Error("unexpected_entry_state");
    }

    function own(entry, description, userId, running = false) {
        if (!id(entry?.id) || !id(entry.userId) || entry.workspaceId !== workspaceId ||
            entry.description !== description || issued.has(entry.id)) throw new Error("unverified_created_entry");
        issued.add(entry.id);
        pending.add(entry.id);
        confirm(entry, userId ?? entry.userId, entry.id, running);
        return entry;
    }

    // Cleanup is always by a checked ID returned from a create in this run. Never stop the
    // current timer as cleanup because a different entry may have replaced our fixture.
    async function cleanup() {
        mark("cleanup");
        for (const timeEntryId of pending) {
            await send("owner", "delete", { timeEntryId });
            pending.delete(timeEntryId);
        }
    }

    async function measure(role, method, entity, request, validate) {
        const before = calls();
        const operation = operations().get("timeEntries." + method);
        if (supplement && method === "update" && role.endsWith("_manager") && settings.onlyAdminsCanChangeBillableStatus) {
            entity = { ...entity, managerBillableEdit: context.managerBillableEdit };
        }
        mark("entry-attempt", { entity });
        let result;
        let failure;
        try {
            result = await send(role, method, request);
        } catch (error) {
            if (!refused.has(error?.statusCode)) throw error;
            failure = error;
        }
        const row = last();
        if (calls() !== before + 1 || row.role !== role || row.operationId !== operation.operationId ||
            (failure ? row.status !== failure.statusCode : !(row.status >= 200 && row.status < 300))) {
            throw new Error("operation_mismatch");
        }
        if (!failure) validate?.(result);
        row.case = "probe";
        counts.probes++;
        if (!failure) counts.accepted++;
        else if (row.status === 403) counts.forbidden++;
        else counts.other++;
        return !failure;
    }

    async function identify(role, roster) {
        mark("identity-entry");
        const description = name();
        try {
            const who = own(await send(role, "create", { ...interval, description }), description);
            const roles = roster.find((user) => user.id === who.userId)?.roles;
            if (!Array.isArray(roles) || (role === "member" ? roles.length !== 0 : !roles.some((r) => r.role === asRole[role])) ||
                [...actors.values()].includes(who.userId)) throw new Error("incorrect_role_assignment");
            actors.set(role, who.userId);
        } finally {
            await cleanup();
        }
    }
    if (!supplement) {
        mark("time-roster");
        const roster = await owner.users.list({ "include-roles": true, "page-size": 200 });
        for (const role of roleNames) await identify(role, roster);
    }

    async function completed(role, target, entity) {
        const userId = actors.get(target);
        const description = name();
        try {
            await measure(role, "createForUser", entity, { ...interval, description, userId },
                (entry) => own(entry, description, userId));
        } finally {
            await cleanup();
        }

        for (const method of ["update", "startTimer", "duplicate", "delete"]) {
            mark("entry-setup");
            const original = name();
            try {
                const setup = { ...interval, description: original };
                let source;
                if (supplement && method === "update" && target === role) {
                    // The legacy baseline also measured an untagged manual
                    // self POST, with no role-specific manager switches.
                    await measure(role, "create", { ...state("self"), mode: "manual" }, setup,
                        (entry) => { source = own(entry, original, userId); });
                    if (!source) throw new Error("missing_validation_source");
                } else source = own(await send(target, "create", setup), original, userId);
                const timeEntryId = source.id;
                const check = (entry) => confirm(entry, userId, timeEntryId);
                if (method === "delete") {
                    // The sweep has already checked both projectless reads.
                    if (!supplement) await measure(role, "get", entity, { timeEntryId }, check);
                    if (await measure(role, method, entity, { timeEntryId })) pending.delete(timeEntryId);
                } else if (method === "duplicate") {
                    await measure(role, method, entity, { userId, timeEntryId }, (result) => {
                        const entries = Array.isArray(result) ? result : [result];
                        if (entries.length !== 1) throw new Error("unexpected_duplicate_count");
                        own(entries[0], original, userId);
                    });
                } else {
                    const edited = { ...interval, description: name(), billable: source.billable };
                    if (method === "update") {
                        await measure(role, method, entity, { timeEntryId, ...edited }, check);
                    } else {
                        // The catalog's startTimer is PUT bulk edit. Supply one completed fixture only.
                        await measure(role, method, entity, { userId, body: [{ id: timeEntryId, ...edited }] }, (rows) => {
                            if (!Array.isArray(rows) || rows.length !== 1) throw new Error("unexpected_bulk_count");
                            check(rows[0]);
                        });
                    }
                }
            } finally {
                await cleanup();
            }
        }
    }

    async function timer(role, target, entity) {
        const userId = actors.get(target);
        const current = async () => {
            mark("timer-check");
            const rows = await send(target, "listForUser", { userId, "in-progress": true, "page-size": 2 });
            if (!Array.isArray(rows) || last().lastPage === false || (supplement && last().lastPage !== true)) return undefined;
            if (!rows.length) return null;
            return rows.length === 1 ? runningEntryOf(rows, userId) : undefined;
        };
        if (await current() !== null) {
            counts.timersSkipped++;
            return;
        }
        const start = new Date(Math.floor(Date.now() / 1000) * 1000 - 65000).toISOString();
        const description = name();
        let started;
        try {
            if (supplement && target !== role) {
                mark("entry-setup");
                started = own(await send(target, "create", { start, description }), description, userId, true);
            } else {
                const accepted = await measure(target, "create", { ...state("self"), mode: "timer" }, { start, description },
                    (entry) => { started = own(entry, description, userId, true); });
                if (!accepted) return;
            }
            // PATCH addresses a user, not an entry. Re-read through the target's own credential
            // immediately before dispatch. Any unrelated or ambiguous timer blocks the PATCH.
            const active = await current();
            if (!active || active.id !== started.id || active.description !== description) {
                counts.timersSkipped++;
                return;
            }
            confirm(active, userId, started.id, true);
            const end = new Date(Math.floor(Date.now() / 1000) * 1000).toISOString();
            await measure(role, "updateForUser", { ...entity, running: true }, { userId, end },
                (entry) => confirm(entry, userId, started.id));
        } finally {
            await cleanup();
        }
    }

    for (const role of roleNames) {
        for (const subject of ["self", "other"]) {
            const target = subject === "self" ? role : role === "member" ? "owner" : "member";
            const entity = state(subject);
            if (mode !== "--timers") await completed(role, target, entity);
            if (mode !== "--entries") await timer(role, target, entity);
        }
    }
    if (supplement && counts.timersSkipped) throw new Error("incomplete_validation_timers");
    console.info(counts);
    return counts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const mode = process.argv[2] ?? "all";
    if (process.argv.length > 3 || !["all", "--entries", "--timers"].includes(mode)) throw new Error("invalid_mode");
    await runElevation("capabilities", "time-" + mode.replace(/^--/, ""), (ctx) => probeTime(ctx, mode)).catch(failRun);
}
