import { archiveThenDeleteClient } from "@apet97/clockify115-sdk/ensure";
import { type ClockifyApi } from "@apet97/clockify115-sdk/requests";
import { clientUpdate, type ClientUpdateBody } from "@apet97/clockify115-sdk/updates";
import type { Command } from "commander";

import { confirmDelete, YES_FLAG, YES_HELP } from "../confirm.js";
import { ownPartialDelete, PartialDeleteError, UsageError } from "../failure.js";
import { printObject } from "../output.js";
import { dispatchedWrite, replacingWrite } from "../write-outcome.js";

import { clampPageSize, DEFAULT_PAGE_LIMIT, PAGE_LIMIT_HELP, parseIntArg, printDeleted, printPage, printWrote, resolveContext } from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import type { Registrar } from "./types.js";

function quoteShellArgument(value: string): string {
    return `'${value.replaceAll("'", "'\"'\"'")}'`;
}

export const registerClientsCommand: Registrar = (program, services) => {
    const clients = program.command("clients").description("Manage clients.");

    leafCommand(clients, "list", "read")
        .description("List clients in the workspace.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 clients list\n" +
                "  $ clk115 clients list --name Acme --archived\n",
        )
        .option("--limit <n>", PAGE_LIMIT_HELP, parseIntArg, DEFAULT_PAGE_LIMIT)
        .option("--page <n>", "Page number.", parseIntArg, 1)
        .option("--name <text>", "Filter by client name substring.")
        .option("--archived", "Show only archived clients (default lists both archived and active).", false)
        .action(async function (this: Command, opts) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            const req: ClockifyApi.ListClientsRequest = {
                workspaceId,
                page: opts.page,
                "page-size": clampPageSize(opts.limit),
            };
            if (opts.name) req.name = opts.name;
            if (opts.archived) req.archived = true;
            const items = await client.clients.list(req);
            const rows = items.map(({ id, name, note, archived }: Partial<ClockifyApi.Client>) => ({
                id: id ?? "",
                name: name ?? "",
                note: note ?? "",
                archived: archived === true,
            }));
            printPage(rows, { page: opts.page, size: clampPageSize(opts.limit), noun: "clients" }, output);
        });

    leafCommand(clients, "create", "write")
        .argument("<name>", "Client name.")
        .option("--note <text>", "Client note.")
        .description("Create a client in the workspace.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 clients create Acme\n" +
                "  $ clk115 clients create Acme --note \"Preferred vendor\"\n",
        )
        .action(async function (this: Command, name: string, opts) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            const req: ClockifyApi.ClientCreate = {
                workspaceId,
                body: { name, ...(opts.note !== undefined ? { note: opts.note } : {}) },
            };
            const created: {
                id?: string;
                name?: string;
            } = await dispatchedWrite(this, () => client.clients.create(req));
            const data = { id: created.id ?? "", name: created.name ?? "" };
            printWrote(output, {
                action: "clients.create",
                entity: "client",
                verb: "created",
                ids: { clientId: data.id },
                data,
                ref: { id: data.id, name: data.name },
                next: [
                    {
                        command: `clk115 projects create ${quoteShellArgument(`Project for ${data.name}`)} --client ${quoteShellArgument(data.id)}`,
                        reason: "Create a project for this client.",
                    },
                ],
            });
        });

    leafCommand(clients, "get", "read")
        .argument("<id>", "Client ID.")
        .description("Get one client by ID.")
        .addHelpText("after", "\nExamples:\n" + "  $ clk115 clients get client_123\n")
        .action(async function (this: Command, id: string) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            const result = await client.clients.get({ workspaceId, clientId: id });
            printObject(result, output);
        });

    leafCommand(clients, "update", "write")
        .argument("<id>", "Client ID.")
        .option("--name <text>", "Client name.")
        .option("--note <text>", "Client note.")
        .option("--address <text>", "Client address.")
        .option("--archived", "Archive the client.")
        .option("--no-archived", "Unarchive the client.")
        .description("Update a client by ID.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 clients update client_123 --name \"New name\"\n" +
                "  $ clk115 clients update client_123 --archived\n",
        )
        .action(async function (this: Command, id: string, opts) {
            const hasChanges =
                opts.name !== undefined ||
                opts.note !== undefined ||
                opts.address !== undefined ||
                opts.archived !== undefined;
            if (!hasChanges) {
                throw new UsageError("clients.update needs a change: provide at least one client field.");
            }
            const { client, workspaceId, output } = await resolveContext(this, services);
            const patch: Partial<ClientUpdateBody> = {
                name: opts.name,
                note: opts.note,
                address: opts.address,
                archived: opts.archived,
            };
            const target = { workspaceId, clientId: id };
            const current = await client.clients.get(target);
            const body = clientUpdate.body(current, patch);
            if (clientUpdate.changed(current, patch).length === 0) {
                throw new Error("clients.update values are unchanged; provide a different value.");
            }
            const updated: {
                id?: string;
                name?: string;
            } = await replacingWrite(
                this,
                async () => clientUpdate.body(await client.clients.get(target), patch),
                (body) => client.clients.update({ ...target, body }),
                body,
            );
            const data = { id: updated.id ?? id, name: updated.name ?? body.name };
            printWrote(output, {
                action: "clients.update",
                entity: "client",
                verb: "updated",
                ids: { clientId: data.id },
                data,
                ref: { id: data.id, name: data.name },
                next: [
                    {
                        command: `clk115 clients get ${data.id} --json`,
                        reason: "Verify the update.",
                    },
                ],
            });
        });

    leafCommand(clients, "delete", "destructive")
        .argument("<id>", "Client ID.")
        .description("Delete a client by ID (archives first; an active client cannot be deleted).")
        .option(...YES_FLAG)
        .addHelpText("after", "\nExamples:\n" + "  $ clk115 clients delete client_123\n" + YES_HELP)
        .action(async function (this: Command, id: string, opts: { yes?: boolean }) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            let archivedByCall = false;
            await archiveThenDeleteClient({
                workspaceId,
                id,
                adapter: {
                    getCurrent: ({ workspaceId: currentWorkspaceId, id: clientId }) =>
                        client.clients.get({ workspaceId: currentWorkspaceId, clientId }),
                    archive: async ({ workspaceId: currentWorkspaceId, id: clientId, current }) => {
                        const target = { workspaceId: currentWorkspaceId, clientId };
                        const asked = await confirmDelete(`Client "${current.name}" is active. Archive and delete it?`, opts, output);
                        await replacingWrite(
                            this,
                            async () => clientUpdate.body(await client.clients.get(target), { archived: true }),
                            (body) => client.clients.update({ ...target, body }),
                            asked ? undefined : clientUpdate.body(current, { archived: true }),
                        );
                        archivedByCall = true;
                    },
                    delete: async ({ workspaceId: currentWorkspaceId, id: clientId }) => {
                        try {
                            await dispatchedWrite(this, () => client.clients.delete({ workspaceId: currentWorkspaceId, clientId }));
                        } catch (cause) {
                            throw new PartialDeleteError(
                                cause,
                                "archived",
                                `clk115 clients get ${id} --json`,
                                archivedByCall ? "archived_by_call" : "already_archived",
                            );
                        }
                    },
                },
            }).catch(ownPartialDelete);
            printDeleted(output, {
                action: "clients.delete",
                entity: "client",
                id,
                ids: { clientId: id },
                list: "clients list",
            });
        });
};
