import { archiveThenDeleteClient } from "clockify-sdk-ts-115/ensure";
import { type ClockifyApi } from "clockify-sdk-ts-115/requests";
import { clientUpdate, type ClientUpdateBody } from "clockify-sdk-ts-115/updates";
import type { Command } from "commander";

import { PartialDeleteError, UsageError } from "../failure.js";
import { printObject, printRecords } from "../output.js";
import { printReceipt } from "../receipt.js";
import { dispatchedWrite } from "../write-outcome.js";

import { clampPageSize, parseIntArg, resolveContext } from "./helpers.js";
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
        .option(
            "--limit <n>",
            "Items per page (default 25, max 200).",
            parseIntArg,
            25,
        )
        .option("--page <n>", "Page number.", parseIntArg, 1)
        .option("--name <text>", "Filter by client name substring.")
        .option("--archived", "Show only archived clients (default lists both archived and active).", false)
        .action(async function (this: Command, opts) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            const req: ClockifyApi.ListClientsRequest = {
                workspaceId,
                page: opts.page,
                "page-size": clampPageSize(opts.limit, 200),
            };
            if (opts.name) req.name = opts.name;
            if (opts.archived) req.archived = true;
            const items = await client.clients.list(req);
            const rows = items.map((raw) => {
                const c = raw as {
                    id?: string;
                    name?: string;
                    note?: string;
                    archived?: boolean;
                };
                return {
                    id: c.id ?? "",
                    name: c.name ?? "",
                    note: c.note ?? "",
                    archived: c.archived === true,
                };
            });
            printRecords(rows, output);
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
            const created = (await dispatchedWrite(this, client.clients.create(req))) as {
                id?: string;
                name?: string;
            };
            const data = { id: created.id ?? "", name: created.name ?? "" };
            printReceipt(
                {
                    ok: true,
                    action: "clients.create",
                    entity: "client",
                    ids: { clientId: data.id },
                    data,
                    changed: { created: [{ type: "client", id: data.id, name: data.name }] },
                    next: [
                        {
                            command: `clk115 projects create ${quoteShellArgument(`Project for ${data.name}`)} --client ${quoteShellArgument(data.id)}`,
                            reason: "Create a project for this client.",
                        },
                    ],
                },
                output,
            );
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
            const current = await client.clients.get({ workspaceId, clientId: id });
            const body = clientUpdate.body(current, patch);
            if (clientUpdate.changed(current, patch).length === 0) {
                throw new Error("clients.update values are unchanged; provide a different value.");
            }
            const req: ClockifyApi.UpdateClientsRequest = {
                workspaceId,
                clientId: id,
                body,
            };
            const updated = (await dispatchedWrite(this, client.clients.update(req))) as {
                id?: string;
                name?: string;
            };
            const data = { id: updated.id ?? id, name: updated.name ?? body.name };
            printReceipt(
                {
                    ok: true,
                    action: "clients.update",
                    entity: "client",
                    ids: { clientId: data.id },
                    data,
                    changed: { updated: [{ type: "client", id: data.id, name: data.name }] },
                    next: [
                        {
                            command: `clk115 clients get ${data.id} --json`,
                            reason: "Verify the update.",
                        },
                    ],
                },
                output,
            );
        });

    leafCommand(clients, "delete", "destructive")
        .argument("<id>", "Client ID.")
        .description("Delete a client by ID (archives first; an active client cannot be deleted).")
        .addHelpText("after", "\nExamples:\n" + "  $ clk115 clients delete client_123\n")
        .action(async function (this: Command, id: string) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            let archivedByCall = false;
            await archiveThenDeleteClient({
                workspaceId,
                id,
                adapter: {
                    getCurrent: ({ workspaceId: currentWorkspaceId, id: clientId }) =>
                        client.clients.get({ workspaceId: currentWorkspaceId, clientId }),
                    archive: async ({ workspaceId: currentWorkspaceId, id: clientId, current }) => {
                        await dispatchedWrite(this, client.clients.update({
                            workspaceId: currentWorkspaceId,
                            clientId,
                            body: clientUpdate.body(current, { archived: true }),
                        }));
                        archivedByCall = true;
                    },
                    delete: async ({ workspaceId: currentWorkspaceId, id: clientId }) => {
                        try {
                            await dispatchedWrite(this, client.clients.delete({ workspaceId: currentWorkspaceId, clientId }));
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
            });
            printReceipt(
                {
                    ok: true,
                    action: "clients.delete",
                    entity: "client",
                    ids: { clientId: id },
                    data: { id, deleted: true, message: `deleted client ${id}` },
                    changed: { deleted: [{ type: "client", id }] },
                    next: [
                        {
                            command: "clk115 clients list --json",
                            reason: "Verify the client no longer appears.",
                        },
                    ],
                },
                output,
            );
        });
};
