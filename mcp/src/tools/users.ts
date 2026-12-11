import { toMinor } from "@apet97/clockify115-sdk/money";
import { DAYS_OF_WEEK, defined, type ClockifyApi, type ClockifyRequestBody } from "@apet97/clockify115-sdk/requests";
import { resolveUserRef } from "@apet97/clockify115-sdk/resolve";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { zNumberLike } from "../arg-shapes.js";
import type { Context } from "../client.js";
import { dispatchedWrite, defineGuardedTool, defineTool, successResult, writeReceipt } from "../result.js";

import { clarifyResult } from "./resolve-clarify.js";
import { userRefHelpers } from "./user-refs.js";

const WORKSPACE_ROLES = ["WORKSPACE_ADMIN", "TEAM_MANAGER", "PROJECT_MANAGER"] as const;
const roleInput = {
    userId: z.string().min(1),
    role: z.enum(WORKSPACE_ROLES),
    entityId: z
        .string()
        .min(1)
        .describe("Entity the role scopes to: the workspace, project, or group id."),
    sourceType: z.enum(["USER_GROUP"]).optional(),
};

// Clockify refuses a status that the member already has: 400 "Membership status already ACTIVE". Only that whole
// message, for the status asked for, means unchanged; any other 400 stays a failure.
function alreadyHasStatus(err: unknown, status: string): boolean {
    const { statusCode, body } = (err ?? {}) as { statusCode?: unknown; body?: unknown };
    const message = typeof body === "string" ? body : (body as { message?: unknown } | null)?.message;
    return statusCode === 400 && typeof message === "string" && message.trim().toLowerCase() === `membership status already ${status.toLowerCase()}`;
}

