import { archiveThenDeleteProject } from "@apet97/clockify115-sdk/ensure";
import { type ClockifyApi } from "@apet97/clockify115-sdk/requests";
import { projectUpdate } from "@apet97/clockify115-sdk/updates";
import type { Command } from "commander";

import { confirmDelete, YES_FLAG, YES_HELP } from "../confirm.js";
import { ownPartialDelete, PartialDeleteError, UsageError } from "../failure.js";
import { printObject } from "../output.js";
import { dispatchedWrite, replacingWrite } from "../write-outcome.js";

import { clampPageSize, DEFAULT_PAGE_LIMIT, PAGE_LIMIT_HELP, parseIntArg, printDeleted, printPage, printWrote, resolveContext } from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import { resolveOptions } from "./resolve-refs.js";
import type { Registrar } from "./types.js";

/**
 * The workspace plan, or undefined when the workspace cannot be read. A Free-plan project update must send
 * isPublic: true (updateProject.free-plan-public, owner-stated), which projectUpdate.body adds when it knows the plan.
 */
async function workspacePlan(
    client: { workspaces: { get: (request: { workspaceId: string }) => Promise<{ featureSubscriptionType?: unknown }> } },
    workspaceId: string,
): Promise<string | undefined> {
    try {
        const { featureSubscriptionType } = await client.workspaces.get({ workspaceId });
        return typeof featureSubscriptionType === "string" ? featureSubscriptionType : undefined;
    } catch {
        return undefined;
    }
}

