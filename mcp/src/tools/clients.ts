import { type ClockifyApi } from "@apet97/clockify115-sdk/requests";
import { clientUpdate } from "@apet97/clockify115-sdk/updates";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { DEFAULT_PAGE_SIZE, zNumberLike, zPageSize } from "../arg-shapes.js";
import type { Context } from "../client.js";
import {
    checkedWrite,
    dispatchedWrite,
    deleteAfterUpdateError,
    defineGuardedTool,
    defineTool,
    entityId,
    successResult,
    replacedFields,
    replacingWrite,
    unchangedSincePreview,
    writeReceipt,
} from "../result.js";

import { pageWithMeta } from "./paging.js";

export function registerClientsTools(server: McpServer, ctx: Context): void {
    defineTool(
        server,
        "clockify_clients_list",
        {
            title: "List clients",
            description: "List clients.",
            inputSchema: {
                page: zNumberLike(z.number().int().min(1).default(1)).optional(),
                pageSize: zPageSize,
                name: z.string().optional(),
                archived: z.boolean().optional(),
            },
            idempotent: true,
        },
        async (args) => {
            const page = args.page ?? 1;
            const pageSize = args.pageSize ?? DEFAULT_PAGE_SIZE;
            const req: ClockifyApi.ListClientsRequest = {
                workspaceId: ctx.workspaceId,
                page,
                "page-size": pageSize,
            };
            if (args.name) req.name = args.name;
            if (args.archived !== undefined) req.archived = args.archived;
            const { items: clients, meta } = await pageWithMeta(ctx.client.clients.list(req), {
                workspaceId: ctx.workspaceId,
                page,
                pageSize,
            });
            return successResult("clockify_clients_list", clients, {
                ...meta,
            });
        },
    );

    defineTool(
        server,
        "clockify_clients_create",
        {
            title: "Create a client",
            description: "Create a client record with optional notes.",
            inputSchema: {
                name: z.string().min(1),
                note: z.string().optional(),
            },
        },
        async (args) => {
            const req: ClockifyApi.ClientCreate = {
                workspaceId: ctx.workspaceId,
                body: {
                    name: args.name,
                    ...(args.note !== undefined ? { note: args.note } : {}),
                },
            };
            const client = await dispatchedWrite(() => ctx.client.clients.create(req));
            const clientId = entityId(client);
            return successResult(
                "clockify_clients_create",
                client,
                undefined,
                writeReceipt(
                    "created",
                    "client",
                    { id: clientId, name: args.name },
                    {
                        next: [
                            {
                                tool: "clockify_projects_create",
                                ...(clientId ? { args: { clientId } } : {}),
                                reason: "Create a project for the new client.",
                            },
                        ],
                    },
                ),
            );
        },
    );

    defineTool(
        server,
        "clockify_clients_get",
        {
            title: "Get a client",
            description: "Fetch one client by ID.",
            inputSchema: { clientId: z.string().min(1) },
            idempotent: true,
        },
        async (args) => {
            const client = await ctx.client.clients.get({
                workspaceId: ctx.workspaceId,
                clientId: args.clientId,
            });
            return successResult("clockify_clients_get", client, {
                workspaceId: ctx.workspaceId,
                clientId: args.clientId,
            });
        },
    );

    defineTool(
        server,
        "clockify_clients_update",
        {
            title: "Update a client",
            description: "Update client metadata such as name, note, address, or archived state.",
            inputSchema: {
                clientId: z.string().min(1),
                name: z.string().min(1).optional(),
                note: z.string().optional(),
                address: z.string().optional(),
                archived: z.boolean().optional(),
            },
            idempotent: true,
        },
        async (args) => {
            const target = { workspaceId: ctx.workspaceId, clientId: args.clientId };
            const current = await ctx.client.clients.get(target);
            const patch = { name: args.name, note: args.note, address: args.address, archived: args.archived };
            const body = clientUpdate.body(current, patch);
            if (clientUpdate.changed(current, patch).length === 0) {
                throw new TypeError("Client update is a no-op; provide at least one changed field.");
            }
            const updated = await replacingWrite(
                async () => clientUpdate.body(await ctx.client.clients.get(target), patch),
                (body) => ctx.client.clients.update({ ...target, body }),
                body,
            );
            return successResult(
                "clockify_clients_update",
                updated,
                {
                    workspaceId: ctx.workspaceId,
                    clientId: args.clientId,
                },
                writeReceipt("updated", "client", args.clientId),
            );
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_clients_delete",
        {
            title: "Delete a client",
            description:
                "Permanently delete one client by ID.",
            inputSchema: { clientId: z.string().min(1) },
        },
        {
            preview: async (args) => {
                const deleteRequest = {
                    workspaceId: ctx.workspaceId,
                    clientId: args.clientId,
                };
                const current = await ctx.client.clients.get(deleteRequest);
                const archived = { archived: true };
                const archiveRequest =
                    clientUpdate.changed(current, archived).length === 0
                        ? undefined
                        : ({ ...deleteRequest, body: clientUpdate.body(current, archived) } satisfies ClockifyApi.UpdateClientsRequest);
                return {
                    action: "delete",
                    entity: "client",
                    id: args.clientId,
                    deleteRequest,
                    ...(archiveRequest ? { archiveRequest, baseline: replacedFields(clientUpdate.body, current, archived) } : {}),
                };
            },
            execute: async (preview) => {
                if (preview.archiveRequest) {
                    const { archiveRequest } = preview;
                    await checkedWrite(
                        () => unchangedSincePreview("client", preview.id, preview.baseline, async () =>
                            replacedFields(clientUpdate.body, await ctx.client.clients.get(preview.deleteRequest), { archived: true })),
                        () => ctx.client.clients.update(archiveRequest),
                    );
                }
                try {
                    await dispatchedWrite(() => ctx.client.clients.delete(preview.deleteRequest));
                } catch (err) {
                    if (!preview.archiveRequest) throw err;
                    return deleteAfterUpdateError("clockify_clients_delete", err, {
                        type: "client", id: preview.id, state: "archived",
                    }, { tool: "clockify_clients_get", args: { clientId: preview.id } });
                }
                return successResult(
                    "clockify_clients_delete",
                    { deleted: true, clientId: preview.id },
                    { workspaceId: preview.deleteRequest.workspaceId, clientId: preview.id },
                    writeReceipt("deleted", "client", preview.id, {
                        next: [
                            {
                                tool: "clockify_clients_list",
                                reason: "Verify the client no longer appears.",
                            },
                        ],
                    }),
                );
            },
        },
    );
}
