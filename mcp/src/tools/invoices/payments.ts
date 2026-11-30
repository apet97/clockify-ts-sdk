/**
 * Invoice payment tools — wraps `client.invoicePayments.{list, create,
 * delete}`. Payments are additive and the API does not deduplicate, so a
 * repeated create records a second payment.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { type ClockifyApi } from "clockify-sdk-ts-115/requests";
import { z } from "zod";

import { zNumberLike } from "../../arg-shapes.js";
import type { Context } from "../../client.js";
import { dispatchedWrite, defineGuardedTool, defineTool, successResult, writeReceipt } from "../../result.js";
import { collectPagedList, pageMeta, readPage } from "../paging.js";

/** One page big enough that a normal invoice's payments fit in a single read. */
const PAYMENT_PAGE_SIZE = 200;
/** Backstop so a server that ignores paging cannot spin the id recovery forever. */
const MAX_PAYMENT_PAGES = 25;

function listPayments(ctx: Context, invoiceId: string) {
    return collectPagedList(
        (page) => ctx.client.invoicePayments.list({
            workspaceId: ctx.workspaceId, invoiceId, page, "page-size": PAYMENT_PAGE_SIZE,
        }),
        { pageSize: PAYMENT_PAGE_SIZE, maxPages: MAX_PAYMENT_PAGES },
    );
}

// The POST returns the invoice. Only a single compatible new row can supply
// the payment id; equal-valued concurrent rows remain indistinguishable.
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
            description: "List recorded payments against an invoice, paginated.",
            inputSchema: {
                invoiceId: z.string().min(1),
                page: zNumberLike(z.number().int().min(1).default(1)).optional(),
                pageSize: zNumberLike(z.number().int().min(1).max(200).default(50)).optional(),
            },
        },
        async (args) => {
            const page = args.page ?? 1;
            const pageSize = args.pageSize ?? 50;
            const { data, lastPageHeader } = await readPage(ctx.client.invoicePayments.list({
                workspaceId: ctx.workspaceId, invoiceId: args.invoiceId, page, "page-size": pageSize,
            }));
            const meta = { workspaceId: ctx.workspaceId, invoiceId: args.invoiceId, page, pageSize };
            if (Array.isArray(data)) {
                return successResult("clockify_invoices_payments_list", data, {
                    ...meta, ...pageMeta(meta, data.length, lastPageHeader), bodyKind: "array",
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
                "Record one payment against an invoice. `amount` is in MINOR units (cents). Payments are additive and the API does not deduplicate, so a repeated call records a second payment. The API answers with the updated invoice, so `data.paymentId` is recovered by diffing the payments list around the write and is null when the diff names no single new payment. Run dry_run first, then retry with the returned confirm_token.",
            inputSchema: {
                invoiceId: z.string().min(1),
                amount: zNumberLike(z.number().int().positive()).describe(
                    "Payment amount in minor units (cents).",
                ),
                paymentDate: z
                    .string()
                    .min(1)
                    .optional()
                    .describe("RFC3339 timestamp; the API defaults to now when omitted."),
                note: z.string().optional(),
            },
        },
        {
            preview: (args) =>
                ({
                    workspaceId: ctx.workspaceId,
                    invoiceId: args.invoiceId,
                    body: {
                        amount: args.amount,
                        ...(args.paymentDate !== undefined ? { paymentDate: args.paymentDate } : {}),
                        ...(args.note !== undefined ? { note: args.note } : {}),
                    },
                }) satisfies ClockifyApi.AddInvoicePaymentRequest,
            // The two list reads are execution-time observation around the POST,
            // not name resolution, so the stored preview stays byte-identical and
            // the confirm_token keeps its integrity payload.
            execute: async (request) => {
                const before = new Set((await listPayments(ctx, request.invoiceId)).map(row => row.id));
                const invoice = await dispatchedWrite(ctx.client.invoicePayments.create(request));
                let after: ClockifyApi.InvoicePaymentDto[] | undefined;
                let unrecoveredMessage =
                    "The payment was recorded, but its id could not be recovered: the payments list gained no single compatible new payment (a concurrent writer, or a read that missed it). List the payments to identify it before any reconcile or delete.";
                try {
                    after = await listPayments(ctx, request.invoiceId);
                } catch {
                    // The POST completed and returned the updated invoice. A failed
                    // read-back must not turn that non-idempotent write into a false
                    // failure that invites a duplicate payment.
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
                        { workspaceId: request.workspaceId, invoiceId: request.invoiceId },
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
                    { workspaceId: request.workspaceId, invoiceId: request.invoiceId },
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
                "Permanently remove one recorded payment from an invoice, which changes the invoice balance and may move its status. Run dry_run first, then retry with the returned confirm_token.",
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
                await dispatchedWrite(ctx.client.invoicePayments.delete(preview.request));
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