export const registerProjectsCommand: Registrar = (program, services) => {
    const projects = program.command("projects").description("Manage projects.");

    leafCommand(projects, "list", "read")
        .description("List projects in the workspace.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 projects list\n" +
                "  $ clk115 projects list --name Website --archived\n",
        )
        .option("--limit <n>", PAGE_LIMIT_HELP, parseIntArg, DEFAULT_PAGE_LIMIT)
        .option("--page <n>", "Page number.", parseIntArg, 1)
        .option("--name <text>", "Filter by project name substring.")
        .option("--archived", "Show only archived projects (default lists both archived and active).", false)
        .option("--client <name|id>", "Filter by client name or ID.")
        .action(async function (this: Command, opts) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            await resolveOptions(client, workspaceId, opts);
            const req: ClockifyApi.ListProjectsRequest = {
                workspaceId,
                page: opts.page,
                "page-size": clampPageSize(opts.limit),
            };
            if (opts.name) req.name = opts.name;
            if (opts.archived) req.archived = true;
            if (opts.client) req.clients = [opts.client];
            const items = await client.projects.list(req);
            const rows = items.map(({ id, name, clientId, color, archived, billable }: {
                id?: string;
                name?: string;
                clientId?: string;
                color?: string;
                archived?: boolean;
                billable?: boolean;
            }) => ({
                id: id ?? "",
                name: name ?? "",
                clientId: clientId ?? "",
                color: color ?? "",
                archived: archived === true,
                billable: billable === true,
            }));
            printPage(rows, { page: opts.page, size: clampPageSize(opts.limit), noun: "projects" }, output);
        });

    leafCommand(projects, "create", "write")
        .argument("<name>", "Project name.")
        .option("--client <name|id>", "Client name or ID.")
        .option("--color <hex>", "Hex color (e.g. #4caf50).")
        .option("--billable", "Mark as billable.", false)
        .description("Create a project in the workspace.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 projects create Website\n" +
                "  $ clk115 projects create Website --client Acme --billable\n",
        )
        .action(async function (this: Command, name: string, opts) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            await resolveOptions(client, workspaceId, opts);
            const req: ClockifyApi.CreateProjectRequest = {
                workspaceId,
                body: {
                    name,
                    ...(opts.client ? { clientId: opts.client } : {}),
                    ...(opts.color ? { color: opts.color } : {}),
                    ...(opts.billable ? { billable: true } : {}),
                },
            };
            const created: {
                id?: string;
                name?: string;
                clientId?: string;
                color?: string;
            } = await dispatchedWrite(this, () => client.projects.create(req));
            const data = {
                id: created.id ?? "",
                name: created.name ?? "",
                clientId: created.clientId ?? "",
                color: created.color ?? "",
            };
            printWrote(output, {
                action: "projects.create",
                entity: "project",
                verb: "created",
                ids: { projectId: data.id },
                data,
                ref: { id: data.id, name: data.name },
                next: [
                    {
                        command: `clk115 tasks list ${data.id} --json`,
                        reason: "Review tasks for this project.",
                    },
                ],
            });
        });

    leafCommand(projects, "get", "read")
        .argument("<id>", "Project ID.")
        .description("Get one project by ID.")
        .addHelpText("after", "\nExamples:\n" + "  $ clk115 projects get project_123\n")
        .action(async function (this: Command, id: string) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            const project = await client.projects.get({ workspaceId, projectId: id });
            printObject(project, output);
        });

    leafCommand(projects, "update", "write")
        .argument("<id>", "Project ID.")
        .option("--name <text>", "New project name.")
        .option("--client <name|id>", "Client name or ID.")
        .option("--color <hex>", "Hex color (e.g. #4caf50).")
        .option("--note <text>", "Project note.")
        .option("--billable", "Mark as billable.")
        .option("--no-billable", "Mark as non-billable.")
        .option("--archived", "Archive the project.")
        .option("--no-archived", "Unarchive the project.")
        .description("Update a project by ID.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 projects update project_123 --name \"New name\"\n" +
                "  $ clk115 projects update project_123 --archived\n",
        )
        .action(async function (this: Command, id: string, opts) {
            const hasChanges =
                Boolean(opts.name) ||
                Boolean(opts.client) ||
                Boolean(opts.color) ||
                opts.note !== undefined ||
                opts.billable !== undefined ||
                opts.archived !== undefined;
            if (!hasChanges) {
                throw new UsageError("projects.update needs a change: provide at least one project field.");
            }
            const { client, workspaceId, output } = await resolveContext(this, services);
            await resolveOptions(client, workspaceId, opts);
            const target = { workspaceId, projectId: id };
            const updated: { id?: string; name?: string } = await replacingWrite(
                this,
                async () => projectUpdate.body(await client.projects.get(target), {
                    name: opts.name || undefined,
                    clientId: opts.client || undefined,
                    color: opts.color || undefined,
                    note: opts.note,
                    billable: opts.billable,
                    archived: opts.archived,
                }, { plan: await workspacePlan(client, workspaceId) }),
                (body) => client.projects.update({ ...target, body }),
            );
            const data = { id: updated.id ?? id, name: updated.name ?? "" };
            printWrote(output, {
                action: "projects.update",
                entity: "project",
                verb: "updated",
                ids: { projectId: data.id },
                data,
                ref: { id: data.id, name: data.name },
                next: [
                    {
                        command: `clk115 projects get ${data.id} --json`,
                        reason: "Verify the update.",
                    },
                ],
            });
        });

    leafCommand(projects, "delete", "destructive")
        .argument("<id>", "Project ID.")
        .description(
            "Delete a project by ID (archives first; an active project cannot be deleted).",
        )
        .option(...YES_FLAG)
        .addHelpText("after", "\nExamples:\n" + "  $ clk115 projects delete project_123\n" + YES_HELP)
        .action(async function (this: Command, id: string, opts: { yes?: boolean }) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            let archivedByCall = false;
            await archiveThenDeleteProject({
                workspaceId,
                id,
                adapter: {
                    getCurrent: ({ workspaceId: currentWorkspaceId, id: projectId }) =>
                        client.projects.get({ workspaceId: currentWorkspaceId, projectId }),
                    archive: async ({
                        workspaceId: currentWorkspaceId,
                        id: projectId,
                        current,
                    }) => {
                        const target = { workspaceId: currentWorkspaceId, projectId };
                        const asked = await confirmDelete(`Project "${current.name}" is active. Archive and delete it?`, opts, output);
                        const plan = await workspacePlan(client, currentWorkspaceId);
                        const archived = (project: typeof current) => projectUpdate.body(project, { name: project.name, archived: true }, { plan });
                        await replacingWrite(
                            this,
                            async () => archived(await client.projects.get(target)),
                            (body) => client.projects.update({ ...target, body }),
                            asked ? undefined : archived(current),
                        );
                        archivedByCall = true;
                    },
                    delete: async ({ workspaceId: currentWorkspaceId, id: projectId }) => {
                        try {
                            await dispatchedWrite(this, () => client.projects.delete({
                                workspaceId: currentWorkspaceId,
                                projectId,
                            }));
                        } catch (cause) {
                            throw new PartialDeleteError(
                                cause,
                                "archived",
                                `clk115 projects get ${id} --json`,
                                archivedByCall ? "archived_by_call" : "already_archived",
                            );
                        }
                    },
                },
            }).catch(ownPartialDelete);
            printDeleted(output, {
                action: "projects.delete",
                entity: "project",
                id,
                ids: { projectId: id },
                list: "projects list",
            });
        });
};
