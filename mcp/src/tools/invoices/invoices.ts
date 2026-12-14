import type { ClockifyErrorCode } from "@apet97/clockify115-sdk/error-codes";
import { clockifyErrorDetail } from "@apet97/clockify115-sdk/errors";
import { defined, type ClockifyApi, type ClockifyRequestBody } from "@apet97/clockify115-sdk/requests";
import { invoiceUpdate, type InvoiceUpdateBody } from "@apet97/clockify115-sdk/updates";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { zNumberLike, zStringList } from "../../arg-shapes.js";
import type { Context } from "../../client.js";
import { failureHint } from "../../diagnose.js";
import { dispatchedWrite, defineGuardedTool, defineTool, replacedFields, successResult, unchangedSincePreview, writeReceipt, type RecoveryHint, type Warning } from "../../result.js";
import { normalizeDate } from "../workflows/resolve.js";

const INVOICE_STATUSES = ["UNSENT", "SENT", "PAID", "PARTIALLY_PAID", "VOID", "OVERDUE"] as const;
const INVOICE_SORT_COLUMNS = ["ID", "CLIENT", "DUE_ON", "ISSUE_DATE", "AMOUNT", "BALANCE"] as const;
const INVOICE_SORT_ORDERS = ["ASCENDING", "DESCENDING"] as const;

// Measured 2026-12-10: a PUT with taxPercent above 0 turned an item's applyTaxes from NONE to TAX1. The preview says
// what the save would do; the receipt of a save that went through says what it did.
const ITEMS_WOULD_BE_TAXED: Warning = {
    code: "invoice_items_taxed",
    message:
        "Saving an invoice with a tax above 0 sets applyTaxes of every line item to TAX1, so every item of this invoice would be taxed. Check the items with clockify_invoices_items_list.",
};
const ITEMS_TAXED: Warning = {
    code: "invoice_items_taxed",
    message:
        "Saving an invoice with a tax above 0 sets applyTaxes of every line item to TAX1, so every item of this invoice is now taxed. Check the items with clockify_invoices_items_list.",
};

// Measured 2026-12-10: PATCH status PAID answers 400 code 501 with this message.
function invoiceStatusRecovery(err: unknown, code: ClockifyErrorCode): RecoveryHint {
    const base = failureHint(err, code);
    if (code !== "invalid_request" || !clockifyErrorDetail(err).includes("Not explicitly possible to change to this status")) return base;
    return {
        ...base,
        hint: "Clockify sets PAID and PARTIALLY_PAID from the payments. Record a payment of the balance with clockify_invoices_payments_create instead.",
        tool: "clockify_invoices_payments_create",
    };
}

