import { invoiceItemFromWire, invoiceItemToWire } from "@apet97/clockify115-sdk/money";
import { type ClockifyApi } from "@apet97/clockify115-sdk/requests";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { zNumberLike } from "../../arg-shapes.js";
import type { Context } from "../../client.js";
import { confirmLine, lineToDelete } from "../../invoice-line.js";
import { checkedWrite, dispatchedWrite, defineGuardedTool, defineTool, successResult, writeReceipt } from "../../result.js";

import { INVOICE_UNITS, ITEM_UNITS, withTaxWarnings } from "./units.js";

const INVOICE_ITEM_TAXES = ["TAX1", "TAX2", "TAX1TAX2", "NONE"] as const satisfies readonly ClockifyApi.ApplyTaxes[];

export function registerInvoiceItemTools(server: McpServer, ctx: Context): void {
    defineTool(
        server,
        "clockify_invoices_items_list",
        {
            title: "List invoice line items",
            description:
                "Requires invoice management access. List items. `quantity` is in hundredths (100 = 1), `unitPrice` and `amount` in minor units.",
            inputSchema: { invoiceId: z.string().min(1) },
        },
        async (args) => {
            const invoice: { items?: unknown[] } = await ctx.client.invoices.get({
                workspaceId: ctx.workspaceId,
                invoiceId: args.invoiceId,
            });
            const items = Array.isArray(invoice.items) ? invoice.items : [];
            return successResult("clockify_invoices_items_list", items, {
                workspaceId: ctx.workspaceId,
                invoiceId: args.invoiceId,
                count: items.length,
                ...ITEM_UNITS,
            });
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_invoices_items_add",
        {
            title: "Add an invoice line item",
            description:
                "Requires invoice management access. Add one item. Pass `quantity` in units or hours (sent ×100) and `unitPrice` in MINOR units (cents).",
            inputSchema: {
                invoiceId: z.string().min(1),
                description: z.string().min(1),
                itemType: z
                    .string()
                    .min(1)
                    .describe(
                        "Name of an EXISTING workspace invoice item type. Item types are created in the Clockify UI and there is no API route that lists them; the API rejects an unknown name with 404 \"Invoice item type with name X not found\". Read an existing invoice with clockify_invoices_items_list to see the names this workspace uses.",
                    ),
                quantity: zNumberLike(
                    z
                        .number()
                        .min(0)
                        .refine((value) => value > 0, "must be greater than 0")
                        .refine((value) => value <= 0 || value >= 0.005, "must be at least 0.005, which Clockify stores as 0.01"),
                ).describe("Units or hours, greater than 0; decimals allowed (1.5)."),
                unitPrice: zNumberLike(z.number().int()).describe(
                    "Unit price in minor units (cents), for example 100000 for 1,000.00.",
                ),
                applyTaxes: z.enum(INVOICE_ITEM_TAXES).default("NONE"),
            },
        },
        {
            preview: (args) =>
                ({
                    workspaceId: ctx.workspaceId,
                    invoiceId: args.invoiceId,
                    body: invoiceItemToWire({
                        applyTaxes: args.applyTaxes ?? "NONE",
                        description: args.description,
                        itemType: args.itemType,
                        quantity: args.quantity,
                        unitPrice: args.unitPrice,
                    }),
                }) satisfies ClockifyApi.AddInvoiceItemRequest,
            execute: async (request) => {
                const updated = await dispatchedWrite(() => ctx.client.invoiceItems.create(request));
                return successResult(
                    "clockify_invoices_items_add",
                    updated,
                    { workspaceId: request.workspaceId, invoiceId: request.invoiceId, item: invoiceItemFromWire(request.body), ...INVOICE_UNITS, ...ITEM_UNITS },
                    withTaxWarnings(updated, {
                        entity: "invoice_item",
                        ids: {
                            workspaceId: request.workspaceId,
                            invoiceId: request.invoiceId,
                        },
                        warnings: [
                            {
                                code: "invoice_item_id_unavailable",
                                message:
                                    "The line item was added, but invoice items have no stable id. Read the invoice items to get the new order value before a later delete.",
                            },
                        ],
                        next: [
                            {
                                tool: "clockify_invoices_items_list",
                                args: { invoiceId: request.invoiceId },
                                reason: "Read back the line items and their order values.",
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
        "clockify_invoices_items_delete",
        {
            title: "Delete an invoice line item",
            description:
                "Requires invoice management access. Permanently remove by `order`. Read clockify_invoices_items_list first. Deleting renumbers later items.",
            inputSchema: {
                invoiceId: z.string().min(1),
                order: z
                    .number()
                    .int()
                    .min(1)
                    .describe("Line-item order value from clockify_invoices_items_list. 1-based."),
            },
        },
        {
            preview: async (args) => ({
                action: "delete",
                entity: "invoice_item",
                id: String(args.order),
                ...(await lineToDelete(ctx, args)),
                request: {
                    workspaceId: ctx.workspaceId,
                    invoiceId: args.invoiceId,
                    order: args.order,
                } satisfies ClockifyApi.DeleteInvoiceItemsRequest,
            }),
            execute: async (preview) => {
                await checkedWrite(
                    () => confirmLine(ctx, preview.request, preview),
                    () => ctx.client.invoiceItems.delete(preview.request),
                );
                return successResult(
                    "clockify_invoices_items_delete",
                    { deleted: true, order: preview.id },
                    {
                        workspaceId: preview.request.workspaceId,
                        invoiceId: preview.request.invoiceId,
                    },
                    writeReceipt("deleted", "invoice_item", preview.id, {
                        next: [
                            {
                                tool: "clockify_invoices_items_list",
                                args: { invoiceId: preview.request.invoiceId },
                                reason: "Confirm the removal and re-read the renumbered order values.",
                            },
                        ],
                    }),
                );
            },
        },
    );
}
