import { type ClockifyApi, type ClockifyRequestBody } from "clockify-sdk-ts-115/requests";
import { taskUpdate, type TaskUpdateBody } from "clockify-sdk-ts-115/updates";
import type { Command } from "commander";

import { PartialDeleteError, UsageError } from "../failure.js";
import { printObject, printRecords } from "../output.js";
import { printReceipt } from "../receipt.js";
import { dispatchedWrite } from "../write-outcome.js";

import { clampPageSize, parseIntArg, resolveContext } from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import type { Registrar } from "./types.js";

function taskStatus(value: unknown): ClockifyApi.TaskStatus {
    const status = String(value).toUpperCase();
    if (status !== "ACTIVE" && status !== "DONE") {
        throw new UsageError(`Task update request has unknown task status: ${String(value)}; provide ACTIVE or DONE`);
    }
    return status;
}

export const registerTasksCommand: Registrar = (program, services) => {
    const tasks = program.command("tasks").description("Manage tasks.");

    leafCommand(tasks, "list", "read")
        .argument("<projectId>", "Project ID.")
        .description("List tasks for a project.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 tasks list project_123\n" +
                "  $ clk115 tasks list project_123 --name Design\n",
        )
        .option(
            "--limit <n>",
            "Items per page (default 25, max 200).",
            parseIntArg,
            25,
        )
        .option("--page <n>", "Page number.", parseIntArg, 1)
        .option("--name <text>", "Filter by task name substring.")
        .action(async function (this: Command, projectId: string, opts) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            const req: ClockifyApi.ListTasksRequest = {
                workspaceId,
                projectId,
                page: opts.page,
                "page-size": clampPageSize(opts.limit, 200),
            };
            if (opts.name) req.name = opts.name;
            const items = await client.tasks.list(req);
            const rows = items.map((raw) => {
                const t = raw as {
                    id?: string;
                    name?: string;
                    status?: string;
                    billable?: boolean;
                };
                return {
                    id: t.id ?? "",
                    name: t.name ?? "",
                    status: t.status ?? "",
                    billable: t.billable === true,
                };
            });
            printRecords(rows, output);
        });

    leafCommand(tasks, "create", "write")
        .argument("<projectId>", "Project ID.")
        .argument("<name>", "Task name.")
        .option("--billable", "Mark as billable.")
        .option("--estimate <iso>", "ISO-8601 duration estimate (e.g. PT8H).")
        .option("--assignee <id...>", "Assignee user ID(s).")
        .description("Create a task under a project.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 tasks create project_123 Design\n" +
                "  $ clk115 tasks create project_123 Design --billable --estimate PT8H\n",
        )
        .action(async function (this: Command, projectId: string, name: string, opts) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            if (name.trim() === "") throw new Error("Task create request is missing the required task name.");
            const body: ClockifyRequestBody<ClockifyApi.TaskCreateRequest> & {
                billable?: boolean;
            } = { name };
            if (opts.billable !== undefined) body.billable = opts.billable;
            if (opts.estimate !== undefined) body.estimate = opts.estimate;
            if (Array.isArray(opts.assignee)) body.assigneeIds = opts.assignee;
            const req: ClockifyApi.TaskCreateRequest = {
                workspaceId,
                projectId,
                body,
            };
            const created = (await dispatchedWrite(this, client.tasks.create(req))) as { id?: string; name?: string };
            const data = { id: created.id ?? "", name: created.name ?? name };
            printReceipt(
                {
                    ok: true,
                    action: "tasks.create",
                    entity: "task",
                    ids: { projectId, taskId: data.id },
                    data,
                    changed: { created: [{ type: "task", id: data.id, name: data.name }] },
                    next: [
                        {
                            command: `clk115 tasks list ${projectId} --json`,
                            reason: "Verify the task appears.",
                        },
                    ],
                },
                output,
            );
        });

    leafCommand(tasks, "get", "read")
        .argument("<projectId>", "Project ID.")
        .argument("<id>", "Task ID.")
        .description("Get one task by project ID and task ID.")
        .addHelpText("after", "\nExamples:\n" + "  $ clk115 tasks get project_123 task_456\n")
        .action(async function (this: Command, projectId: string, id: string) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            const task = await client.tasks.get({ workspaceId, projectId, taskId: id });
            printObject(task, output);
        });

    leafCommand(tasks, "update", "write")
        .argument("<projectId>", "Project ID.")
        .argument("<id>", "Task ID.")
        .option("--name <text>", "Task name.")
        .option("--status <status>", "ACTIVE or DONE.")
        .option("--estimate <iso>", "ISO-8601 duration estimate (e.g. PT8H).")
        .option("--billable", "Mark as billable.")
        .option("--no-billable", "Mark as non-billable.")
        .option("--assignee <id...>", "Assignee user ID(s).")
        .description("Update a task by project ID and task ID.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 tasks update project_123 task_456 --status DONE\n" +
                "  $ clk115 tasks update project_123 task_456 --name \"New name\"\n",
        )
        .action(async function (this: Command, projectId: string, id: string, opts) {
            const hasChanges =
                opts.name !== undefined ||
                opts.status !== undefined ||
                opts.estimate !== undefined ||
                opts.billable !== undefined ||
                opts.assignee !== undefined;
            if (!hasChanges) {
                throw new UsageError("tasks.update needs a change: provide at least one task field.");
            }
            const patch: Partial<TaskUpdateBody> = {
                name: opts.name,
                estimate: opts.estimate,
                billable: opts.billable,
                assigneeIds: opts.assignee,
                ...(opts.status === undefined ? {} : { status: taskStatus(opts.status) }),
            };
            const { client, workspaceId, output } = await resolveContext(this, services);
            const current = await client.tasks.get({ workspaceId, projectId, taskId: id });
            const body = taskUpdate.body(current, patch);
            if (taskUpdate.changed(current, patch).length === 0) {
                throw new Error("tasks.update values are unchanged; provide a different value.");
            }
            const req: ClockifyApi.UpdateTasksRequest = {
                workspaceId,
                projectId,
                taskId: id,
                body,
            };
            const updated = (await dispatchedWrite(this, client.tasks.update(req))) as { id?: string; name?: string };
            const data = { id: updated.id ?? id, name: updated.name ?? body.name };
            printReceipt(
                {
                    ok: true,
                    action: "tasks.update",
                    entity: "task",
                    ids: { projectId, taskId: data.id },
                    data,
                    changed: { updated: [{ type: "task", id: data.id, name: data.name }] },
                    next: [
                        {
                            command: `clk115 tasks get ${projectId} ${data.id} --json`,
                            reason: "Verify the update.",
                        },
                    ],
                },
                output,
            );
        });

    leafCommand(tasks, "delete", "destructive")
        .argument("<projectId>", "Project ID.")
        .argument("<id>", "Task ID.")
        .description(
            "Delete a task by project ID and task ID (marks DONE first; an active task cannot be deleted).",
        )
        .addHelpText("after", "\nExamples:\n" + "  $ clk115 tasks delete project_123 task_456\n")
        .action(async function (this: Command, projectId: string, id: string) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            const current = await client.tasks.get({ workspaceId, projectId, taskId: id });
            const changedStatus = taskUpdate.changed(current, { status: "DONE" }).length > 0;
            const body = taskUpdate.body(current, { status: "DONE" });
            if (changedStatus) {
                await dispatchedWrite(this, client.tasks.update({ workspaceId, projectId, taskId: id, body }));
            }
            try {
                await dispatchedWrite(this, client.tasks.delete({ workspaceId, projectId, taskId: id }));
            } catch (error) {
                if (changedStatus) {
                    throw new PartialDeleteError(error, "marked_done", `clk115 tasks get ${projectId} ${id} --json`);
                }
                throw error;
            }
            printReceipt(
                {
                    ok: true,
                    action: "tasks.delete",
                    entity: "task",
                    ids: { projectId, taskId: id },
                    data: { id, deleted: true, message: `deleted task ${id}` },
                    changed: { deleted: [{ type: "task", id }] },
                    next: [
                        {
                            command: `clk115 tasks list ${projectId} --json`,
                            reason: "Verify the task no longer appears.",
                        },
                    ],
                },
                output,
            );
        });
};