function normaliseInvoiceDate(value: string): string {
    const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
    const rfc3339 = /^\d{4}-\d{2}-\d{2}[Tt](?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:[Zz]|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(
        value,
    );
    if (!dateOnly && !rfc3339) throw new TypeError("not a date or RFC3339 datetime");

    normalizeDate(value.slice(0, 10));
    return dateOnly ? `${value}T00:00:00Z` : value;
}

const invoiceDateSchema = z
    .string()
    .min(1)
    .refine(
        (value) => {
            try {
                return Number.isFinite(Date.parse(normaliseInvoiceDate(value)));
            } catch {
                return false;
            }
        },
        "must be a valid date or RFC3339 datetime",
    );

export function registerInvoiceDocumentTools(server: McpServer, ctx: Context): void {
    defineTool(
        server,
        "clockify_invoices_list",
        {
            title: "List invoices",
            description:
                "Requires invoice management access. List invoices, optionally filtered by one or more invoice statuses and sorted by a column/order.",
            inputSchema: {
                page: zNumberLike(z.number().int().min(1).default(1)).optional(),
                pageSize: zNumberLike(z.number().int().min(1).max(200).default(50)).optional(),
                status: z.enum(INVOICE_STATUSES).optional(),
                statuses: zStringList(z.array(z.enum(INVOICE_STATUSES))).optional(),
                sortColumn: z
                    .enum(INVOICE_SORT_COLUMNS)
                    .optional()
                    .describe("Sort column: ID | CLIENT | DUE_ON | ISSUE_DATE | AMOUNT | BALANCE."),
                sortOrder: z
                    .enum(INVOICE_SORT_ORDERS)
                    .optional()
                    .describe("Sort order: ASCENDING | DESCENDING."),
            },
        },
        async (args) => {
            const statuses = [
                ...(args.status ? [args.status] : []),
                ...(args.statuses ?? []),
            ].filter((s, i, all) => all.indexOf(s) === i);
            const req: ClockifyApi.ListInvoicesRequest = {
                workspaceId: ctx.workspaceId,
                page: args.page ?? 1,
                "page-size": args.pageSize ?? 50,
            };
            if (statuses.length > 0) req.statuses = statuses;
            if (args.sortColumn) req["sort-column"] = args.sortColumn;
            if (args.sortOrder) req["sort-order"] = args.sortOrder;
            const response: { invoices?: unknown[]; total?: number } | unknown[] = await ctx.client.invoices.list(req);
            const invoices = Array.isArray(response) ? response : (response.invoices ?? []);
            const total = Array.isArray(response)
                ? invoices.length
                : (response.total ?? invoices.length);
            return successResult("clockify_invoices_list", invoices, {
                workspaceId: ctx.workspaceId,
                count: invoices.length,
                total,
                page: args.page ?? 1,
                pageSize: args.pageSize ?? 50,
            });
        },
    );

    defineTool(
        server,
        "clockify_invoices_get",
        {
            title: "Get an invoice",
            description: "Requires invoice management access. Fetch a single invoice by ID, including its line items.",
            inputSchema: { invoiceId: z.string().min(1) },
        },
        async (args) => {
            const invoice = await ctx.client.invoices.get({
                workspaceId: ctx.workspaceId,
                invoiceId: args.invoiceId,
            });
            return successResult("clockify_invoices_get", invoice, {
                workspaceId: ctx.workspaceId,
                invoiceId: args.invoiceId,
            });
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_invoices_create",
        {
            title: "Create an invoice draft",
            description:
                "Requires invoice management access. Create a draft invoice for a client by ID. Dates accept YYYY-MM-DD (promoted to midnight UTC) or full RFC3339.",
            inputSchema: {
                clientId: z.string().min(1),
                number: z.string().min(1),
                currency: z.string().min(1).describe("ISO currency code, e.g. USD."),
                issuedDate: invoiceDateSchema,
                dueDate: invoiceDateSchema,
                timeViewMode: z.enum(["TIME_SENSITIVE_VIEW", "AGGREGATED_TIME_VIEW"]).optional(),
                note: z
                    .string()
                    .optional()
                    .describe(
                        "Not accepted on create; create the draft, then use invoices_update.",
                    ),
                subject: z
                    .string()
                    .optional()
                    .describe(
                        "Not accepted on create; create the draft, then use invoices_update.",
                    ),
            },
        },
        {
            preview: async (args) => {
                if (args.note !== undefined || args.subject !== undefined) {
                    throw new TypeError(
                        "Clockify drops note and subject on invoice creation, so they must not be supplied here. Create the draft first, then call guarded clockify_invoices_update with the returned invoiceId.",
                    );
                }
                const body: ClockifyRequestBody<ClockifyApi.InvoiceCreateRequest> = {
                    clientId: args.clientId,
                    number: args.number,
                    currency: args.currency,
                    issuedDate: normaliseInvoiceDate(args.issuedDate),
                    dueDate: normaliseInvoiceDate(args.dueDate),
                };
                if (args.timeViewMode !== undefined) body.timeViewMode = args.timeViewMode;
                return {
                    action: "create",
                    entity: "invoice",
                    number: args.number,
                    request: { workspaceId: ctx.workspaceId, body },
                };
            },
            execute: async (preview) => {
                const created: { id?: string }
                    | undefined = await dispatchedWrite(ctx.client.invoices.create(preview.request));
                return successResult(
                    "clockify_invoices_create",
                    created,
                    {
                        workspaceId: ctx.workspaceId,
                    },
                    writeReceipt("created", "invoice", { id: created?.id, name: preview.number }),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_invoices_update",
        {
            title: "Update an invoice",
            description:
                "Requires invoice management access. Update invoice metadata. Reads the invoice then replaces it, preserving untouched fields and mapping tax/discount correctly. Status changes go through clockify_invoices_update_status.",
            inputSchema: {
                invoiceId: z.string().min(1),
                clientId: z.string().min(1).optional(),
                number: z.string().min(1).optional(),
                currency: z.string().min(1).optional(),
                issuedDate: invoiceDateSchema.optional(),
                dueDate: invoiceDateSchema.optional(),
                note: z.string().optional(),
                subject: z.string().optional(),
                taxPercent: zNumberLike(z.number().min(0).max(100))
                    .optional()
                    .describe("Primary tax rate as a percent (e.g. 15 for 15%). A tax above 0 taxes every line item (TAX1)."),
                tax2Percent: zNumberLike(z.number().min(0).max(100))
                    .optional()
                    .describe("Secondary tax rate as a percent."),
                discountPercent: zNumberLike(z.number().min(0).max(100))
                    .optional()
                    .describe("Discount as a percent."),
            },
            idempotent: true,
        },
        {
            preview: async (args) => {
                const existing = await ctx.client.invoices.get({
                    workspaceId: ctx.workspaceId,
                    invoiceId: args.invoiceId,
                });
                const { invoiceId: _invoiceId, issuedDate, dueDate, ...fields } = args;
                const patch: Partial<InvoiceUpdateBody> = defined({
                    ...fields,
                    issuedDate: issuedDate === undefined ? undefined : normaliseInvoiceDate(issuedDate),
                    dueDate: dueDate === undefined ? undefined : normaliseInvoiceDate(dueDate),
                });
                if (Object.keys(patch).length === 0) {
                    throw new TypeError(
                        "Invoice update is a no-op; provide at least one changed field.",
                    );
                }
                const body = invoiceUpdate.body(existing, patch);
                if (invoiceUpdate.changed(existing, patch).length === 0) {
                    throw new TypeError(
                        "Invoice update is a no-op: the supplied fields match current state; provide a changed field.",
                    );
                }
                const request: ClockifyApi.UpdateInvoicesRequest = {
                    ...body,
                    workspaceId: ctx.workspaceId,
                    invoiceId: args.invoiceId,
                };
                const taxesItems = (body.taxPercent ?? 0) > 0 && Array.isArray(existing.items) && existing.items.length > 0;
                return {
                    action: "update",
                    entity: "invoice",
                    id: args.invoiceId,
                    request,
                    patch,
                    baseline: replacedFields(invoiceUpdate.body, existing, patch),
                    warnings: taxesItems ? [ITEMS_WOULD_BE_TAXED] : [],
                };
            },
            execute: async (preview) => {
                await unchangedSincePreview("invoice", preview.id, preview.baseline, async () =>
                    replacedFields(invoiceUpdate.body, await ctx.client.invoices.get({ workspaceId: ctx.workspaceId, invoiceId: preview.id }), preview.patch),
                );
                const updated = await dispatchedWrite(ctx.client.invoices.update(preview.request));
                return successResult(
                    "clockify_invoices_update",
                    updated,
                    { workspaceId: ctx.workspaceId, invoiceId: preview.id },
                    writeReceipt("updated", "invoice", preview.id, {
                        warnings: preview.warnings.map((warning) => (warning.code === ITEMS_TAXED.code ? ITEMS_TAXED : warning)),
                    }),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_invoices_delete",
        {
            title: "Delete an invoice",
            description:
                "Requires invoice management access. Permanently delete an invoice. Billing-impactful; coordinate before running.",
            inputSchema: { invoiceId: z.string().min(1) },
        },
        {
            preview: async (args) => ({
                action: "delete",
                entity: "invoice",
                id: args.invoiceId,
                request: { workspaceId: ctx.workspaceId, invoiceId: args.invoiceId },
            }),
            execute: async (preview) => {
                await dispatchedWrite(ctx.client.invoices.delete(preview.request));
                return successResult(
                    "clockify_invoices_delete",
                    { deleted: true, invoiceId: preview.id },
                    { workspaceId: ctx.workspaceId, invoiceId: preview.id },
                    writeReceipt("deleted", "invoice", preview.id),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_invoices_update_status",
        {
            title: "Update invoice status",
            description:
                "Requires invoice management access. Move an invoice between statuses (UNSENT, SENT, PAID, PARTIALLY_PAID, VOID, OVERDUE).",
            inputSchema: {
                invoiceId: z.string().min(1),
                status: z.enum(INVOICE_STATUSES).describe("PAID follows payments: record one with clockify_invoices_payments_create."),
            },
            idempotent: true,
        },
        {
            preview: async (args) => ({
                action: "update_status",
                entity: "invoice",
                id: args.invoiceId,
                status: args.status,
                request: {
                    workspaceId: ctx.workspaceId,
                    invoiceId: args.invoiceId,
                    body: { invoiceStatus: args.status },
                },
            }),
            execute: async (preview) => {
                await dispatchedWrite(ctx.client.invoices.updateStatus(preview.request));
                return successResult(
                    "clockify_invoices_update_status",
                    undefined,
                    { workspaceId: ctx.workspaceId, invoiceId: preview.id },
                    writeReceipt("updated", "invoice", preview.id),
                );
            },
        },
        invoiceStatusRecovery,
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_invoices_import_time",
        {
            title: "Import time into an invoice",
            description:
                "Requires invoice management access. Import time entries (and optionally expenses) into an existing invoice over a date range.",
            inputSchema: {
                invoiceId: z.string().min(1),
                from: invoiceDateSchema.describe("ISO start of the import window"),
                to: invoiceDateSchema.describe("ISO end of the import window"),
                importExpenses: z.boolean().default(false).optional(),
                timeEntryGroupType: z
                    .enum(["SINGLE_ITEM", "GROUPED", "DETAILED"])
                    .default("GROUPED")
                    .optional(),
                projectFilter: z
                    .object({
                        contains: z
                            .enum(["CONTAINS", "DOES_NOT_CONTAIN", "CONTAINS_ONLY"])
                            .optional(),
                        ids: z.array(z.string()).optional(),
                        status: z.enum(["ACTIVE", "ARCHIVED", "ALL"]).default("ACTIVE").optional(),
                    })
                    .strict()
                    .optional()
                    .describe('Project filter; status is required, e.g. { "status": "ACTIVE" }'),
                expenseFieldsForDetailedGroup: z
                    .array(z.enum(["PROJECT", "TASK", "CATEGORY", "NOTE", "DATE", "USER"]))
                    .optional(),
                expensesGroupBy: z.enum(["CATEGORY", "PROJECT", "USER"]).optional(),
                expensesGroupType: z.enum(["GROUPED", "DETAILED"]).optional(),
                roundTimeEntryDuration: z.boolean().optional(),
                timeEntryFieldsForDetailedGroup: z
                    .array(z.enum(["PROJECT", "TASK", "TAGS", "DESCRIPTION", "DATE", "USER"]))
                    .optional(),
                timeEntryPrimaryGroupBy: z.enum(["USER", "PROJECT", "DATE"]).optional(),
                timeEntrySecondaryGroupBy: z
                    .enum(["PROJECT", "USER", "TASK", "DATE", "DESCRIPTION", "NONE"])
                    .optional(),
            },
        },
        {
            preview: async (args) => {
                const { invoiceId, projectFilter, importExpenses = false, timeEntryGroupType = "GROUPED", ...fields } = args;
                const body: ClockifyRequestBody<ClockifyApi.ImportInvoiceItemsRequest> = defined({
                    ...fields,
                    importExpenses,
                    timeEntryGroupType,
                    projectFilter: { ...projectFilter, status: projectFilter?.status ?? "ACTIVE" },
                });
                const request: ClockifyApi.ImportInvoiceItemsRequest = {
                    workspaceId: ctx.workspaceId,
                    invoiceId,
                    body,
                };
                return { action: "import_time", entity: "invoice", id: invoiceId, request };
            },
            execute: async (preview) => {
                const imported = await dispatchedWrite(ctx.client.invoiceItems.import(preview.request));
                return successResult(
                    "clockify_invoices_import_time",
                    imported,
                    {
                        workspaceId: ctx.workspaceId,
                        invoiceId: preview.id,
                    },
                    writeReceipt("updated", "invoice", preview.id),
                );
            },
        },
    );

    defineTool(
        server,
        "clockify_invoices_info",
        {
            title: "Filter invoice info",
            description:
                "Requires invoice management access. Search invoice 'info' records by status / invoice-number filters, sorted and paginated. Complements clockify_invoices_list with the richer info projection.",
            inputSchema: {
                page: zNumberLike(z.number().int().min(1).default(1)).optional(),
                pageSize: zNumberLike(z.number().int().min(1).max(200).default(50)).optional(),
                statuses: zStringList(z.array(z.enum(INVOICE_STATUSES))).optional(),
                invoiceNumber: z
                    .string()
                    .optional()
                    .describe("Filter by a substring of the invoice number."),
                strictSearch: z
                    .boolean()
                    .optional()
                    .describe("When true, invoiceNumber must match exactly."),
                sortColumn: z
                    .enum(INVOICE_SORT_COLUMNS)
                    .optional()
                    .describe("Sort column: ID | CLIENT | DUE_ON | ISSUE_DATE | AMOUNT | BALANCE."),
                sortOrder: z
                    .enum(INVOICE_SORT_ORDERS)
                    .optional()
                    .describe("Sort order: ASCENDING | DESCENDING."),
            },
        },
        async (args) => {
            const response: { invoices?: unknown[]; total?: number } | unknown[] = await ctx.client.invoices.filter({
                workspaceId: ctx.workspaceId,
                page: args.page ?? 1,
                pageSize: args.pageSize ?? 50,
                ...(args.statuses && args.statuses.length > 0 ? { statuses: args.statuses } : {}),
                ...(args.invoiceNumber ? { invoiceNumber: args.invoiceNumber } : {}),
                ...(args.strictSearch !== undefined ? { strictSearch: args.strictSearch } : {}),
                ...(args.sortColumn ? { sortColumn: args.sortColumn } : {}),
                ...(args.sortOrder ? { sortOrder: args.sortOrder } : {}),
            });
            const invoices = Array.isArray(response) ? response : (response.invoices ?? []);
            const total = Array.isArray(response)
                ? invoices.length
                : (response.total ?? invoices.length);
            return successResult("clockify_invoices_info", invoices, {
                workspaceId: ctx.workspaceId,
                count: invoices.length,
                total,
                page: args.page ?? 1,
                pageSize: args.pageSize ?? 50,
            });
        },
    );
}
