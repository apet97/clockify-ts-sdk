import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { operations } from "@apet97/clockify115-sdk/operations";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";

import { failRun, roleNames, runElevation } from "./elevation.mjs";
import { identify } from "./elevation-entities.mjs";
import { confirmExample } from "./elevation-policy.mjs";

const id = (value) => typeof value === "string" && /^[a-f0-9]{24}$/.test(value);

export function sameEntryBody(entry) {
    if (entry?.type !== "REGULAR" || !id(entry.id) || !id(entry.userId) || !id(entry.workspaceId) ||
        !id(entry.projectId) || !id(entry.taskId) || typeof entry.billable !== "boolean" ||
        entry.isLocked !== false || typeof entry.description !== "string" || !Array.isArray(entry.tagIds) ||
        entry.tagIds.length || entry.customFieldValues?.length || entry.kioskId || entry.invoiced ||
        !(Date.parse(entry.timeInterval?.start) < Date.parse(entry.timeInterval?.end))) {
        throw new Error("unsupported_approved_entry");
    }
    const body = timeEntryUpdate.body(entry);
    const expected = {
        type: entry.type, description: entry.description, start: entry.timeInterval.start, end: entry.timeInterval.end,
        projectId: entry.projectId, taskId: entry.taskId, tagIds: [], billable: entry.billable,
        ...(Array.isArray(entry.customFieldValues) && { customFields: [] }),
    };
    if (!isDeepStrictEqual(body, expected)) throw new Error("entry_did_not_round_trip");
    return body;
}

/**
 * Confirms membership of the approved timesheet on both sides of the test. Makes no approval change or communication.
 * Any PUT must round-trip a regular, completed entry exactly. The caller can never choose a replacement payload.
 */
export async function probeApproved(ctx, compare) {
    const { workspaceId, clients, mark, last, calls } = ctx;
    const owner = clients.owner.workspace(workspaceId);
    const settings = ctx.workspace.workspaceSettings;
    if (settings.lockTimeEntries || settings.automaticLock) throw new Error("unexpected_lock");
    async function check() {
        mark("approved-list");
        const list = await owner.approvals.list({ status: "APPROVED", "page-size": 100 });
        const row = last();
        const result = await confirmExample(ctx, owner, list, row);
        row.observed = result ? "confirmed-linked-entry" : "no-confirmed-entry";
        if (!result) throw new Error("no_confirmed_entry");
        return result;
    }
    const { actual, request } = await check();
    const body = sameEntryBody(actual);
    const actors = await identify(ctx, owner);
    const rows = [];
    const ref = { timeEntryId: actual.id };
    function confirm(result) {
        if (result.id !== actual.id || result.userId !== actual.userId || result.workspaceId !== workspaceId ||
            !isDeepStrictEqual(body, sameEntryBody(result))) throw new Error("approved_record_changed");
    }
    async function verify() {
        const now = await check();
        if (now.request.id !== request.id) throw new Error("approval_changed");
        confirm(now.actual);
    }
    for (const role of roleNames) {
        const ws = clients[role].workspace(workspaceId);
        const base = {
            subject: actors.get(role) === actual.userId ? "self" : "other", approved: true, locked: false,
            project: true, task: true, billable: actual.billable,
        };
        for (const method of compare ? ["get", "update"] : ["get"]) {
            const updating = method === "update";
            if (updating) await verify();
            const count = calls();
            mark("approved-attempt", { entity: { ...base, ...(updating && { unchanged: true }) } });
            let returned;
            try {
                returned = updating ? await ws.timeEntries.update({ ...ref, ...body }) : await ws.timeEntries.get(ref);
            } catch (error) {
                if (![400, 403, 404, 409, 422].includes(error?.statusCode)) throw error;
            }
            const row = last();
            if (calls() !== count + 1 || row.role !== role ||
                row.operationId !== operations().get("timeEntries." + method).operationId) throw new Error("operation_mismatch");
            if (row.status >= 200 && row.status < 300) confirm(returned);
            rows.push(row);
            if (updating) await verify();
        }
    }
    await verify();
    for (const row of rows) row.case = "probe";
    console.info("Approved entry checks", rows.length, "with unchanged contents and linked approval");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    if (process.argv.length > 3 || (process.argv[2] && process.argv[2] !== "--identical")) throw new Error("invalid_mode");
    await runElevation("capabilities", "approved-entry", (ctx) =>
        probeApproved(ctx, process.argv[2] === "--identical")).catch(failRun);
}
