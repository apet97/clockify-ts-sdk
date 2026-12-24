import { type ClockifyApi } from "@apet97/clockify115-sdk/requests";
import { taskUpdate } from "@apet97/clockify115-sdk/updates";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { DEFAULT_PAGE_SIZE, rateInput, ratePreview, zNumberLike, zPageSize, zStringList } from "../arg-shapes.js";
import type { Context } from "../client.js";
import { checkedWrite, dispatchedWrite, deleteAfterUpdateError, defineGuardedTool, defineTool, entityId, replacedFields, replacingWrite, successResult, unchangedSincePreview, writeReceipt } from "../result.js";
import { isForbidden } from "../workspace-diagnostics.js";

import { keptFlags } from "./kept-flags.js";
import { pageMeta, pageWithMeta } from "./paging.js";
import { resolveProjectId, resolveUserIds, tasksOfProject } from "./workflows/resolve.js";

/** omit-defaults.json rows 12 and 17: Clockify answers 201 and 200 and keeps the billable of the project. */
const TASK_FLAGS = { billable: "A task follows its project while the workspace setting taskBillableEnabled is off." };

export function registerTasksTools(server: McpServer, ctx: Context): void {
    defineTool(
        server,
        "clockify_tasks_list",
        {
            title: "List tasks",
            description:
                "List tasks for a project.",
            inputSchema: {
                projectId: z.string().min(1).describe("ID or name."),
                page: zNumberLike(z.number().int().min(1).default(1)).optional(),
                pageSize: zPageSize,
                name: z.string().optional(),
            },
            idempotent: true,
        },
        async (args) => {
            args.projectId = await resolveProjectId(ctx, args.projectId);
            const page = args.page ?? 1;
            const pageSize = args.pageSize ?? DEFAULT_PAGE_SIZE;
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
                projectId: z.string().min(1).describe("ID or name."),
                name: z.string().min(1),
                estimate: z.string().optional().describe("ISO-8601 duration, e.g. PT8H."),
                assigneeIds: zStringList(z.array(z.string())).optional().describe("IDs or names."),
            },
        },
        async (args) => {
            args.projectId = await resolveProjectId(ctx, args.projectId);
            const assigneeIds = args.assigneeIds && await resolveUserIds(ctx, args.assigneeIds);
            const req: ClockifyApi.TaskCreateRequest = {
                workspaceId: ctx.workspaceId,
                projectId: args.projectId,
                body: {
                    name: args.name,
                    ...(args.estimate ? { estimate: args.estimate } : {}),
                    ...(assigneeIds ? { assigneeIds } : {}),
                },
            };
            const task = await dispatchedWrite(() => ctx.client.tasks.create(req));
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
                assigneeIds: zStringList(z.array(z.string())).optional().describe("IDs or names."),
            },
            idempotent: true,
        },
        async (args) => {
            const { projectId, taskId, ...patch } = args;
            if (patch.assigneeIds) patch.assigneeIds = await resolveUserIds(ctx, patch.assigneeIds);
            const target = { workspaceId: ctx.workspaceId, projectId, taskId };
            const current = await ctx.client.tasks.get(target);
            const body = taskUpdate.body(current, patch);
            if (taskUpdate.changed(current, patch).length === 0) {
                throw new TypeError("Task update is a no-op; provide at least one changed field.");
            }
            const updated = await replacingWrite(
                async () => taskUpdate.body(await ctx.client.tasks.get(target), patch),
                (body) => ctx.client.tasks.update({ ...target, body }),
                body,
            );
            return successResult(
                "clockify_tasks_update",
                updated,
                { workspaceId: ctx.workspaceId, projectId, taskId },
                writeReceipt("updated", "task", taskId, { warnings: keptFlags(patch, updated, TASK_FLAGS) }),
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
                    const { archiveRequest } = preview;
                    await checkedWrite(
                        () => unchangedSincePreview("task", preview.id, preview.baseline, async () =>
                            replacedFields(taskUpdate.body, await ctx.client.tasks.get(preview.deleteRequest), { status: "DONE" })),
                        () => ctx.client.tasks.update(archiveRequest),
                    );
                }
                try {
                    await dispatchedWrite(() => ctx.client.tasks.delete(preview.deleteRequest));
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
                ...rateInput,
            },
            idempotent: true,
        },
        {
            preview: (args) =>
                ratePreview(ctx, args, { workspaceId: ctx.workspaceId, projectId: args.projectId, taskId: args.taskId }),
            execute: async (preview) => {
                const updated =
                    preview.rateKind === "COST"
                        ? await dispatchedWrite(() => ctx.client.tasks.updateCostRate(
                              preview.request satisfies ClockifyApi.UpdateCostRateTasksRequest,
                          ))
                        : await dispatchedWrite(() => ctx.client.tasks.updateBillableRate(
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
