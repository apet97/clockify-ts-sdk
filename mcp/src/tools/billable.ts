import { isBillableWork } from "@apet97/clockify115-sdk/timer";

import type { Context } from "../client.js";
import type { Warning } from "../result.js";

import { keptFlags } from "./kept-flags.js";

/** Why Clockify answers ok and keeps its own flag (live-settings-billable.json row 30). */
const BILLABLE_KEPT = {
    billable: "Where only administrators may change this flag, Clockify gives a member's entry the flag of its project. Ask a workspace owner or admin to change it.",
};

/**
 * The billable flag of a new time entry: the one asked for, else that of its project and task. `warningsFor` compares it with the entry
 * that Clockify saved. The time is on no invoice when a project that could not be read is billable, so that is said too.
 */
export async function newEntryBillable(
    ctx: Context, asked: boolean | undefined, work: { projectId?: string | undefined; taskId?: string | undefined },
): Promise<{ fields: { billable?: boolean }; warningsFor: (entry: { billable?: boolean | null }) => Warning[] }> {
    const { projectId, taskId } = work;
    const billable = asked ?? (projectId ? await isBillableWork(ctx.client, { workspaceId: ctx.workspaceId, projectId, taskId }) : false);
    const fields = billable === true || asked !== undefined ? { billable: billable === true } : {};
    return {
        fields,
        warningsFor: (entry) => billable === undefined && entry.billable !== true ? [{
            code: "billable_unknown",
            message: "The project or its task could not be read, so it is not known whether this time is billable. It was saved as not billable, and no invoice has such time. If the project is billable, set billable: true on the entry.",
        }] : keptFlags(fields, entry, BILLABLE_KEPT),
    };
}
