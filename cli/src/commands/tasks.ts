import { type ClockifyApi, type ClockifyRequestBody } from "@apet97/clockify115-sdk/requests";
import { taskUpdate, type TaskUpdateBody } from "@apet97/clockify115-sdk/updates";
import type { Command } from "commander";

import { confirmDelete, YES_FLAG, YES_HELP } from "../confirm.js";
import { PartialDeleteError, UsageError } from "../failure.js";
import { printObject } from "../output.js";
import { dispatchedWrite, replacingWrite } from "../write-outcome.js";

import { clampPageSize, DEFAULT_PAGE_LIMIT, PAGE_LIMIT_HELP, parseIntArg, printDeleted, printPage, printWrote, resolveContext } from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import { resolveProjectId, resolveUserIds } from "./resolve-refs.js";
import type { Registrar } from "./types.js";

function taskStatus(value: unknown): ClockifyApi.TaskStatus {
    const status = String(value).toUpperCase();
    if (status !== "ACTIVE" && status !== "DONE") {
        throw new UsageError(`Task update request has unknown task status: ${String(value)}; provide ACTIVE or DONE`);
    }
    return status;
}

/** Clockify answers 201 and 200 to a billable that it does not keep (omit-defaults.json rows 12 and 17). */
function billableWarnings(asked: boolean | undefined, task: { billable?: boolean | null }): string[] {
    if (asked === undefined || typeof task.billable !== "boolean" || task.billable === asked) return [];
    return [`Clockify kept billable: ${task.billable}. A task follows its project while the workspace setting taskBillableEnabled is off.`];
}

