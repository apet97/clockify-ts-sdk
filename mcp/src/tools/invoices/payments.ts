import { policy } from "@apet97/clockify115-sdk/behavior";
import { readPage } from "@apet97/clockify115-sdk/iter";
import { type ClockifyApi } from "@apet97/clockify115-sdk/requests";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { dayBound, DEFAULT_PAGE_SIZE, zNumberLike, zPageSize } from "../../arg-shapes.js";
import type { Context } from "../../client.js";
import { dispatchedWrite, defineGuardedTool, defineTool, successResult, writeReceipt } from "../../result.js";
import { collectPagedList, pageMeta } from "../paging.js";
import { instantMs } from "../worked-interval.js";

import { INVOICE_WITH_ITEMS_UNITS, PAYMENT_UNITS } from "./units.js";

const PAYMENT_PAGE_SIZE = policy.paging.toolPayments;
const MAX_PAYMENT_PAGES = policy.paging.toolPaymentPages;

export function listPayments(ctx: Context, invoiceId: string) {
    return collectPagedList(
        (page) => ctx.client.invoicePayments.list({
            workspaceId: ctx.workspaceId, invoiceId, page, "page-size": PAYMENT_PAGE_SIZE,
        }),
        { pageSize: PAYMENT_PAGE_SIZE, maxPages: MAX_PAYMENT_PAGES },
    );
}

function recoverCreatedPaymentId(
    before: ReadonlySet<string | undefined>,
    after: readonly ClockifyApi.InvoicePaymentDto[],
    sent: { amount: number; paymentDate?: string; note?: string },
): string | undefined {
    const added = after.filter(row => row.id && !before.has(row.id));
    const row = added[0];
    if (added.length !== 1 || !row || row.amount !== sent.amount) return undefined;
    if ((row.note ?? "") !== (sent.note ?? "")) return undefined;
    if (sent.paymentDate !== undefined && Date.parse(row.date ?? "") !== Date.parse(sent.paymentDate)) return undefined;
    return row.id;
}

