import { readPage } from "@apet97/clockify115-sdk/iter";
import type { ClockifyApi } from "@apet97/clockify115-sdk/requests";
import { resolveUserFilter, resolveUserRefs } from "@apet97/clockify115-sdk/resolve";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { DEFAULT_PAGE_SIZE, zNumberLike, zPageSize, zStringList } from "../../arg-shapes.js";
import type { Context } from "../../client.js";
import { dispatchedWrite, defineGuardedTool, defineTool, successResult } from "../../result.js";
import { pageMeta } from "../paging.js";
import { clarifyResult } from "../resolve-clarify.js";
import { userRefHelpers } from "../user-refs.js";
import { resolvePolicyId } from "../workflows/resolve.js";

export function registerTimeOffBalancesTools(server: McpServer, ctx: Context): void {
    const { listUsers, meUserId } = userRefHelpers(ctx);

    defineTool(
        server,
        "clockify_time_off_balances_list",
        {
            title: "List balances for a policy",
            description: "List user balances for a time-off policy. data.count is the number of people in the policy.",
            inputSchema: {
                policyId: z.string().min(1),
                page: zNumberLike(z.number().int().min(1).default(1)).optional(),
                pageSize: zPageSize,
            },
            idempotent: true,
        },
        async (args) => {
            const { policyId, page = 1, pageSize = DEFAULT_PAGE_SIZE } = args;
            const { data, lastPageHeader } = await readPage(
                ctx.client.balances.listForPolicy({ workspaceId: ctx.workspaceId, policyId, page, "page-size": pageSize }),
            );
            return successResult("clockify_time_off_balances_list", data, {
                ...pageMeta({ workspaceId: ctx.workspaceId, page, pageSize }, data.balances?.length ?? 0, lastPageHeader), policyId,
            });
        },
    );

    defineTool(
        server,
        "clockify_time_off_balance_for_user",
        {
            title: "Get a user's time-off balance",
            description: "Fetch a single user's time-off balance across policies.",
            inputSchema: {
                userId: z.string().min(1),
                page: zNumberLike(z.number().int().min(1).default(1)).optional(),
                pageSize: zPageSize,
            },
            idempotent: true,
        },
        async (args) => {
            const filter = await resolveUserFilter(args.userId, {
                verb: "fetch the time-off balance for",
                meUserId: await meUserId(args.userId),
                listUsers,
            });
            if (!filter.ok)
                return clarifyResult(
                    "clockify_time_off_balance_for_user",
                    "userId",
                    "user",
                    filter.clarify,
                );
            const userId = filter.userId ?? args.userId;
            const { page = 1, pageSize = DEFAULT_PAGE_SIZE } = args;
            const { data, lastPageHeader } = await readPage(
                ctx.client.balances.getForUser({ workspaceId: ctx.workspaceId, userId, page, "page-size": pageSize }),
            );
            return successResult("clockify_time_off_balance_for_user", data, {
                ...pageMeta({ workspaceId: ctx.workspaceId, page, pageSize }, data.balances?.length ?? 0, lastPageHeader), userId,
            });
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_time_off_balances_update",
        {
            title: "Adjust time-off balances",
            description:
                "Add `value` to the balance of each selected user, in the time-off policy's configured unit; it does not set the balance to `value`. A negative value lowers the balance, at most to 0. Read the policy and the current balances first when the unit or the amount is uncertain.",
            inputSchema: {
                policyId: z
                    .string()
                    .min(1)
                    .describe("Policy id (24-hex) or exact policy name."),
                userIds: zStringList(z.array(z.string().min(1)).min(1)).describe(
                    "One or more workspace user ids, exact names, emails, or `me`.",
                ),
                value: zNumberLike(z.number()).describe(
                    "Amount to add to each balance, in the selected policy's configured unit. To reach a target balance, send the difference.",
                ),
                note: z.string().min(1).describe("Required audit explanation for the adjustment."),
            },
        },
        {
            preview: async (args) => {
                const policyId = await resolvePolicyId(ctx, args.policyId);
                const requestedEmails = new Set(
                    args.userIds.map((value) => value.trim().toLowerCase()),
                );
                const users = await resolveUserRefs(args.userIds, {
                    verb: "adjust time-off balances for",
                    meUserId: await meUserId(args.userIds),
                    listUsers: async () =>
                        (await listUsers()).map((user) =>
                            user.email && requestedEmails.has(user.email.trim().toLowerCase())
                                ? { ...user, name: user.email }
                                : user,
                        ),
                    verifyIds: true,
                });
                if (!users.ok) {
                    return clarifyResult(
                        "clockify_time_off_balances_update",
                        "userIds",
                        "user",
                        users.clarify,
                    );
                }
                const request = {
                    workspaceId: ctx.workspaceId,
                    policyId,
                    note: args.note,
                    userIds: users.userIds,
                    value: args.value,
                } satisfies ClockifyApi.UpdateBalancesRequest;
                return {
                    action: "update",
                    entity: "time_off_balance_adjustment",
                    policyId,
                    userIds: users.userIds,
                    value: args.value,
                    effect: `Adds ${args.value} to the current balance of each user; it does not set the balance to ${args.value}.`,
                    request,
                };
            },
            execute: async (preview) => {
                await dispatchedWrite(() => ctx.client.balances.update(preview.request));
                const { policyId, userIds, value } = preview;
                return successResult(
                    "clockify_time_off_balances_update",
                    { updated: true, policyId, userIds, value },
                    {
                        workspaceId: preview.request.workspaceId,
                        policyId,
                        affectedUserCount: userIds.length,
                    },
                    {
                        entity: "time_off_balance_adjustment",
                        ids: { workspaceId: preview.request.workspaceId, policyId },
                        warnings: [
                            {
                                code: "balance_ids_unavailable",
                                message:
                                    "The balances were updated, but the API returns no balance record ids. Use the policy and affected user ids to verify the result.",
                            },
                        ],
                        next: [
                            {
                                tool: "clockify_time_off_balances_list",
                                args: { policyId },
                                reason: "Verify the resulting balances for this policy.",
                            },
                        ],
                    },
                );
            },
        },
    );
}
