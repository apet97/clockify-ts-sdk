import type { ClockifyApi } from "@apet97/clockify115-sdk/requests";
import { timeOffPolicyUpdate, type TimeOffPolicyUpdateBody } from "@apet97/clockify115-sdk/updates";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { DEFAULT_PAGE_SIZE, zNumberLike, zPageSize, zStringList } from "../../arg-shapes.js";
import type { Context } from "../../client.js";
import { checkedWrite, dispatchedWrite, defineGuardedTool, defineTool, entityId, replacedFields, successResult, unchangedSincePreview, writeReceipt, type Warning } from "../../result.js";
import { keptFlags } from "../kept-flags.js";
import { pageWithMeta } from "../paging.js";
import { resolveAssignees } from "../user-refs.js";

function policyScope(ids: string[]): ClockifyApi.PoliciesUserIdsSchema {
    return { contains: "CONTAINS", ids: [...ids], status: "ACTIVE" };
}

/**
 * Clockify can answer 200 and apply the policy to other people than the update names: live-policies.json row 52 leaves out a
 * user that it does not know. The lists of a policy for everyone name everyone, so they are compared only for another one.
 */
function scopeNotKept(sent: TimeOffPolicyUpdateBody, stored: ClockifyApi.Policy): Warning[] {
    const flag = keptFlags(sent, stored, { everyoneIncludingNew: "Read the policy to see who it applies to." });
    if (flag.length > 0 || sent.everyoneIncludingNew) return flag;
    const lists = [["users", sent.users?.ids, stored.userIds], ["user groups", sent.userGroups?.ids, stored.userGroupIds]] as const;
    return lists.flatMap(([kind, ids, kept]) => {
        if (!ids || !kept || [...new Set(ids)].sort().join() === [...kept].sort().join()) return [];
        return [{ code: "value_not_kept", message: `Clockify did not keep the ${kind} that the update sent: the policy has ${kept.length} ${kind} now. Read the policy to see who it applies to.` }];
    });
}

export function registerTimeOffPoliciesTools(server: McpServer, ctx: Context): void {
    defineTool(
        server,
        "clockify_time_off_policies_list",
        {
            title: "List time-off policies",
            description: "List time-off policies in the workspace. Archived ones only with status.",
            inputSchema: {
                page: zNumberLike(z.number().int().min(1).default(1)).optional(),
                pageSize: zPageSize,
                status: z.enum(["ACTIVE", "ARCHIVED", "ALL"]).optional().describe("Default ACTIVE."),
            },
            idempotent: true,
        },
        async (args) => {
            const { page = 1, pageSize = DEFAULT_PAGE_SIZE, status } = args;
            const req: ClockifyApi.ListTimeOffPoliciesRequest = { workspaceId: ctx.workspaceId, page, "page-size": pageSize, ...(status && { status }) };
            const { items, meta } = await pageWithMeta(ctx.client.timeOffPolicies.list(req), { workspaceId: ctx.workspaceId, page, pageSize });
            return successResult("clockify_time_off_policies_list", items, { ...meta });
        },
    );

    defineTool(
        server,
        "clockify_time_off_policies_get",
        {
            title: "Get a time-off policy",
            description: "Fetch one time-off policy by ID.",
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
                "Create a time-off policy with optional approval and balance settings. Needs userIds or userGroupIds.",
            inputSchema: {
                name: z.string().min(1),
                timeUnit: z.enum(["DAYS", "HOURS"]),
                negativeBalanceAllowed: z.boolean().optional(),
                requiresApproval: z
                    .boolean()
                    .default(false)
                    .describe("Whether time-off requests under this policy need approval."),
                userIds: zStringList(z.array(z.string()))
                    .optional()
                    .describe("Apply to these users."),
                userGroupIds: zStringList(z.array(z.string()))
                    .optional()
                    .describe("Apply to these user groups."),
            },
        },
        {
            preview: async (args) => {
                const assignees = await resolveAssignees(
                    ctx,
                    "clockify_time_off_policies_create",
                    "apply the policy to",
                    args,
                );
                if (!assignees.ok) return assignees.result;
                const request: ClockifyApi.CreateTimeOffPolicyRequest = {
                    name: args.name,
                    workspaceId: ctx.workspaceId,
                    timeUnit: args.timeUnit,
                    approve: { requiresApproval: args.requiresApproval },
                };
                if (args.negativeBalanceAllowed !== undefined)
                    request.allowNegativeBalance = args.negativeBalanceAllowed;
                if (assignees.userIds !== undefined) request.users = policyScope(assignees.userIds);
                if (assignees.userGroupIds !== undefined)
                    request.userGroups = policyScope(assignees.userGroupIds);
                return {
                    action: "create",
                    entity: "time_off_policy",
                    name: args.name,
                    request,
                };
            },
            execute: async (preview) => {
                const created = await dispatchedWrite(() => ctx.client.timeOffPolicies.create(preview.request));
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
                hasExpiration: z
                    .boolean()
                    .describe("Whether the policy's balance expires. Replaced and never returned: ask the user if you do not know."),
                name: z.string().min(1).optional(),
                negativeBalanceAllowed: z.boolean().optional(),
                userIds: zStringList(z.array(z.string()))
                    .optional()
                    .describe("Replace the users; named groups stay."),
                userGroupIds: zStringList(z.array(z.string()))
                    .optional()
                    .describe("Replace the user groups; named users stay."),
            },
            idempotent: true,
        },
        {
            preview: async (args) => {
                const assignees = await resolveAssignees(
                    ctx,
                    "clockify_time_off_policies_update",
                    "apply the policy to",
                    args,
                );
                if (!assignees.ok) return assignees.result;
                const getRequest = {
                    workspaceId: ctx.workspaceId,
                    policyId: args.policyId,
                } satisfies ClockifyApi.GetTimeOffPoliciesRequest;
                const existing = await ctx.client.timeOffPolicies.get(getRequest);
                const patch = {
                    hasExpiration: args.hasExpiration,
                    name: args.name,
                    allowNegativeBalance: args.negativeBalanceAllowed,
                    users: assignees.userIds === undefined ? undefined : policyScope(assignees.userIds),
                    userGroups: assignees.userGroupIds === undefined ? undefined : policyScope(assignees.userGroupIds),
                };
                const body = timeOffPolicyUpdate.body(existing, patch);
                return {
                    action: "update",
                    entity: "time_off_policy",
                    id: args.policyId,
                    request: {
                        ...body,
                        workspaceId: ctx.workspaceId,
                        policyId: args.policyId,
                    } satisfies ClockifyApi.UpdateTimeOffPoliciesRequest,
                    patch,
                    baseline: replacedFields(timeOffPolicyUpdate.body, existing, patch),
                };
            },
            execute: async (preview) => {
                const updated = await checkedWrite(
                    () => unchangedSincePreview("time-off policy", preview.id, preview.baseline, async () =>
                        replacedFields(timeOffPolicyUpdate.body, await ctx.client.timeOffPolicies.get({ workspaceId: ctx.workspaceId, policyId: preview.id }), preview.patch)),
                    () => ctx.client.timeOffPolicies.update(preview.request),
                );
                return successResult(
                    "clockify_time_off_policies_update",
                    updated,
                    {
                        workspaceId: preview.request.workspaceId,
                        policyId: preview.id,
                    },
                    writeReceipt("updated", "time_off_policy", preview.id, { warnings: scopeNotKept(preview.request, updated) }),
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
                const updated = await dispatchedWrite(() => ctx.client.timeOffPolicies.updateStatus(preview.request));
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
