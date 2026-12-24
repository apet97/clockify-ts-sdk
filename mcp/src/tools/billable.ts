import { isBillableWork } from "@apet97/clockify115-sdk/timer";
import { loadWorkspaceCaller, measuredRoles } from "@apet97/clockify115-sdk/workspace-access";

import type { Context } from "../client.js";
import type { Warning } from "../result.js";
import { accessFacts } from "../workspace-diagnostics.js";

import { keptFlags } from "./kept-flags.js";

/**
 * Whether the caller may change the billable flag. Where administrators alone may, Clockify refuses the change of a member and takes that
 * of a team manager, an admin or the owner (live-settings-billable.json rows 35, 53, 71 and 89). A project manager is not recorded.
 */
export async function mayChangeBillable(ctx: Context): Promise<boolean> {
    const access = await ctx.workspaceAccess?.().catch(() => undefined);
    if (accessFacts(access, ctx.workspaceId).settings?.onlyAdminsCanChangeBillableStatus !== true) return true;
    const caller = await loadWorkspaceCaller(ctx.client, ctx.workspaceId).catch(() => undefined);
    return caller !== undefined && measuredRoles(caller.roles)?.some((role) => ["owner", "admin", "team_manager"].includes(role)) === true;
}

/** Why Clockify answers ok and keeps its own flag (live-settings-billable.json row 30). */
const BILLABLE_KEPT = {
    billable: "Where only administrators may change this flag, Clockify gives a member's entry the flag of its project. Ask a workspace owner or admin to change it.",
};

/**
 * The billable flag of a new expense: the one asked for, else that of its project and task. Clockify saves an expense that names none as
 * not billable, and an invoice import takes billable expenses only. The warnings come before the write, because the answer to a member
 * does not show the flag of the expense (live-settings-billable-expense.json rows 13 to 20).
 */
export async function newExpenseBillable(
    ctx: Context, asked: boolean | undefined, work: { projectId?: string | undefined; taskId?: string | undefined },
): Promise<{ fields: { billable?: boolean }; warnings: Warning[] }> {
    const { projectId, taskId } = work;
    if (asked !== undefined) return { fields: { billable: asked }, warnings: projectId ? await expenseFlagWarnings(ctx, asked, projectId) : [] };
    const billable = projectId ? await isBillableWork(ctx.client, { workspaceId: ctx.workspaceId, projectId, taskId }) : false;
    return {
        fields: billable ? { billable } : {},
        warnings: billable === undefined ? [{
            code: "billable_unknown",
            message: "The project or its task could not be read, so it is not known whether this expense is billable. Clockify saves an expense without the flag as not billable, and no invoice import takes such an expense. If the project is billable, pass billable: true.",
        }] : [],
    };
}

async function expenseFlagWarnings(ctx: Context, billable: boolean, projectId: string): Promise<Warning[]> {
    if (await mayChangeBillable(ctx)) return [];
    if (await isBillableWork(ctx.client, { workspaceId: ctx.workspaceId, projectId }) === billable) return [];
    return [{
        code: "value_not_kept",
        message: `Only administrators may change the billable flag in this workspace. Clockify gives an expense of a member the flag of its project and ignores billable: ${billable}. Ask a workspace owner or admin to change it.`,
    }];
}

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