export function registerUsersTools(server: McpServer, ctx: Context): void {
    const { listUsers, meUserId, selfUserId } = userRefHelpers(ctx);

    defineTool(
        server,
        "clockify_users_list",
        {
            title: "List workspace users",
            description: "List users.",
            inputSchema: {
                page: zNumberLike(z.number().int().min(1).default(1)).optional(),
                pageSize: zNumberLike(z.number().int().min(1).max(200).default(50)).optional(),
                includeRoles: z.boolean().default(false).optional(),
            },
            idempotent: true,
        },
        async (args) => {
            const users: unknown[] = await ctx.client.users.list({
                workspaceId: ctx.workspaceId,
                page: args.page ?? 1,
                "page-size": args.pageSize ?? 50,
                "include-roles": args.includeRoles ?? false,
            });
            return successResult("clockify_users_list", users, {
                workspaceId: ctx.workspaceId,
                count: users.length,
                page: args.page ?? 1,
                pageSize: args.pageSize ?? 50,
            });
        },
    );

    defineTool(
        server,
        "clockify_member_profile_get",
        {
            title: "Get a member profile",
            description:
                "Fetch one user's member profile (week start, work capacity, working days) by user ID.",
            inputSchema: { userId: z.string().min(1) },
            idempotent: true,
        },
        async (args) => {
            const profile = await ctx.client.memberProfiles.get({
                workspaceId: ctx.workspaceId,
                userId: args.userId,
            });
            return successResult("clockify_member_profile_get", profile, {
                workspaceId: ctx.workspaceId,
                userId: args.userId,
            });
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_users_grant_role",
        {
            title: "Grant a workspace role",
            description:
                "Grants a workspace role (admin, team manager, project manager) to a user — privileged.",
            inputSchema: roleInput,
        },
        {
            preview: async (args) => {
                const user = await resolveUserRef(
                    { id: args.userId },
                    {
                        verb: "grant the role to",
                        meUserId: await meUserId(args.userId),
                        listUsers,
                        trustIds: false,
                    },
                );
                if (!user.ok) {
                    return clarifyResult(
                        "clockify_users_grant_role",
                        "userId",
                        "user",
                        user.clarify,
                    );
                }
                return {
                    request: {
                        workspaceId: ctx.workspaceId,
                        userId: user.userId,
                        role: args.role,
                        entityId: args.entityId,
                        ...(args.sourceType ? { sourceType: args.sourceType } : {}),
                    },
                };
            },
            execute: async (preview) => {
                const assignments = await dispatchedWrite(ctx.client.users.giveRole(preview.request));
                return successResult(
                    "clockify_users_grant_role",
                    assignments,
                    {
                        workspaceId: preview.request.workspaceId,
                        userId: preview.request.userId,
                    },
                    writeReceipt("updated", "workspace_member", preview.request.userId),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_users_revoke_role",
        {
            title: "Revoke a workspace role",
            description:
                "Revokes a workspace role (admin, team manager, project manager) from a user — destructive and admin-scoped: the user loses that role's permissions immediately.",
            inputSchema: roleInput,
        },
        {
            preview: async (args) => {
                const user = await resolveUserRef(
                    { id: args.userId },
                    {
                        verb: "revoke the role from",
                        meUserId: await meUserId(args.userId),
                        listUsers,
                        trustIds: false,
                    },
                );
                if (!user.ok) {
                    return clarifyResult(
                        "clockify_users_revoke_role",
                        "userId",
                        "user",
                        user.clarify,
                    );
                }
                return {
                    request: {
                        workspaceId: ctx.workspaceId,
                        userId: user.userId,
                        role: args.role,
                        entityId: args.entityId,
                        ...(args.sourceType ? { sourceType: args.sourceType } : {}),
                    },
                };
            },
            execute: async (preview) => {
                await dispatchedWrite(ctx.client.users.removeRole(preview.request));
                return successResult(
                    "clockify_users_revoke_role",
                    {
                        revoked: true,
                        userId: preview.request.userId,
                        role: preview.request.role,
                    },
                    {
                        workspaceId: preview.request.workspaceId,
                        userId: preview.request.userId,
                    },
                    writeReceipt("updated", "workspace_member", preview.request.userId),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_users_set_status",
        {
            title: "Set workspace user status",
            description:
                "Activate or deactivate a verified workspace member. This privileged write requires a preview token; use clockify_users_list to re-check membership state when needed.",
            inputSchema: {
                userId: z
                    .string()
                    .min(1)
                    .describe("User id (24-hex), exact name, or email."),
                status: z.enum(["ACTIVE", "INACTIVE"]),
            },
            idempotent: true,
        },
        {
            preview: async (args) => {
                const userQuery = args.userId.trim().toLowerCase();
                const currentUserId = args.status === "INACTIVE" ? await selfUserId() : await meUserId(args.userId);
                const user = await resolveUserRef(
                    { id: args.userId },
                    {
                        verb: "set the status of",
                        meUserId: currentUserId,
                        listUsers: async () =>
                            (await listUsers()).map((candidate) =>
                                candidate.email?.trim().toLowerCase() === userQuery
                                    ? { ...candidate, name: candidate.email }
                                    : candidate,
                            ),
                        trustIds: false,
                    },
                );
                if (!user.ok) {
                    return clarifyResult(
                        "clockify_users_set_status",
                        "userId",
                        "user",
                        user.clarify,
                    );
                }
                if (args.status === "INACTIVE" && user.userId === currentUserId) {
                    throw new Error("You must not deactivate the current user.");
                }
                const request = {
                    workspaceId: ctx.workspaceId,
                    userId: user.userId,
                    status: args.status,
                } satisfies ClockifyApi.UpdateUserStatusWorkspacesRequest;
                return {
                    action: "update" as const,
                    entity: "workspace_member" as const,
                    id: user.userId,
                    request,
                    statusIntent:
                        args.status === "ACTIVE"
                            ? "Activate this workspace member."
                            : "Deactivate this workspace member.",
                };
            },
            execute: async (preview) => {
                const { workspaceId, userId, status } = preview.request;
                let workspace;
                try {
                    workspace = await dispatchedWrite(ctx.client.workspaces.updateUserStatus(preview.request));
                } catch (err) {
                    if (!alreadyHasStatus(err, status)) throw err;
                    return successResult(
                        "clockify_users_set_status",
                        { userId, status, unchanged: true },
                        { workspaceId, userId, status },
                        { entity: "workspace_member", ids: { workspaceId, userId } },
                    );
                }
                return successResult(
                    "clockify_users_set_status",
                    workspace,
                    {
                        workspaceId: preview.request.workspaceId,
                        userId: preview.request.userId,
                        status: preview.request.status,
                    },
                    writeReceipt("updated", "workspace_member", preview.request.userId, {
                        ids: {
                            workspaceId: preview.request.workspaceId,
                            userId: preview.request.userId,
                        },
                    }),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_users_set_member_rate",
        {
            title: "Set a workspace member's rate",
            description:
                "Set a user's workspace-level hourly (billable) or cost rate — the Team-section rate that applies across the workspace. Amount is in MAJOR units (e.g. 75 = $75.00); Clockify stores integer minor units.",
            inputSchema: {
                userId: z.string().min(1),
                rateKind: z
                    .enum(["HOURLY", "COST"])
                    .describe("HOURLY = billable rate; COST = internal cost rate."),
                amount: zNumberLike(z.number()).describe(
                    "Rate in major units, e.g. 75 for $75/hr.",
                ),
                since: z.string().optional().describe("Effective-from date (ISO)."),
            },
            idempotent: true,
        },
        {
            preview: (args) => {
                const amountMinor = toMinor(args.amount, "major");
                const request = {
                    workspaceId: ctx.workspaceId,
                    userId: args.userId,
                    amount: amountMinor,
                    ...(args.since ? { since: args.since } : {}),
                };
                return {
                    rateKind: args.rateKind,
                    amountMajor: args.amount,
                    amountMinor,
                    request,
                };
            },
            execute: async (preview) => {
                const updated =
                    preview.rateKind === "COST"
                        ? await dispatchedWrite(ctx.client.workspaces.updateUserCostRate(
                              preview.request satisfies ClockifyApi.UpdateUserCostRateWorkspacesRequest,
                          ))
                        : await dispatchedWrite(ctx.client.workspaces.updateUserHourlyRate(
                              preview.request satisfies ClockifyApi.UpdateUserHourlyRateWorkspacesRequest,
                          ));
                return successResult(
                    "clockify_users_set_member_rate",
                    updated,
                    {
                        workspaceId: preview.request.workspaceId,
                        userId: preview.request.userId,
                        rateKind: preview.rateKind,
                        amountMajor: preview.amountMajor,
                        amountMinor: preview.amountMinor,
                    },
                    writeReceipt("updated", "workspace_member", preview.request.userId),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_users_invite",
        {
            title: "Invite a user to the workspace",
            description:
                "Add (invite) a user to the workspace by email — privileged. By default Clockify also sends an invitation email to that outside address (sendEmail:false skips it).",
            inputSchema: {
                email: z.string().min(1),
                sendEmail: z
                    .boolean()
                    .default(true)
                    .optional()
                    .describe("Send the invitation email (default true)."),
            },
        },
        {
            preview: (args) => ({
                email: args.email,
                request: {
                    workspaceId: ctx.workspaceId,
                    "send-email": (args.sendEmail ?? true) ? ("true" as const) : ("false" as const),
                    email: args.email,
                },
            }),
            execute: async (preview) => {
                const workspace = await dispatchedWrite(ctx.client.workspaces.addUser(preview.request));
                return successResult(
                    "clockify_users_invite",
                    workspace,
                    { workspaceId: preview.request.workspaceId },
                    writeReceipt("created", "workspace_member", { name: preview.email }),
                );
            },
        },
    );

    defineTool(
        server,
        "clockify_member_profile_update",
        {
            title: "Update a member profile",
            description:
                "Update one user's member profile (name, image, week start, work capacity, working days) by user ID.",
            inputSchema: {
                userId: z.string().min(1),
                name: z.string().optional(),
                imageUrl: z.string().optional(),
                removeProfileImage: z.boolean().optional(),
                weekStart: z.enum(DAYS_OF_WEEK).optional().describe("Week start day, e.g. MONDAY."),
                workCapacity: z.string().optional().describe("ISO-8601 duration, e.g. PT8H."),
                workingDays: z
                    .array(z.enum(DAYS_OF_WEEK))
                    .optional()
                    .describe("Day enum strings, e.g. [MONDAY, TUESDAY]."),
            },
            idempotent: true,
        },
        async (args) => {
            const { userId, ...fields } = args;
            const body: ClockifyRequestBody<ClockifyApi.UpdateMemberProfilesRequest> = defined(fields);
            if (Object.keys(body).length === 0) {
                throw new Error("at least one member profile field is required");
            }
            const updated = await dispatchedWrite(ctx.client.memberProfiles.update({
                workspaceId: ctx.workspaceId,
                userId,
                body,
            }));
            return successResult(
                "clockify_member_profile_update",
                updated,
                { workspaceId: ctx.workspaceId, userId },
                writeReceipt("updated", "member_profile", userId),
            );
        },
    );

    defineTool(
        server,
        "clockify_workspace_settings",
        {
            title: "Read workspace settings",
            description:
                "Read the pinned workspace's own record, including its settings block — time-tracking rules, rounding, defaults, and feature toggles. Read-only: there is no matching write tool. Use it to explain why a write was rejected before retrying.",
            inputSchema: {},
            idempotent: true,
        },
        async () => {
            const workspace = await ctx.client.workspaces.get({ workspaceId: ctx.workspaceId });
            return successResult("clockify_workspace_settings", workspace, {
                workspaceId: ctx.workspaceId,
            });
        },
    );
}
