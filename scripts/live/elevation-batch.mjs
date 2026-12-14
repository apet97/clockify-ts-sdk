import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { operations } from "@apet97/clockify115-sdk/operations";

import { referenceSection } from "./capability-reference.mjs";
import { failRun, roleNames, runElevation } from "./elevation.mjs";
import { identify } from "./elevation-entities.mjs";

const id = (value) => typeof value === "string" && /^[a-f0-9]{24}$/.test(value);
const interval = { start: "2026-12-01T11:00:00Z", end: "2026-12-01T11:01:00Z" };
const markAction = "timeEntries.markInvoiced";
const deleteAction = "timeEntries.deleteMany";

// The DELETE route itself names only a user. Check the final wire URL, including
// both repeated query parameters, before the harness can dispatch it. A grant
// belongs to one call and cannot authorize a retry or a different operation.
export function createBatchProbe(verify = false) {
    let pending;
    function beforeRequest({ role, op, url, dataSent }) {
        const grant = pending;
        pending = undefined;
        if (!grant && op.name !== markAction && op.name !== deleteAction) return;
        if (!grant || grant.role !== role || grant.action !== op.name || grant.url !== url.href ||
            !isDeepStrictEqual(grant.body, dataSent)) throw new Error("unverified_batch_request");
    }

    async function dispatch(ctx, role, userId, ids, invoiced) {
        const { clients, workspaceId } = ctx;
        if (pending || !id(workspaceId) || !id(userId) || !roleNames.includes(role) ||
            ids.length !== 2 || !ids.every(id) || ids[0] === ids[1]) throw new Error("unverified_batch_ids");
        const api = clients[role].workspace(workspaceId).timeEntries;
        const base = "https://api.clockify.me/api/v1/workspaces/" + workspaceId;
        const remove = invoiced === undefined;
        const url = new URL(base + (remove ? "/user/" + userId + "/time-entries" : "/time-entries/invoiced"));
        if (remove) for (const value of ids) url.searchParams.append("time-entry-ids", value);
        const body = remove ? undefined : { invoiced, timeEntryIds: [...ids] };
        pending = { role, action: remove ? deleteAction : markAction, url: url.href, body };
        try {
            const result = remove ? await api.deleteMany({ userId, "time-entry-ids": [...ids] }) :
                await api.markInvoiced({ invoiced, timeEntryIds: [...ids] });
            if (pending) throw new Error("missing_wire_check");
            return result;
        } finally {
            pending = undefined;
        }
    }

    return { beforeRequest, execute: (ctx, actors) => probe(ctx, dispatch, verify, actors) };
}

function confirm(entry, { workspaceId, userId, description, timeEntryId }) {
    if (!id(timeEntryId) || entry?.id !== timeEntryId || entry.workspaceId !== workspaceId ||
        entry.userId !== userId || entry.description !== description || entry.type !== "REGULAR" ||
        entry.isLocked !== false || entry.approvalRequestId || entry.approved || entry.projectId ||
        entry.taskId || entry.tagIds?.length || entry.billable !== false || entry.invoiceId ||
        Date.parse(entry.timeInterval?.start) !== Date.parse(interval.start) ||
        Date.parse(entry.timeInterval?.end) !== Date.parse(interval.end)) throw new Error("unexpected_batch_entry");
}