export const registerTasksCommand: Registrar = (program, services) => {
    const tasks = program.command("tasks").description("Manage tasks.");

    leafCommand(tasks, "list", "read")
        .argument("<project>", "Project name or ID.")
        .description("List tasks for a project.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 tasks list Website\n" +
                "  $ clk115 tasks list Website --name Design\n",
        )
        .option("--limit <n>", PAGE_LIMIT_HELP, parseIntArg, DEFAULT_PAGE_LIMIT)
        .option("--page <n>", "Page number.", parseIntArg, 1)
        .option("--name <text>", "Filter by task name substring.")
        .action(async function (this: Command, project: string, opts) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            const projectId = await resolveProjectId(client, workspaceId, project);
            const req: ClockifyApi.ListTasksRequest = {
                workspaceId,
                projectId,
                page: opts.page,
                "page-size": clampPageSize(opts.limit),
            };
            if (opts.name) req.name = opts.name;
            const items = await client.tasks.list(req);
            const rows = items.map(({ id, name, status, billable }: {
                id?: string;
                name?: string;
                status?: string;
                billable?: boolean;
            }) => ({
                id: id ?? "",
                name: name ?? "",
                status: status ?? "",
                billable: billable === true,
            }));
            printPage(rows, { page: opts.page, size: clampPageSize(opts.limit), noun: "tasks" }, output);
        });

    leafCommand(tasks, "create", "write")
        .argument("<project>", "Project name or ID.")
        .argument("<name>", "Task name.")
        .option("--billable", "Mark as billable.")
        .option("--estimate <iso>", "ISO-8601 duration estimate (e.g. PT8H).")
        .option("--assignee <name|id...>", "Names, emails or IDs of the assigned people.")
        .description("Create a task under a project.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 tasks create Website Design\n" +
                "  $ clk115 tasks create Website Design --billable --estimate PT8H\n",
        )
        .action(async function (this: Command, project: string, name: string, opts) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            const projectId = await resolveProjectId(client, workspaceId, project);
            if (name.trim() === "") throw new Error("Task create request is missing the required task name.");
            const body: ClockifyRequestBody<ClockifyApi.TaskCreateRequest> & {
                billable?: boolean;
            } = { name };
            if (opts.billable !== undefined) body.billable = opts.billable;
            if (opts.estimate !== undefined) body.estimate = opts.estimate;
            if (Array.isArray(opts.assignee)) body.assigneeIds = await resolveUserIds(client, workspaceId, opts.assignee);
            const req: ClockifyApi.TaskCreateRequest = {
                workspaceId,
                projectId,
                body,
            };
            const created: { id?: string; name?: string; billable?: boolean | null } = await dispatchedWrite(this, () => client.tasks.create(req));
            const data = { id: created.id ?? "", name: created.name ?? name };
            printWrote(output, {
                action: "tasks.create",
                entity: "task",
                verb: "created",
                ids: { projectId, taskId: data.id },
                data,
                ref: { id: data.id, name: data.name },
                next: [
                    {
                        command: `clk115 tasks get ${projectId} ${data.id} --json`,
                        reason: "Verify the task.",
                    },
                ],
                warnings: billableWarnings(opts.billable, created),
            });
        });

    leafCommand(tasks, "get", "read")
        .argument("<project>", "Project name or ID.")
        .argument("<id>", "Task ID.")
        .description("Get one task by its project and task ID.")
        .addHelpText("after", "\nExamples:\n" + "  $ clk115 tasks get project_123 task_456\n")
        .action(async function (this: Command, project: string, id: string) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            const projectId = await resolveProjectId(client, workspaceId, project);
            const task = await client.tasks.get({ workspaceId, projectId, taskId: id });
            printObject(task, output);
        });

    leafCommand(tasks, "update", "write")
        .argument("<project>", "Project name or ID.")
        .argument("<id>", "Task ID.")
        .option("--name <text>", "Task name.")
        .option("--status <status>", "ACTIVE or DONE.")
        .option("--estimate <iso>", "ISO-8601 duration estimate (e.g. PT8H).")
        .option("--billable", "Mark as billable.")
        .option("--no-billable", "Mark as non-billable.")
        .option("--assignee <name|id...>", "Names, emails or IDs of the assigned people.")
        .description("Update a task by its project and task ID.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 tasks update project_123 task_456 --status DONE\n" +
                "  $ clk115 tasks update project_123 task_456 --name \"New name\"\n",
        )
        .action(async function (this: Command, project: string, id: string, opts) {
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
                ...(opts.status === undefined ? {} : { status: taskStatus(opts.status) }),
            };
            const { client, workspaceId, output } = await resolveContext(this, services);
            const projectId = await resolveProjectId(client, workspaceId, project);
            if (opts.assignee !== undefined) patch.assigneeIds = await resolveUserIds(client, workspaceId, opts.assignee);
            const target = { workspaceId, projectId, taskId: id };
            const current = await client.tasks.get(target);
            const body = taskUpdate.body(current, patch);
            if (taskUpdate.changed(current, patch).length === 0) {
                throw new Error("tasks.update values are unchanged; provide a different value.");
            }
            const updated: { id?: string; name?: string; billable?: boolean | null } = await replacingWrite(
                this,
                async () => taskUpdate.body(await client.tasks.get(target), patch),
                (body) => client.tasks.update({ ...target, body }),
                body,
            );
            const data = { id: updated.id ?? id, name: updated.name ?? body.name };
            printWrote(output, {
                action: "tasks.update",
                entity: "task",
                verb: "updated",
                ids: { projectId, taskId: data.id },
                data,
                ref: { id: data.id, name: data.name },
                next: [
                    {
                        command: `clk115 tasks get ${projectId} ${data.id} --json`,
                        reason: "Verify the update.",
                    },
                ],
                warnings: billableWarnings(opts.billable, updated),
            });
        });

    leafCommand(tasks, "delete", "destructive")
        .argument("<project>", "Project name or ID.")
        .argument("<id>", "Task ID.")
        .description(
            "Delete a task by its project and task ID (marks DONE first; an active task cannot be deleted).",
        )
        .option(...YES_FLAG)
        .addHelpText("after", "\nExamples:\n" + "  $ clk115 tasks delete project_123 task_456\n" + YES_HELP)
        .action(async function (this: Command, project: string, id: string, opts: { yes?: boolean }) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            const projectId = await resolveProjectId(client, workspaceId, project);
            const target = { workspaceId, projectId, taskId: id };
            const current = await client.tasks.get(target);
            const changedStatus = taskUpdate.changed(current, { status: "DONE" }).length > 0;
            const body = taskUpdate.body(current, { status: "DONE" });
            if (changedStatus) {
                const asked = await confirmDelete(`Task "${current.name}" is active. Mark it as done and delete it?`, opts, output);
                await replacingWrite(
                    this,
                    async () => taskUpdate.body(await client.tasks.get(target), { status: "DONE" }),
                    (next) => client.tasks.update({ ...target, body: next }),
                    asked ? undefined : body,
                );
            }
            try {
                await dispatchedWrite(this, () => client.tasks.delete(target));
            } catch (error) {
                if (changedStatus) {
                    throw new PartialDeleteError(error, "marked_done", `clk115 tasks get ${projectId} ${id} --json`);
                }
                throw error;
            }
            printDeleted(output, {
                action: "tasks.delete",
                entity: "task",
                id,
                ids: { projectId, taskId: id },
                list: `tasks list ${projectId}`,
            });
        });
};
