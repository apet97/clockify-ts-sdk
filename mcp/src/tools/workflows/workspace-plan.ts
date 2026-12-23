import { capabilityActions, parseCapabilityEntity } from "@apet97/clockify115-sdk/capabilities";
import { MutationPlanError, parseWorkspaceChanges, type WorkspaceChange, type WorkspacePlan } from "@apet97/clockify115-sdk/plan";
import type { Workspace } from "@apet97/clockify115-sdk/scoped-client";
import { loadWorkspaceCaller } from "@apet97/clockify115-sdk/workspace-access";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import type { Context } from "../../client.js";
import { defineGuardedTool, defineTool, InvalidToolArguments, successResult } from "../../result.js";
import { authorizeToolRequest, type ToolName } from "../../tool-authorization.js";
import { GuidedError } from "../../workspace-diagnostics.js";

import { executeReviewedPlan, summarizePlan } from "./plan-result.js";
import { planChange } from "./plan.js";
import { runWorkflow } from "./run.js";

const requiredTools = {
    "timeEntries.create": ["clockify_entries_log"], "timeEntries.update": ["clockify_entries_update", "clockify_entries_get"],
    "timeEntries.delete": ["clockify_entries_delete", "clockify_entries_get"],
    "projects.create": ["clockify_projects_create"], "projects.update": ["clockify_projects_update", "clockify_projects_get"],
    "projects.delete": ["clockify_projects_delete", "clockify_projects_get"],
    "tasks.create": ["clockify_tasks_create", "clockify_projects_get"],
    "tasks.update": ["clockify_tasks_update", "clockify_tasks_get", "clockify_projects_get"],
    "tasks.delete": ["clockify_tasks_delete", "clockify_tasks_get", "clockify_projects_get"],
    "clients.create": ["clockify_clients_create"], "clients.update": ["clockify_clients_update", "clockify_clients_get"],
    "clients.delete": ["clockify_clients_delete", "clockify_clients_get"],
    "tags.create": ["clockify_tags_create"], "tags.update": ["clockify_tags_update", "clockify_tags_get"],
    "tags.delete": ["clockify_tags_delete", "clockify_tags_get"],
} as const satisfies Record<WorkspaceChange["action"], readonly ToolName[]>;

async function workspace(server: McpServer, ctx: Context) {
    for (const tool of ["clockify_status", "clockify_workspace_settings", "clockify_users_list"] as const) {
        await authorizeToolRequest(server, tool);
    }
    const { context } = await loadWorkspaceCaller(ctx.client, ctx.workspaceId);
    return ctx.client.workspace(ctx.workspaceId).withContext(context);
}

async function prepare(server: McpServer, ctx: Context, value: unknown, apply: boolean) {
    const changes = parseInput(() => parseWorkspaceChanges(value));
    const tools = new Set<ToolName>();
    for (const change of changes) {
        const [write, ...reads] = requiredTools[change.action];
        for (const read of reads) tools.add(read);
        if (change.action.startsWith("timeEntries.")) {
            const fields = change.body ?? change.patch;
            if (!change.body || "projectId" in change.body && change.body.projectId) tools.add("clockify_projects_get");
            if (!fields || change.patch || "taskId" in fields && fields.taskId) tools.add("clockify_tasks_get");
        }
        if (!apply) continue;
        tools.add(write);
        if (change.action === "projects.create") {
            const { tasks, memberships, estimate } = change.body;
            if (tasks?.length) tools.add("clockify_tasks_create");
            if (tasks?.some(task => task.hourlyRate || task.costRate)) tools.add("clockify_tasks_set_rate");
            if (memberships?.length) tools.add("clockify_projects_memberships_update");
            if (memberships?.some(member => member.hourlyRate)) tools.add("clockify_projects_set_member_rate");
            if (estimate) tools.add("clockify_projects_estimates_update");
        }
    }
    for (const tool of tools) await authorizeToolRequest(server, tool);
    const ws = await workspace(server, ctx);
    try {
        const plan = await ws.plan(changes);
        await refuseSpentKeys(ws, plan);
        return { ws, plan };
    } catch (error) {
        if (error instanceof MutationPlanError || error instanceof TypeError) throw new InvalidToolArguments(error.message);
        throw error;
    }
}

/**
 * The journal of the session skips a key that was applied, and refuses one that another change used. Both would come only
 * after the confirmation of a diff that promises a write. A finished change of a batch that is sent again passes: its
 * record is as planned.
 */
