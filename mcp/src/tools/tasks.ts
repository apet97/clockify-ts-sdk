import { toMinor } from "@apet97/clockify115-sdk/money";
import { type ClockifyApi } from "@apet97/clockify115-sdk/requests";
import { taskUpdate } from "@apet97/clockify115-sdk/updates";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { zNumberLike, zStringList } from "../arg-shapes.js";
import type { Context } from "../client.js";
import { dispatchedWrite, deleteAfterUpdateError, defineGuardedTool, defineTool, entityId, replacedFields, successResult, unchangedSincePreview, writeReceipt } from "../result.js";
import { isForbidden } from "../workspace-diagnostics.js";

import { pageMeta, pageWithMeta } from "./paging.js";
import { tasksOfProject } from "./workflows/resolve.js";

export function registerTasksTools(server: McpServer, ctx: Context): void {
    defineTool(
        server,
        "clockify_tasks_list",
        {
            title: "List tasks",
            description:
                "List tasks for a project.",
            inputSchema: {
                projectId: z.string().min(1),
                page: zNumberLike(z.number().int().min(1).default(1)).optional(),
                pageSize: zNumberLike(z.number().int().min(1).max(200).default(50)).optional(),
                name: z.string().optional(),
            },
            idempotent: true,
        },
        async (args) => {
            const page = args.page ?? 1;
            const pageSize = args.pageSize ?? 50;
            const req: ClockifyApi.ListTasksRequest = {
                workspaceId: ctx.workspaceId,
                projectId: args.projectId,
                page,
                "page-size": pageSize,
            };
            if (args.name) req.name = args.name;
            const { items: tasks, meta } = await pageWithMeta(ctx.client.tasks.list(req), {
                workspaceId: ctx.workspaceId,
                page,
                pageSize,
            }).catch(async (err: unknown) => {
                // "Access projects information" off closes this route to the role; the project read still carries the tasks.
                const embedded = isForbidden(err) ? await tasksOfProject(ctx, args.projectId).catch(() => undefined) : undefined;
                if (!embedded) throw err;
                const wanted = args.name?.toLowerCase();
                const named = embedded.filter((task) => {
                    const name = (task as { name?: unknown }).name;
                    return !wanted || (typeof name === "string" && name.toLowerCase().includes(wanted));
                });
                const items = named.slice((page - 1) * pageSize, page * pageSize) as ClockifyApi.Task[];
                return { items, meta: pageMeta({ workspaceId: ctx.workspaceId, page, pageSize }, items.length, page * pageSize >= named.length) };
            });
            return successResult("clockify_tasks_list", tasks, {
                ...meta,
                projectId: args.projectId,
            });
        },
        "Verify the projectId exists in this workspace.",
    );

    defineTool(
        server,
        "clockify_tasks_create",
        {
            title: "Create a task",
            description: "Create a task under one project with optional estimate and assignees.",
            inputSchema: {
                projectId: z.string().min(1),
                name: z.string().min(1),
                estimate: z.string().optional().describe("ISO-8601 duration, e.g. PT8H."),
                assigneeIds: zStringList(z.array(z.string())).optional(),
            },
        },
        async (args) => {
            const req: ClockifyApi.TaskCreateRequest = {
                workspaceId: ctx.workspaceId,
                projectId: args.projectId,
                body: {
                    name: args.name,
                    ...(args.estimate ? { estimate: args.estimate } : {}),
                    ...(args.assigneeIds ? { assigneeIds: args.assigneeIds } : {}),
                },
            };
            const task = await dispatchedWrite(ctx.client.tasks.create(req));
            const taskId = entityId(task);
            return successResult(
                "clockify_tasks_create",
                task,
                {
                    workspaceId: ctx.workspaceId,
                    projectId: args.projectId,
                },
                writeReceipt(
                    "created",
                    "task",
                    { id: taskId, name: args.name },
                    {
                        next: [
                            {
                                tool: "clockify_log_work",
                                args: {
                                    project_id: args.projectId,
                                    ...(taskId ? { task_id: taskId } : {}),
                                },
                                reason: "Log finished work against the new task.",
                            },
                        ],
                    },
                ),
            );
        },
    );

    defineTool(
        server,
        "clockify_tasks_get",
        {
            title: "Get a task",
            description: "Fetch one task by project ID and task ID.",
            inputSchema: {
                projectId: z.string().min(1),
                taskId: z.string().min(1),
            },
            idempotent: true,
        },
        async (args) => {
            const task = await ctx.client.tasks.get({
                workspaceId: ctx.workspaceId,
                projectId: args.projectId,
                taskId: args.taskId,
            });
            return successResult("clockify_tasks_get", task, {
                workspaceId: ctx.workspaceId,
                projectId: args.projectId,
                taskId: args.taskId,
            });
        },
    );

    defineTool(
        server,
        "clockify_tasks_update",
        {
            title: "Update a task",
            description:
                "Update task metadata such as name, status, estimate, billing, or assignees.",
            inputSchema: {
                projectId: z.string().min(1),
                taskId: z.string().min(1),
                name: z.string().min(1).optional(),
                billable: z.boolean().optional(),
                estimate: z.string().optional(),
                status: z.enum(["ACTIVE", "DONE"]).optional().describe("ACTIVE | DONE."),
                assigneeIds: zStringList(z.array(z.string())).optional(),
            },
            idempotent: true,
        },
        async (args) => {
            const current = await ctx.client.tasks.get({
                workspaceId: ctx.workspaceId,
                projectId: args.projectId,
                taskId: args.taskId,
            });
            const patch = {
                name: args.name,
                billable: args.billable,
                estimate: args.estimate,
                status: args.status,
                assigneeIds: args.assigneeIds,
            };
            const body = taskUpdate.body(current, patch);
            if (taskUpdate.changed(current, patch).length === 0) {
                throw new TypeError("Task update is a no-op; provide at least one changed field.");
            }
            const req: ClockifyApi.UpdateTasksRequest = {
                body,
                workspaceId: ctx.workspaceId,
                projectId: args.projectId,
                taskId: args.taskId,
            };
            const updated = await dispatchedWrite(ctx.client.tasks.update(req));
            return successResult(
                "clockify_tasks_update",
                updated,
                {
                    workspaceId: ctx.workspaceId,
                    projectId: args.projectId,
                    taskId: args.taskId,
                },
                writeReceipt("updated", "task", args.taskId),
            );
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_tasks_delete",
        {
            title: "Delete a task",
            description:
                "Permanently delete one task by project ID and task ID.",
            inputSchema: {
                projectId: z.string().min(1),
                taskId: z.string().min(1),
            },
        },
        {
            preview: async (args) => {
                const deleteRequest = {
                    workspaceId: ctx.workspaceId,
                    projectId: args.projectId,
                    taskId: args.taskId,
                };
                const current = await ctx.client.tasks.get(deleteRequest);
                const done = { status: "DONE" } as const;
                const archiveRequest =
                    taskUpdate.changed(current, done).length === 0
                        ? undefined
                        : ({ ...deleteRequest, body: taskUpdate.body(current, done) } satisfies ClockifyApi.UpdateTasksRequest);
                return {
                    action: "delete",
                    entity: "task",
                    id: args.taskId,
                    projectId: args.projectId,
                    deleteRequest,
                    ...(archiveRequest ? { archiveRequest, baseline: replacedFields(taskUpdate.body, current, done) } : {}),
                };
            },
            execute: async (preview) => {
                if (preview.archiveRequest) {
                    await unchangedSincePreview("task", preview.id, preview.baseline, async () =>
                        replacedFields(taskUpdate.body, await ctx.client.tasks.get(preview.deleteRequest), { status: "DONE" }),
                    );
                    await dispatchedWrite(ctx.client.tasks.update(preview.archiveRequest));
                }
                try {
                    await dispatchedWrite(ctx.client.tasks.delete(preview.deleteRequest));
                } catch (err) {
                    if (!preview.archiveRequest) throw err;
                    return deleteAfterUpdateError("clockify_tasks_delete", err, {
                        type: "task", id: preview.id, state: "DONE",
                    }, { tool: "clockify_tasks_get", args: { projectId: preview.projectId, taskId: preview.id } });
                }
                return successResult(
                    "clockify_tasks_delete",
                    {
                        deleted: true,
                        projectId: preview.projectId,
                        taskId: preview.id,
                    },
                    {
                        workspaceId: preview.deleteRequest.workspaceId,
                        projectId: preview.projectId,
                        taskId: preview.id,
                    },
                    writeReceipt("deleted", "task", preview.id, {
                        next: [
                            {
                                tool: "clockify_tasks_list",
                                args: { projectId: preview.projectId },
                                reason: "Verify the task no longer appears.",
                            },
                        ],
                    }),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_tasks_set_rate",
        {
            title: "Set a task's rate",
            description:
                "Set a task's hourly (billable) or cost rate. Amount is in MAJOR units (e.g. 75 = $75.00); Clockify stores integer minor units.",
            inputSchema: {
                projectId: z.string().min(1),
                taskId: z.string().min(1),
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
                return {
                    rateKind: args.rateKind,
                    amountMajor: args.amount,
                    amountMinor,
                    request: {
                        amount: amountMinor,
                        ...(args.since !== undefined ? { since: args.since } : {}),
                        workspaceId: ctx.workspaceId,
                        projectId: args.projectId,
                        taskId: args.taskId,
                    },
                };
            },
            execute: async (preview) => {
                const updated =
                    preview.rateKind === "COST"
                        ? await dispatchedWrite(ctx.client.tasks.updateCostRate(
                              preview.request satisfies ClockifyApi.UpdateCostRateTasksRequest,
                          ))
                        : await dispatchedWrite(ctx.client.tasks.updateBillableRate(
                              preview.request satisfies ClockifyApi.UpdateBillableRateTasksRequest,
                          ));
                return successResult(
                    "clockify_tasks_set_rate",
                    updated,
                    {
                        workspaceId: preview.request.workspaceId,
                        projectId: preview.request.projectId,
                        taskId: preview.request.taskId,
                        rateKind: preview.rateKind,
                        amountMajor: preview.amountMajor,
                        amountMinor: preview.amountMinor,
                    },
                    writeReceipt("updated", "task", preview.request.taskId),
                );
            },
        },
    );
}
