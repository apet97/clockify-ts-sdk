import { policy } from "@apet97/clockify115-sdk/behavior";
import type { ClockifyErrorCode } from "@apet97/clockify115-sdk/error-codes";
import { clockifyErrorDetail } from "@apet97/clockify115-sdk/errors";
import { toMajor } from "@apet97/clockify115-sdk/money";
import { defined, type ClockifyApi, type ClockifyRequestBody } from "@apet97/clockify115-sdk/requests";
import { invoiceUpdate, type InvoiceUpdateBody } from "@apet97/clockify115-sdk/updates";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { DEFAULT_PAGE_SIZE, zNumberLike, zPageSize, zStringList } from "../../arg-shapes.js";
import type { Context } from "../../client.js";
import { failureHint } from "../../diagnose.js";
import { matchesError } from "../../error-matchers.js";
import { checkedWrite, dispatchedWrite, defineGuardedTool, defineTool, replacedFields, successResult, unchangedSincePreview, writeReceipt, type RecoveryHint, type Warning } from "../../result.js";
import { normalizeDate, resolveClientId } from "../workflows/resolve.js";

import { listPayments } from "./payments.js";
import { INVOICE_UNITS, INVOICE_WITH_ITEMS_UNITS, withTaxWarnings } from "./units.js";

const INVOICE_STATUSES = ["UNSENT", "SENT", "PAID", "PARTIALLY_PAID", "VOID", "OVERDUE"] as const;
const INVOICE_SORT_COLUMNS = ["ID", "CLIENT", "DUE_ON", "ISSUE_DATE", "AMOUNT", "BALANCE"] as const;
const INVOICE_SORT_ORDERS = ["ASCENDING", "DESCENDING"] as const;

const itemsTaxed = (tense: "would be" | "is now"): Warning => ({
    code: "invoice_items_taxed",
    message: `Clockify adds a tax that it starts to charge to applyTaxes of every line item (TAX1 for taxPercent, TAX2 for tax2Percent), so every item of this invoice ${tense} taxed. Check the items with clockify_invoices_items_list.`,
});
/** Clockify charges a tax above 0 only while `visibleZeroFields` names it. */
const chargedTaxes = (shown: unknown, tax: number | undefined, tax2: number | undefined): string[] =>
    [...(tax ? ["TAX"] : []), ...(tax2 ? ["TAX_2"] : [])].filter((name) => [shown].flat().includes(name));
const ITEMS_WOULD_BE_TAXED = itemsTaxed("would be");
const ITEMS_TAXED = itemsTaxed("is now");
const NO_LINE_ADDED = {
    code: "no_line_added",
    message: "Clockify added no line: in this range, the client of the invoice has nothing billable that is not invoiced yet. Check the dates and the project filter.",
};

function invoiceStatusRecovery(err: unknown, code: ClockifyErrorCode): RecoveryHint {
    const base = failureHint(err, code);
    if (code !== "invalid_request" || !matchesError(policy.errors.match, "mcp.auto-payment", clockifyErrorDetail(err))) return base;
    return {
        ...base,
        hint: "Clockify sets PAID and PARTIALLY_PAID from the payments. Record a payment of the balance with clockify_invoices_payments_create instead.",
        tool: "clockify_invoices_payments_create",
    };
}

/**
 * The payments that a change to `status` deletes: all of them (money-owners.json rows 3 to 5, money-states.json rows 4 to 59).
 * Clockify refuses PAID and PARTIALLY_PAID for an invoice with payments, so those two delete none.
 */
async function paymentsDeletedBy(ctx: Context, invoiceId: string, status: (typeof INVOICE_STATUSES)[number]) {
    if (status === "PAID" || status === "PARTIALLY_PAID") return [];
    return (await listPayments(ctx, invoiceId))
        .map(({ id = "", amount, date, note }) => defined({ id, amount, date, note }))
        .sort((a, b) => a.id.localeCompare(b.id));
}

function paymentsText(payments: ReadonlyArray<{ amount?: number | null }>): string {
    const total = toMajor(payments.reduce((sum, { amount }) => sum + (amount ?? 0), 0)).toFixed(2);
    return `${payments.length} ${payments.length === 1 ? "payment" : "payments"}, ${total} in total`;
}