async function refuseSpentKeys(ws: Workspace, plan: WorkspacePlan): Promise<void> {
    const spent: string[] = [];
    for (const { change: { key }, kind, journalKey, fingerprint, existing } of plan.items) {
        const record = await ws.planJournal.read(journalKey);
        if (record && record.fingerprint !== fingerprint) spent.push(`${JSON.stringify(key)} (for another change)`);
        else if (record?.state === "committed" && (kind === "create" ? existing && !existing.includes(record.entityId ?? "") : kind !== "unchanged")) {
            spent.push(`${JSON.stringify(key)} (applied, and the record was changed or deleted since)`);
        }
    }
    if (spent.length === 0) return;
    throw new GuidedError("conflict", `Already used in this session: key ${spent.join(", ")}. Nothing was sent.`, {
        hint: "Give a change that you want to make now a new key. Leave out a change that is done.", retryable: false,
    });
}

function parseInput<T>(read: () => T): T {
    try {
        return read();
    } catch (err) {
        throw new InvalidToolArguments(err instanceof Error ? err.message : "Invalid SDK input.");
    }
}

const changes = z.array(z.looseObject({})).min(1)
    .describe("Each change has key, action and optional path, body or patch. A key names one change for the whole session: use a new key for each new change.");
const replan = "Run clockify_plan_change with the same changes and review the new diff.";
type Review = { changes: unknown; plan_id: string; budget: number };

function verify({ plan_id, budget }: Review, plan: WorkspacePlan): void {
    if (plan_id !== plan.id) {
        throw new GuidedError("conflict", "The caller, workspace, changes or evidence no longer match the reviewed plan.", { hint: replan });
    }
    if (plan.counts.restricted) {
        throw new GuidedError("invalid_request", "The SDK restricted one or more changes.", { hint: "Resolve the restrictions. " + replan });
    }
    if (budget < plan.counts.mutations) throw new InvalidToolArguments("Budget must cover the entire plan.");
}

export function registerPlanTools(server: McpServer, ctx: Context): void {
    defineTool(server, "clockify_can", {
        title: "Check permission",
        description: "Check a dotted SDK action as the current caller. Optional entity facts narrow the question. Unknown gives no permission.",
        inputSchema: { action: z.string(), entity: z.looseObject({}).optional() },
    }, async args => {
        const action = capabilityActions.find(name => name === args.action);
        if (!action) throw new InvalidToolArguments("Expected an SDK action such as projects.create.");
        const entity = args.entity && parseInput(() => parseCapabilityEntity(args.entity));
        const ws = await workspace(server, ctx);
        return successResult("clockify_can", ws.can(action, entity ? { entity } : {}), { workspaceId: ctx.workspaceId, action });
    });

    defineTool(server, "clockify_plan_change", {
        title: "Plan a change",
        description: "Read-only. Get steps for a goal offline, or preview SDK changes on this workspace.",
        inputSchema: { goal: z.string().min(1).optional(), entity: z.string().optional(), changes: changes.optional() },
    }, async args => {
        if (args.goal && !args.changes) {
            const query = { goal: args.goal, ...(args.entity !== undefined && { entity: args.entity }) };
            return runWorkflow("clockify_plan_change", query, () => planChange(ctx, query));
        }
        if (!args.changes || args.goal !== undefined || args.entity !== undefined) {
            throw new InvalidToolArguments("Supply either goal with optional entity, or changes.");
        }
        const { plan } = await prepare(server, ctx, args.changes, false);
        return successResult("clockify_plan_change", summarizePlan(plan), { workspaceId: ctx.workspaceId }, {
            entity: "plan", ids: { workspaceId: ctx.workspaceId, planId: plan.id },
            next: plan.counts.restricted || !plan.counts.mutations ? [] : [{
                tool: "clockify_apply_plan",
                reason: "Preview the exact changes. Check the budget and any unknown permissions before confirming.",
                args: { changes: args.changes, plan_id: plan.id, budget: plan.counts.mutations, dry_run: true },
            }],
        });
    });

    defineGuardedTool(server, ctx, "clockify_apply_plan", {
        title: "Apply SDK plan",
        description: "Review clockify_plan_change changes, then confirm once. Budget all mutations. Inspect partial results.",
        inputSchema: { changes, plan_id: z.string().regex(/^[a-f0-9]{64}$/), budget: z.number().int().nonnegative() },
    }, {
        preview: async args => {
            const { plan } = await prepare(server, ctx, args.changes, true);
            verify(args, plan);
            return { ...args, review: summarizePlan(plan) };
        },
        execute: async preview => {
            const { ws, plan } = await prepare(server, ctx, preview.changes, true);
            verify(preview, plan);
            return executeReviewedPlan(ws, plan, preview.budget);
        },
    });
}