async function probe(ctx, dispatch, verify, sweepActors) {
    const { clients, workspaceId, workspace, prefix, mark, calls, last } = ctx;
    const settings = workspace.workspaceSettings;
    // A held-out sweep already established the actors from their own keys.
    // All batch fixtures have a description, including when it is required.
    if (sweepActors && referenceSection(ctx) !== "entries" && ctx.observations?.().feature !== "capabilities-validation") {
        throw new Error("expected_held_out_capture");
    }
    if (!id(workspaceId) || workspace.id !== workspaceId || !/^zz-sdk-test-\d{17}-$/.test(prefix) ||
        settings.lockTimeEntries !== null || settings.automaticLock !== null || settings.invoicingEnabled !== true ||
        (!sweepActors && settings.forceDescription !== false) ||
        ["forceProjects", "forceTasks", "forceTags"].some((k) => settings[k] !== false)) {
        throw new Error("batch_baseline_required");
    }
    const owner = clients.owner.workspace(workspaceId);
    const actors = sweepActors ?? await identify(ctx, owner);
    const issued = new Set([workspaceId, ...actors.values()]);
    const counts = { supported: 0, restricted: 0, unknown: 0, mismatches: 0 };

    for (const role of roleNames) for (const subject of ["self", "other"]) {
        const target = subject === "self" ? role : role === "member" ? "owner" : "member";
        const userId = actors.get(target);
        const key = prefix + "batch-" + role.replace("_", "-") + "-" + subject + "-";
        const facts = { subject, project: false, approved: false, locked: false };
        const fixtures = new Map();
        let restore = false;
        let confirmed = false;

        // One exact synthetic prefix per pair. Independently check the two IDs
        // before and after every bulk request, including refusals and partial replies.
        async function inspect() {
            mark("batch-inventory");
            const rows = await owner.timeEntries.listForUser({ userId, description: key, "page-size": 10 });
            if (!Array.isArray(rows) || last().lastPage === false || rows.length > fixtures.size ||
                new Set(rows.map((r) => r?.id)).size !== rows.length) throw new Error("incomplete_batch_inventory");
            for (const row of rows) {
                if (!fixtures.has(row?.id)) throw new Error("unexpected_batch_id");
                confirm(row, fixtures.get(row.id));
            }
            return rows;
        }

        // A missing or contaminated initial listing rules out a bulk call. It
        // must not direct cleanup or strand a known synthetic ID either.
        async function individually() {
            const rows = [];
            for (const [timeEntryId, ref] of fixtures) {
                mark("batch-recheck");
                const entry = await owner.timeEntries.get({ timeEntryId });
                confirm(entry, ref);
                rows.push(entry);
            }
            return rows;
        }

        async function attempt(before, invoiced) {
            if (before.length !== 2 || fixtures.size !== 2) throw new Error("missing_batch_entry");
            const remove = invoiced === undefined;
            const action = remove ? deleteAction : markAction;
            // PATCH's boolean is the requested target value. TimeEntryDtoImplV1
            // does not promise an invoiced flag. Never infer a flag from omission.
            const entity = remove ? (before.every((e) => e.invoiced === false) ? { ...facts, invoiced: false } : facts) :
                { ...facts, invoiced };
            const expected = verify && clients[role].workspace(workspaceId).can(action, {
                role, settings, plan: workspace.featureSubscriptionType, entity,
            });
            const start = calls();
            mark("batch-attempt", { entity });
            let result;
            let failed;
            try {
                result = await dispatch(ctx, role, userId, [...fixtures.keys()], invoiced);
            } catch (error) {
                if (![400, 403, 404, 409, 422].includes(error?.statusCode)) throw error;
                failed = error.statusCode;
            } finally {
                // beforeRequest rejects malformed calls before the harness
                // records a send. Never compensate a blocked local request.
                if (invoiced === true && !failed && calls() === start + 1) restore = true;
            }
            const row = last();
            if (calls() !== start + 1 || row.role !== role || row.operationId !== operations().get(action)?.operationId ||
                (failed ? row.status !== failed : !(row.status >= 200 && row.status < 300))) {
                throw new Error("operation_mismatch");
            }
            let after = await inspect();
            if (remove && !failed) {
                if (!Array.isArray(result) || result.length > 2 || new Set(result.map((r) => r?.id)).size !== result.length ||
                    result.some((item) => !fixtures.has(item?.id))) throw new Error("unexpected_deleted_ids");
                for (const item of result) confirm(item, fixtures.get(item.id));
                // The owner list can briefly contain both entries after the
                // API returned both as deleted. Keep partial results distinct.
                if (result.length === 2) {
                    for (const delay of [500, 1500, 3000]) {
                        if (after.length !== 2) break;
                        await wait(delay);
                        after = await inspect();
                    }
                }
            }
            const complete = failed ? after.length === 2 && after.every((e) =>
                before.find((x) => x.id === e.id)?.invoiced === e.invoiced) :
                remove ? after.length === 0 : after.length === 2 && after.every((e) =>
                    e.invoiced === undefined || e.invoiced === invoiced);
            row.observed = !complete ? "partial-or-conflicting-readback" : failed ? "both-entries-preserved" :
                remove ? "both-entries-absent-returned-" + result.length :
                    after.every((e) => e.invoiced === invoiced) ? "both-flags-confirmed" : "accepted-flag-not-exposed";
            const status = !complete ? "unknown" : !failed ? "supported" : failed === 403 ? "restricted" : "unknown";
            if (complete) row.case = "probe";
            else if (sweepActors) row.case = "core-unconfirmed";
            counts[status]++;
            if (verify && expected.status !== status) counts.mismatches++;
            return { after, complete, failed };
        }

        try {
            for (const index of [1, 2]) {
                const description = key + index;
                mark("batch-setup");
                const created = await clients[target].workspace(workspaceId).timeEntries.create({
                    description, ...interval, billable: false,
                });
                const ref = { timeEntryId: created?.id, workspaceId, userId, description };
                confirm(created, ref);
                if (issued.has(created.id) || created.invoiced) throw new Error("unverified_batch_fixture");
                issued.add(created.id);
                fixtures.set(created.id, ref);
            }
            const initial = await inspect();
            if (initial.some((e) => e.invoiced)) throw new Error("unexpected_invoiced_entry");
            confirmed = initial.length === 2;
            const marked = await attempt(initial, true);
            restore = !marked.failed || marked.after.some((e) => e.invoiced);
            if (!marked.complete) continue;
            const reset = await attempt(marked.after, false);
            if (reset.complete && !reset.failed) restore = false;
            if (!reset.complete || restore || reset.after.some((e) => e.invoiced)) continue;
            await attempt(reset.after, undefined);
        } finally {
            if (fixtures.size) {
                let rows = confirmed ? await inspect() : await individually();
                // No fallback privileged attempt. Only undo an accepted or ambiguous
                // flag change on this exact pair before individual cleanup.
                if (restore) {
                    if (rows.length !== 2) throw new Error("incomplete_reset_target");
                    mark("batch-undo");
                    await dispatch(ctx, "owner", userId, [...fixtures.keys()], false);
                    rows = await inspect();
                    if (rows.length !== 2) throw new Error("unconfirmed_reset");
                }
                for (const entry of rows) {
                    if (entry.invoiced) throw new Error("unconfirmed_reset");
                    mark("batch-cleanup");
                    await owner.timeEntries.delete({ timeEntryId: entry.id });
                }
                if (rows.length) {
                    // Acknowledged individual deletes can still be visible together.
                    // Re-read only this pair. Never resend either cleanup mutation.
                    let remaining = await inspect();
                    for (const delay of [500, 1500, 3000]) {
                        if (!remaining.length) break;
                        if (!remaining.every(e => rows.some(prior => prior.id === e.id))) {
                            throw new Error("batch_cleanup_unverified");
                        }
                        await wait(delay);
                        remaining = await inspect();
                    }
                    if (remaining.length) throw new Error("batch_cleanup_unverified");
                }
                last().observed = "batch-cleanup-confirmed";
            }
        }
    }
    if (sweepActors && counts.supported + counts.restricted + counts.unknown !== roleNames.length * 6) {
        throw new Error("incomplete_validation_batch");
    }
    if (counts.mismatches) throw new Error("batch_predictions_changed");
    return counts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const verify = process.argv.includes("--verify");
    if (process.argv.slice(2).some((flag) => flag !== "--verify")) failRun(new Error("invalid_batch_flag"));
    else {
        const { execute, beforeRequest } = createBatchProbe(verify);
        await runElevation(verify ? "capabilities-validation" : "capabilities", "batch", async (ctx) => {
            console.info("Batch observations", await execute(ctx));
        }, { beforeRequest }).catch(failRun);
    }
}