function normaliseInvoiceDate(value: string, dayAs = "T00:00:00Z"): string {
    const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
    const rfc3339 = /^\d{4}-\d{2}-\d{2}[Tt](?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:[Zz]|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(
        value,
    );
    if (!dateOnly && !rfc3339) throw new TypeError("not a date or RFC3339 datetime");

    normalizeDate(value.slice(0, 10));
    return dateOnly ? value + dayAs : value;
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

const invoiceSortInput = {
    sortColumn: z.enum(INVOICE_SORT_COLUMNS).optional().describe("Sort column: ID | CLIENT | DUE_ON | ISSUE_DATE | AMOUNT | BALANCE."),
    sortOrder: z.enum(INVOICE_SORT_ORDERS).optional().describe("Sort order: ASCENDING | DESCENDING."),
};

/** Clockify answers an invoice list as a bare array or as `{ invoices, total }`. */
function invoicePage(
    tool: string,
    response: { invoices?: unknown[]; total?: number } | unknown[],
    args: { page?: number | undefined; pageSize?: number | undefined },
    workspaceId: string,
) {
    const invoices = Array.isArray(response) ? response : (response.invoices ?? []);
    const total = Array.isArray(response) ? invoices.length : (response.total ?? invoices.length);
    const page = args.page ?? 1, pageSize = args.pageSize ?? DEFAULT_PAGE_SIZE;
    return successResult(tool, invoices, { workspaceId, count: invoices.length, total, page, pageSize, ...INVOICE_UNITS });
}

export function registerInvoiceDocumentTools(server: McpServer, ctx: Context): void {
    defineTool(
        server,
        "clockify_invoices_list",
        {
            title: "List invoices",
            description:
                "Requires invoice management access. List, sort and filter invoices by status.",
            inputSchema: {
                page: zNumberLike(z.number().int().min(1).default(1)).optional(),
                pageSize: zPageSize,
                status: z.enum(INVOICE_STATUSES).optional(),
                statuses: zStringList(z.array(z.enum(INVOICE_STATUSES))).optional(),
                ...invoiceSortInput,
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
                "page-size": args.pageSize ?? DEFAULT_PAGE_SIZE,
            };
            if (statuses.length > 0) req.statuses = statuses;
            if (args.sortColumn) req["sort-column"] = args.sortColumn;
            if (args.sortOrder) req["sort-order"] = args.sortOrder;
            const response: { invoices?: unknown[]; total?: number } | unknown[] = await ctx.client.invoices.list(req);
            return invoicePage("clockify_invoices_list", response, args, ctx.workspaceId);
        },
    );

    defineTool(
        server,
        "clockify_invoices_get",
        {
            title: "Get an invoice",
            description: "Requires invoice management access. Get invoice and items by ID.",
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
                ...INVOICE_WITH_ITEMS_UNITS,
            }, withTaxWarnings(invoice));
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_invoices_create",
        {
            title: "Create an invoice draft",
            description:
                "Requires invoice management access. Create a draft invoice for a client. Use YYYY-MM-DD (UTC midnight) or RFC3339.",
            inputSchema: {
                clientId: z.string().min(1).describe("ID or name."),
                number: z.string().min(1),
                currency: z.string().min(1).describe("ISO currency code, e.g. USD."),
                issuedDate: invoiceDateSchema,
                dueDate: invoiceDateSchema,
                timeViewMode: z.enum(["TIME_SENSITIVE_VIEW", "AGGREGATED_TIME_VIEW"]).optional(),
                note: z
                    .string()
                    .optional()
                    .describe(
                        "Set after creation with clockify_invoices_update.",
                    ),
                subject: z
                    .string()
                    .optional()
                    .describe(
                        "Set after creation with clockify_invoices_update.",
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
                    clientId: await resolveClientId(ctx, args.clientId),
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
                    | undefined = await dispatchedWrite(() => ctx.client.invoices.create(preview.request));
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
                "Requires invoice management access. Edit metadata and preserve untouched fields. Use clockify_invoices_update_status for status.",
            inputSchema: {
                invoiceId: z.string().min(1),
                clientId: z.string().min(1).optional().describe("ID or name."),
                number: z.string().min(1).optional(),
                currency: z.string().min(1).optional(),
                issuedDate: invoiceDateSchema.optional(),
                dueDate: invoiceDateSchema.optional(),
                note: z.string().optional(),
                subject: z.string().optional(),
                taxPercent: zNumberLike(z.number().min(0).max(100))
                    .optional()
                    .describe("Primary tax rate as a percent (e.g. 15 for 15%). A tax that was not charged before is added to every line item (TAX1)."),
                tax2Percent: zNumberLike(z.number().min(0).max(100))
                    .optional()
                    .describe("Secondary tax rate as a percent. A tax that was not charged before is added to every line item (TAX2)."),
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
                    clientId: fields.clientId && await resolveClientId(ctx, fields.clientId),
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
                // Another update leaves the lines as they are (live-open-tax-lines.json rows 19 to 64).
                const before = chargedTaxes(existing.visibleZeroFields, existing.tax, existing.tax2);
                const starts = chargedTaxes(body.visibleZeroFields, body.taxPercent, body.tax2Percent).some((tax) => !before.includes(tax));
                const taxesItems = starts && Array.isArray(existing.items) && existing.items.length > 0;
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
                const updated = await checkedWrite(
                    () => unchangedSincePreview("invoice", preview.id, preview.baseline, async () =>
                        replacedFields(invoiceUpdate.body, await ctx.client.invoices.get({ workspaceId: ctx.workspaceId, invoiceId: preview.id }), preview.patch)),
                    () => ctx.client.invoices.update(preview.request),
                );
                return successResult(
                    "clockify_invoices_update",
                    updated,
                    { workspaceId: ctx.workspaceId, invoiceId: preview.id, ...INVOICE_WITH_ITEMS_UNITS },
                    withTaxWarnings(updated, writeReceipt("updated", "invoice", preview.id, {
                        warnings: preview.warnings.map((warning) => (warning.code === ITEMS_TAXED.code ? ITEMS_TAXED : warning)),
                    })),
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
                "Requires invoice management access. Permanently delete invoice. Check billing impact.",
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
                await dispatchedWrite(() => ctx.client.invoices.delete(preview.request));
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
                "Requires invoice management access. Set the status. Deletes every payment: the preview lists them. The balance decides PAID and PARTIALLY_PAID.",
            inputSchema: {
                invoiceId: z.string().min(1),
                status: z.enum(INVOICE_STATUSES).describe("PAID follows payments: record one with clockify_invoices_payments_create."),
            },
            idempotent: true,
        },
        {
            preview: async (args) => {
                const deletedPayments = await paymentsDeletedBy(ctx, args.invoiceId, args.status);
                return {
                    action: "update_status",
                    entity: "invoice",
                    id: args.invoiceId,
                    status: args.status,
                    request: {
                        workspaceId: ctx.workspaceId,
                        invoiceId: args.invoiceId,
                        body: { invoiceStatus: args.status },
                    },
                    ...(deletedPayments.length > 0 && {
                        deletedPayments,
                        warning: `The status change deletes every payment of this invoice: ${paymentsText(deletedPayments)}. Note them if you have to record them again.`,
                    }),
                };
            },
            execute: async (preview) => {
                const { deletedPayments = [] } = preview;
                await checkedWrite(
                    () => unchangedSincePreview("invoice", preview.id, deletedPayments, () => paymentsDeletedBy(ctx, preview.id, preview.status)),
                    () => ctx.client.invoices.updateStatus(preview.request),
                );
                return successResult(
                    "clockify_invoices_update_status",
                    undefined,
                    { workspaceId: ctx.workspaceId, invoiceId: preview.id },
                    deletedPayments.length === 0 ? writeReceipt("updated", "invoice", preview.id) : {
                        entity: "invoice",
                        changed: {
                            updated: [{ type: "invoice", id: preview.id }],
                            deleted: deletedPayments.map(({ id }) => ({ type: "invoice_payment", id })),
                        },
                        warnings: [{
                            code: "payments_deleted",
                            message: `Clockify deleted every payment of this invoice: ${paymentsText(deletedPayments)}. Record a payment that still counts again with clockify_invoices_payments_create.`,
                        }],
                    },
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
                "Requires invoice management access. Import dated time and optional expenses.",
            inputSchema: {
                invoiceId: z.string().min(1),
                from: invoiceDateSchema.describe("First day, or a time in your time zone (a Z is ignored)."),
                to: invoiceDateSchema.describe("Last day, or a time as in from."),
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
                        status: z.enum(["ACTIVE", "ARCHIVED", "ALL"]).default("ALL").optional(),
                    })
                    .strict()
                    .optional()
                    .describe("Default: every project."),
                expenseFieldsForDetailedGroup: z
                    .array(z.enum(["PROJECT", "TASK", "CATEGORY", "NOTE", "DATE", "USER"]))
                    .optional(),
                expensesGroupBy: z.enum(["CATEGORY", "PROJECT", "USER"]).optional(),
                expensesGroupType: z.enum(["GROUPED", "DETAILED"]).optional(),
                roundTimeEntryDuration: z.boolean().optional().describe("true: round each entry by the workspace's rounding setting first. Lines have hours in 0.01 either way."),
                timeEntryFieldsForDetailedGroup: z
                    .array(z.enum(["PROJECT", "TASK", "TAGS", "DESCRIPTION", "DATE", "USER"]))
                    .optional()
                    .describe("DETAILED: what each line says. Default DESCRIPTION."),
                timeEntryPrimaryGroupBy: z.enum(["USER", "PROJECT", "DATE"]).optional().describe("GROUPED: default PROJECT."),
                timeEntrySecondaryGroupBy: z
                    .enum(["PROJECT", "USER", "TASK", "DATE", "DESCRIPTION", "NONE"])
                    .optional(),
            },
        },
        {
            preview: async (args) => {
                const { invoiceId, projectFilter, importExpenses = false, timeEntryGroupType = "GROUPED", from, to, ...fields } = args;
                const body: ClockifyRequestBody<ClockifyApi.ImportInvoiceItemsRequest> = defined({
                    ...(timeEntryGroupType === "GROUPED" && { timeEntryPrimaryGroupBy: "PROJECT" as const }),
                    // Without fields, each line has an empty description (money-imports.json row 32).
                    ...(timeEntryGroupType === "DETAILED" && { timeEntryFieldsForDetailedGroup: ["DESCRIPTION" as const] }),
                    ...defined(fields),
                    from: normaliseInvoiceDate(from),
                    to: normaliseInvoiceDate(to, "T23:59:59Z"),
                    importExpenses,
                    timeEntryGroupType,
                    projectFilter: { contains: "CONTAINS" as const, ids: [], status: "ALL" as const, ...defined(projectFilter ?? {}) },
                });
                const request: ClockifyApi.ImportInvoiceItemsRequest = {
                    workspaceId: ctx.workspaceId,
                    invoiceId,
                    body,
                };
                return { action: "import_time", entity: "invoice", id: invoiceId, request };
            },
            execute: async (preview) => {
                const { items: before } = await ctx.client.invoices.get({ workspaceId: ctx.workspaceId, invoiceId: preview.id });
                const imported = await dispatchedWrite(() => ctx.client.invoiceItems.import(preview.request));
                const nothingAdded = before && imported.items && imported.items.length <= before.length;
                return successResult(
                    "clockify_invoices_import_time",
                    imported,
                    {
                        workspaceId: ctx.workspaceId,
                        invoiceId: preview.id,
                        ...INVOICE_WITH_ITEMS_UNITS,
                    },
                    withTaxWarnings(imported, nothingAdded
                        ? { entity: "invoice", warnings: [NO_LINE_ADDED] }
                        : writeReceipt("updated", "invoice", preview.id)),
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
                "Requires invoice management access. Search invoice info by status or invoice number, with sorting and pagination.",
            inputSchema: {
                page: zNumberLike(z.number().int().min(1).default(1)).optional(),
                pageSize: zPageSize,
                statuses: zStringList(z.array(z.enum(INVOICE_STATUSES))).optional(),
                invoiceNumber: z
                    .string()
                    .optional()
                    .describe("Filter by a substring of the invoice number."),
                strictSearch: z
                    .boolean()
                    .optional()
                    .describe("When true, invoiceNumber must match exactly."),
                ...invoiceSortInput,
            },
        },
        async (args) => {
            const response: { invoices?: unknown[]; total?: number } | unknown[] = await ctx.client.invoices.filter({
                workspaceId: ctx.workspaceId,
                page: args.page ?? 1,
                pageSize: args.pageSize ?? DEFAULT_PAGE_SIZE,
                ...(args.statuses && args.statuses.length > 0 ? { statuses: args.statuses } : {}),
                ...(args.invoiceNumber ? { invoiceNumber: args.invoiceNumber } : {}),
                ...(args.strictSearch !== undefined ? { strictSearch: args.strictSearch } : {}),
                ...(args.sortColumn ? { sortColumn: args.sortColumn } : {}),
                ...(args.sortOrder ? { sortOrder: args.sortOrder } : {}),
            });
            return invoicePage("clockify_invoices_info", response, args, ctx.workspaceId);
        },
    );
}