export function registerInvoicePaymentTools(server: McpServer, ctx: Context): void {
    defineTool(
        server,
        "clockify_invoices_payments_list",
        {
            title: "List invoice payments",
            description: "Requires invoice management access. List payments by page.",
            inputSchema: {
                invoiceId: z.string().min(1),
                page: zNumberLike(z.number().int().min(1).default(1)).optional(),
                pageSize: zPageSize,
            },
        },
        async (args) => {
            const page = args.page ?? 1;
            const pageSize = args.pageSize ?? DEFAULT_PAGE_SIZE;
            const { data, lastPageHeader } = await readPage(ctx.client.invoicePayments.list({
                workspaceId: ctx.workspaceId, invoiceId: args.invoiceId, page, "page-size": pageSize,
            }));
            const meta = { workspaceId: ctx.workspaceId, invoiceId: args.invoiceId, page, pageSize, amountUnit: "minor" };
            if (Array.isArray(data)) {
                return successResult("clockify_invoices_payments_list", data, {
                    ...meta, ...pageMeta(meta, data.length, lastPageHeader), bodyKind: "array", ...PAYMENT_UNITS,
                });
            }
            return successResult("clockify_invoices_payments_list", [], {
                ...meta, count: 0, ...(lastPageHeader !== undefined && { lastPageHeader }),
                bodyKind: data === undefined ? "empty_body" : data === null ? "json_null" : "unexpected",
            });
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_invoices_payments_create",
        {
            title: "Record an invoice payment",
            description:
                "Requires invoice management access. Record `amount` in MINOR units (cents). Repeating adds a second payment. `data.paymentId` is null unless the payment lists before and after identify one new payment.",
            inputSchema: {
                invoiceId: z.string().min(1),
                amount: zNumberLike(z.number().int().min(1)).describe(
                    "Payment amount in minor units (cents).",
                ),
                paymentDate: z
                    .string()
                    .min(1)
                    .optional()
                    .describe("Date or RFC3339 timestamp. Default now."),
                note: z.string().optional(),
            },
        },
        {
            preview: (args) => {
                const paymentDate = args.paymentDate === undefined ? `${new Date().toISOString().slice(0, 19)}Z` : dayBound(args.paymentDate);
                instantMs("paymentDate", paymentDate);
                return {
                    workspaceId: ctx.workspaceId,
                    invoiceId: args.invoiceId,
                    body: {
                        amount: args.amount,
                        paymentDate,
                        ...(args.note !== undefined ? { note: args.note } : {}),
                    },
                } satisfies ClockifyApi.AddInvoicePaymentRequest;
            },
            execute: async (request) => {
                const before = new Set((await listPayments(ctx, request.invoiceId)).map(row => row.id));
                const invoice = await dispatchedWrite(() => ctx.client.invoicePayments.create(request));
                let after: ClockifyApi.InvoicePaymentDto[] | undefined;
                let unrecoveredMessage =
                    "The payment was recorded, but its id could not be recovered: the payments list gained no single compatible new payment (a concurrent writer, or a read that missed it). List the payments to identify it before any reconcile or delete.";
                try {
                    after = await listPayments(ctx, request.invoiceId);
                } catch {
                    unrecoveredMessage =
                        "The payment was recorded, but its id could not be recovered because the follow-up payments read failed. List the payments to identify it before any reconcile or delete.";
                }
                const paymentId =
                    after === undefined ? undefined : recoverCreatedPaymentId(before, after, request.body);
                const next = [
                    {
                        tool: "clockify_invoices_payments_list",
                        args: { invoiceId: request.invoiceId },
                        reason: "Read back the recorded payments and the invoice balance.",
                    },
                ];
                if (paymentId === undefined) {
                    return successResult(
                        "clockify_invoices_payments_create",
                        { invoice, paymentId: null },
                        { workspaceId: request.workspaceId, invoiceId: request.invoiceId, ...INVOICE_WITH_ITEMS_UNITS },
                        {
                            entity: "invoice_payment",
                            warnings: [
                                {
                                    code: "payment_id_unrecovered",
                                    message: unrecoveredMessage,
                                },
                            ],
                            next,
                        },
                    );
                }
                return successResult(
                    "clockify_invoices_payments_create",
                    { invoice, paymentId },
                    { workspaceId: request.workspaceId, invoiceId: request.invoiceId, ...INVOICE_WITH_ITEMS_UNITS },
                    writeReceipt("created", "invoice_payment", paymentId, { next }),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_invoices_payments_delete",
        {
            title: "Delete an invoice payment",
            description:
                "Requires invoice management access. Delete payment permanently. Balance and status can change.",
            inputSchema: {
                invoiceId: z.string().min(1),
                paymentId: z.string().min(1),
            },
        },
        {
            preview: (args) => ({
                action: "delete",
                entity: "invoice_payment",
                id: args.paymentId,
                request: {
                    workspaceId: ctx.workspaceId,
                    invoiceId: args.invoiceId,
                    paymentId: args.paymentId,
                } satisfies ClockifyApi.DeleteInvoicePaymentsRequest,
            }),
            execute: async (preview) => {
                await dispatchedWrite(() => ctx.client.invoicePayments.delete(preview.request));
                return successResult(
                    "clockify_invoices_payments_delete",
                    { deleted: true, paymentId: preview.id },
                    {
                        workspaceId: preview.request.workspaceId,
                        invoiceId: preview.request.invoiceId,
                    },
                    writeReceipt("deleted", "invoice_payment", preview.id, {
                        next: [
                            {
                                tool: "clockify_invoices_payments_list",
                                args: { invoiceId: preview.request.invoiceId },
                                reason: "Confirm the removal and the resulting balance.",
                            },
                        ],
                    }),
                );
            },
        },
    );
}
