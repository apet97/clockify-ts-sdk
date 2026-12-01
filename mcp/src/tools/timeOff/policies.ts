/**
 * Time-off policy tools — the rules that requests and balances hang off.
 * Wraps `client.timeOffPolicies.{list, get, create, update, updateStatus}`.
 *
 * The update path is a read-then-replace: PUT replaces the whole policy, so
 * the module rebuilds a complete body from the current policy and applies the
 * caller's patch on top. The `policy*` helpers below do that reconstruction
 * and reject a current policy the API cannot round-trip.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import type { ClockifyApi } from "clockify-sdk-ts-115/requests";
import { resolveGroupRefs, resolveUserRefs } from "clockify-sdk-ts-115/resolve";
import { timeOffPolicyUpdate } from "clockify-sdk-ts-115/updates";
import { z } from "zod";

import { zNumberLike, zStringList } from "../../arg-shapes.js";
import type { Context } from "../../client.js";
import { dispatchedWrite, defineGuardedTool, defineTool, entityId, successResult, writeReceipt } from "../../result.js";
import { clarifyResult } from "../resolve-clarify.js";
import { listGroupRefs, userRefHelpers } from "../user-refs.js";

function policyScope(ids: string[]): ClockifyApi.PoliciesUserIdsSchema {
    return { contains: "CONTAINS", ids: [...ids], status: "ACTIVE" };
}

export function registerTimeOffPoliciesTools(server: McpServer, ctx: Context): void {
    const { listUsers, meUserId } = userRefHelpers(ctx);
    const listGroups = () => listGroupRefs(ctx);

    defineTool(
        server,
        "clockify_time_off_policies_list",
        {
            title: "List time-off policies",
            description: "List time-off policies in the workspace with bounded pagination.",
            inputSchema: {
                page: zNumberLike(z.number().int().min(1).default(1)).optional(),
                pageSize: zNumberLike(z.number().int().min(1).max(200).default(50)).optional(),
            },
            idempotent: true,
        },
        async (args) => {
            // The generated ListTimeOffPolicies type declares `page` as a string
            // (the GET serializes page/page-size to the query string, NOT a body
            // whitelist, so kebab `page-size` is correct and the wire form is
            // identical). Live-verified 200 honoring page-size (2026-06-18).
            const req: ClockifyApi.ListTimeOffPoliciesRequest = {
                workspaceId: ctx.workspaceId,
                page: String(args.page ?? 1),
                "page-size": args.pageSize ?? 50,
            };
            const items = await ctx.client.timeOffPolicies.list(req);
            return successResult("clockify_time_off_policies_list", items, {
                workspaceId: ctx.workspaceId,
                count: items.length,
            });
        },
    );

    defineTool(
        server,
        "clockify_time_off_policies_get",
        {
            title: "Get a time-off policy",
            description: "Fetch one time-off policy by ID from the pinned workspace.",
            inputSchema: { policyId: z.string().min(1) },
            idempotent: true,
        },
        async (args) => {
            const policy = await ctx.client.timeOffPolicies.get({
                workspaceId: ctx.workspaceId,
                policyId: args.policyId,
            });
            return successResult("clockify_time_off_policies_get", policy, {
                workspaceId: ctx.workspaceId,
                policyId: args.policyId,
            });
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_time_off_policies_create",
        {
            title: "Create a time-off policy",
            description:
                "Create a new time-off policy with optional approval and balance settings.",
            inputSchema: {
                name: z.string().min(1),
                timeUnit: z.enum(["DAYS", "HOURS"]).optional(),
                negativeBalanceAllowed: z.boolean().optional(),
                requiresApproval: z
                    .boolean()
                    .default(false)
                    .describe("Whether time-off requests under this policy need approval."),
                userIds: zStringList(z.array(z.string()))
                    .optional()
                    .describe("Apply to these users (sent as a CONTAINS filter)."),
                userGroupIds: zStringList(z.array(z.string()))
                    .optional()
                    .describe("Apply to these user groups (sent as a CONTAINS filter)."),
            },
        },
        {
            preview: async (args) => {
                let resolvedUserIds = args.userIds;
                let resolvedGroupIds = args.userGroupIds;
                if (args.userIds?.length) {
                    const r = await resolveUserRefs(args.userIds, {
                        verb: "apply the policy to",
                        meUserId: await meUserId(args.userIds),
                        listUsers,
                        verifyIds: true,
                    });
                    if (!r.ok)
                        return clarifyResult(
                            "clockify_time_off_policies_create",
                            "userIds",
                            "user",
                            r.clarify,
                        );
                    resolvedUserIds = r.userIds;
                }
                if (args.userGroupIds?.length) {
                    const r = await resolveGroupRefs(args.userGroupIds, {
                        verb: "apply the policy to",
                        listGroups,
                    });
                    if (!r.ok)
                        return clarifyResult(
                            "clockify_time_off_policies_create",
                            "userGroupIds",
                            "group",
                            r.clarify,
                        );
                    resolvedGroupIds = r.groupIds;
                }
                // `approve` is wire-required: omitting it returns 400 "must not
                // be null" regardless of how the assignees are shaped.
                const request: ClockifyApi.CreateTimeOffPolicyRequest = {
                    name: args.name,
                    workspaceId: ctx.workspaceId,
                    approve: { requiresApproval: args.requiresApproval },
                };
                if (args.timeUnit !== undefined) request.timeUnit = args.timeUnit;
                if (args.negativeBalanceAllowed !== undefined)
                    request.allowNegativeBalance = args.negativeBalanceAllowed;
                if (resolvedUserIds !== undefined) request.users = policyScope(resolvedUserIds);
                if (resolvedGroupIds !== undefined)
                    request.userGroups = policyScope(resolvedGroupIds);
                return {
                    action: "create",
                    entity: "time_off_policy",
                    name: args.name,
                    request,
                };
            },
            execute: async (preview) => {
                const created = await dispatchedWrite(ctx.client.timeOffPolicies.create(preview.request));
                return successResult(
                    "clockify_time_off_policies_create",
                    created,
                    { workspaceId: preview.request.workspaceId },
                    writeReceipt("created", "time_off_policy", {
                        id: entityId(created),
                        name: preview.name,
                    }),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_time_off_policies_update",
        {
            title: "Update a time-off policy",
            description:
                "Update one time-off policy by ID. Reads the policy then replaces it (PUT semantics), preserving untouched fields and the user/group scope.",
            inputSchema: {
                policyId: z.string().min(1),
                name: z.string().min(1).optional(),
                negativeBalanceAllowed: z.boolean().optional(),
                userIds: zStringList(z.array(z.string()))
                    .optional()
                    .describe("Replace the scope with these users."),
                userGroupIds: zStringList(z.array(z.string()))
                    .optional()
                    .describe("Replace the scope with these user groups."),
            },
            idempotent: true,
        },
        {
            preview: async (args) => {
                // Resolve the EXPLICIT replacement scope before reconstructing
                // the replacement request. Stored execution does no resolution.
                let resolvedUserIds = args.userIds;
                let resolvedGroupIds = args.userGroupIds;
                if (args.userIds?.length) {
                    const r = await resolveUserRefs(args.userIds, {
                        verb: "apply the policy to",
                        meUserId: await meUserId(args.userIds),
                        listUsers,
                        verifyIds: true,
                    });
                    if (!r.ok)
                        return clarifyResult(
                            "clockify_time_off_policies_update",
                            "userIds",
                            "user",
                            r.clarify,
                        );
                    resolvedUserIds = r.userIds;
                }
                if (args.userGroupIds?.length) {
                    const r = await resolveGroupRefs(args.userGroupIds, {
                        verb: "apply the policy to",
                        listGroups,
                    });
                    if (!r.ok)
                        return clarifyResult(
                            "clockify_time_off_policies_update",
                            "userGroupIds",
                            "group",
                            r.clarify,
                        );
                    resolvedGroupIds = r.groupIds;
                }
                const getRequest = {
                    workspaceId: ctx.workspaceId,
                    policyId: args.policyId,
                } satisfies ClockifyApi.GetTimeOffPoliciesRequest;
                const existing = await ctx.client.timeOffPolicies.get(getRequest);
                const patch = {
                    name: args.name,
                    allowNegativeBalance: args.negativeBalanceAllowed,
                    users: resolvedUserIds === undefined ? undefined : policyScope(resolvedUserIds),
                    userGroups: resolvedGroupIds === undefined ? undefined : policyScope(resolvedGroupIds),
                };
                const body = timeOffPolicyUpdate.body(existing, patch);
                if (timeOffPolicyUpdate.changed(existing, patch).length === 0) {
                    throw new Error("time-off policy update has no changes; provide a changed field.");
                }
                return {
                    action: "update",
                    entity: "time_off_policy",
                    id: args.policyId,
                    request: {
                        ...body,
                        workspaceId: ctx.workspaceId,
                        policyId: args.policyId,
                    } satisfies ClockifyApi.UpdateTimeOffPoliciesRequest,
                };
            },
            execute: async (preview) => {
                const updated = await dispatchedWrite(ctx.client.timeOffPolicies.update(preview.request));
                return successResult(
                    "clockify_time_off_policies_update",
                    updated,
                    {
                        workspaceId: preview.request.workspaceId,
                        policyId: preview.id,
                    },
                    writeReceipt("updated", "time_off_policy", preview.id),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_time_off_policies_archive",
        {
            title: "Archive or reactivate a time-off policy",
            description: "Toggle the archived state of a time-off policy.",
            inputSchema: {
                policyId: z.string().min(1),
                archived: z.boolean(),
            },
            idempotent: true,
        },
        {
            preview: (args) => ({
                action: args.archived ? "archive" : "reactivate",
                entity: "time_off_policy",
                id: args.policyId,
                request: {
                    workspaceId: ctx.workspaceId,
                    policyId: args.policyId,
                    body: { status: args.archived ? "ARCHIVED" : "ACTIVE" },
                } satisfies ClockifyApi.UpdateStatusTimeOffPoliciesRequest,
            }),
            execute: async (preview) => {
                const updated = await dispatchedWrite(ctx.client.timeOffPolicies.updateStatus(preview.request));
                return successResult(
                    "clockify_time_off_policies_archive",
                    updated,
                    {
                        workspaceId: preview.request.workspaceId,
                        policyId: preview.id,
                    },
                    writeReceipt("updated", "time_off_policy", preview.id),
                );
            },
        },
    );
}
