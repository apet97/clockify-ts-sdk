import type { Context } from "../client.js";
import { accessReport, isForbidden, type AccessReport } from "../role-access.js";

/** The caller's roles and the settings that limit them: one filtered read of the user list and the session's settings read. */
export async function readAccessReport(ctx: Context, user: { id: string; email?: string }): Promise<AccessReport | undefined> {
    const access = await ctx.workspaceAccess?.().catch(() => undefined);
    let roles: string[] | "hidden" | "unknown" = "unknown";
    try {
        const users: ReadonlyArray<{ id?: string; roles?: ReadonlyArray<{ role?: string }> }> = await ctx.client.users.list({
            workspaceId: ctx.workspaceId,
            ...(user.email ? { email: user.email } : {}),
            "include-roles": true,
            "page-size": 50,
        });
        const self = users.find((candidate) => candidate.id === user.id);
        if (self) roles = [...new Set((self.roles ?? []).flatMap((entry) => (entry.role ? [entry.role] : [])))];
    } catch (err) {
        if (isForbidden(err)) roles = "hidden";
    }
    return access === undefined && roles === "unknown" ? undefined : accessReport(roles, access);
}
