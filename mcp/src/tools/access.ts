import { policy } from "@apet97/clockify115-sdk/behavior";
import { readPage } from "@apet97/clockify115-sdk/iter";
import { readWorkspaceRoles, type WorkspaceCaller } from "@apet97/clockify115-sdk/workspace-access";

import { accessReport, type AccessReport } from "../capability-report.js";
import type { Context } from "../client.js";
import { accessFacts, diagnosticAccess, isForbidden } from "../workspace-diagnostics.js";

const CALLER_PAGE_SIZE = policy.paging.toolRoles;

/** A diagnostic may show cached UI settings. Only a fresh read supports decisions. */
export async function readAccessReport(ctx: Context, user: { id: string; email?: string }): Promise<AccessReport | undefined> {
    const { access, settings } = await diagnosticAccess(ctx.workspaceAccess);
    let roles: WorkspaceCaller["roles"] = "unknown";
    try {
        const { data: users, partial, lastPageHeader } = await readPage(ctx.client.users.list({
            workspaceId: ctx.workspaceId, ...(user.email && { email: user.email }),
            "include-roles": true, "page-size": CALLER_PAGE_SIZE,
        }));
        if (!partial && lastPageHeader !== false && users.length <= CALLER_PAGE_SIZE) roles = readWorkspaceRoles(users, ctx.workspaceId, user.id);
    } catch (err) {
        if (isForbidden(err)) roles = "hidden";
    }
    if (access === undefined && roles === "unknown") return undefined;
    const facts = settings === "fresh" ? accessFacts(access, ctx.workspaceId) : {};
    return { ...accessReport(roles, access, { ...facts, userId: user.id }), ...(settings && { settings }) };
}
