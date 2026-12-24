import { policy } from "@apet97/clockify115-sdk/behavior";
import { listExpensesFiltered } from "@apet97/clockify115-sdk/expense-list";
import { mapPage } from "@apet97/clockify115-sdk/iter";
import { expenseCategoriesOf, findExpenseCategory } from "@apet97/clockify115-sdk/lookup";
import { defined, type ClockifyApi, type ClockifyRequestBody } from "@apet97/clockify115-sdk/requests";
import { looksLikeClockifyId, resolveUserFilter } from "@apet97/clockify115-sdk/resolve";
import { expenseCategoryUpdate, expenseChangeFields } from "@apet97/clockify115-sdk/updates";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE, zNumberLike, zPageSize } from "../arg-shapes.js";
import type { Context } from "../client.js";
import { checkedWrite, deleteAfterUpdateError, dispatchedWrite, defineGuardedTool, defineTool, entityId, replacedFields, successResult, unchangedSincePreview, writeReceipt } from "../result.js";
import { GuidedError } from "../workspace-diagnostics.js";

import { newExpenseBillable } from "./billable.js";
import { pageWithMeta } from "./paging.js";
import { clarifyResult } from "./resolve-clarify.js";
import { UnresolvedCurrentUserError, userRefHelpers } from "./user-refs.js";
import { resolveExpenseCategoryId, resolveProjectId, resolveTaskId, resolveUserId, validateDatePrefix } from "./workflows/resolve.js";

const MAX_EXPENSE_PAGE = policy.paging.expenseLast;
const DEFAULT_EXPENSE_LIMIT = policy.paging.expenseLimit;
const MAX_EXPENSE_LIMIT = policy.paging.expenseMax;
const DEFAULT_EXPENSE_PAGES = policy.paging.expensePages;
const MAX_EXPENSE_PAGES = policy.paging.expenseMaxPages;

type ExpenseUpdateBody = ClockifyRequestBody<ClockifyApi.UpdateExpensesRequest>;

function normaliseExpenseDate(value: string): string {
    validateDatePrefix(value);
    return /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00Z` : value;
}

/** Clockify multiplies the amount by the category's unit price when it has one (money-expenses.json rows 19 and 20). */
export const expenseAmount = zNumberLike(
    z.number().describe("MAJOR units (19.99 = $19.99), not cents. In a category with a unit price, amount is the number of units."),
);

const expenseAmountAndCategory = {
    amount: expenseAmount,
    categoryId: z.string().min(1).describe("ID or name."),
};

export function totalUnitOf(rows: ReadonlyArray<{ total?: unknown } | null | undefined>): { totalUnit?: "minor" } {
    return rows.some((row) => typeof row?.total === "number") ? { totalUnit: "minor" } : {};
}

async function currentUserId(ctx: Context): Promise<string> {
    try {
        return await userRefHelpers(ctx).selfUserId();
    } catch (cause) {
        if (!(cause instanceof UnresolvedCurrentUserError)) throw cause;
        throw new Error("Could not determine the current user ID; provide userId explicitly.", { cause });
    }
}

/** The project and the task of an expense, with the ID in the place of a name. */
async function expenseWork(ctx: Context, asked: { projectId?: string | undefined; taskId?: string | undefined }) {
    const projectId = asked.projectId && await resolveProjectId(ctx, asked.projectId);
    let { taskId } = asked;
    if (taskId && !looksLikeClockifyId(taskId)) {
        if (!projectId) {
            throw new GuidedError("invalid_request", "projectId is required to find a task by its name", {
                hint: "Pass projectId, the ID or name of the project of the task, or the ID of the task. clockify_expenses_get gives the project of the expense.", retryable: false,
            });
        }
        taskId = await resolveTaskId(ctx, projectId, taskId);
    }
    return { ...(projectId && { projectId }), ...(taskId && { taskId }) };
}

export function registerExpensesTools(server: McpServer, ctx: Context): void {
    defineTool(
        server,
        "clockify_expenses_list",
        {
            title: "List expenses",
            description: "List your own expenses, or those of the person in userId. For everybody's, use clockify_reports_expense.",
            inputSchema: {
                userId: z.string().trim().min(1).optional().describe("Workspace user ID, exact name, or `me`. Default: yours."),
                page: zNumberLike(z.number().int().min(1).max(MAX_EXPENSE_PAGE).default(1)).optional(),
                pageSize: zPageSize,
                offset: zNumberLike(z.number().int().min(0).max(MAX_PAGE_SIZE - 1).default(0)).optional(),
                limit: zNumberLike(z.number().int().min(1).max(MAX_EXPENSE_LIMIT).default(DEFAULT_EXPENSE_LIMIT)).optional(),
                maxPages: zNumberLike(z.number().int().min(1).max(MAX_EXPENSE_PAGES).default(DEFAULT_EXPENSE_PAGES)).optional(),
                start: z.string().trim().min(1).optional(),
                end: z.string().trim().min(1).optional(),
            },
        },
        async (args) => {
            const { listUsers, meUserId } = userRefHelpers(ctx);
            const person = await resolveUserFilter(args.userId, {
                verb: "list expenses for", meUserId: await meUserId(args.userId ?? ""), listUsers,
            });
            if (!person.ok) return clarifyResult("clockify_expenses_list", "userId", "user", person.clarify);
            const { userId } = person;
            const result = await listExpensesFiltered(
                ctx.client.expenses.list.bind(ctx.client.expenses),
                { workspaceId: ctx.workspaceId, ...(userId && { "user-id": userId }) },
                {
                    page: args.page ?? 1,
                    pageSize: args.pageSize ?? DEFAULT_PAGE_SIZE,
                    offset: args.offset ?? 0,
                    limit: args.limit ?? DEFAULT_EXPENSE_LIMIT,
                    maxPages: args.maxPages ?? DEFAULT_EXPENSE_PAGES,
                    ...(args.start !== undefined ? { start: args.start } : {}),
                    ...(args.end !== undefined ? { end: args.end } : {}),
                },
            );
            return successResult(
                "clockify_expenses_list",
                result.items,
                {
                    workspaceId: ctx.workspaceId,
                    ...(userId && { userId }),
                    count: result.items.length,
                    ...totalUnitOf(result.items),
                    ...result.meta,
                },
                {
                    warnings: result.warnings.map((message) => ({
                        code: "client_side_filter",
                        message,
                    })),
                    next:
                        result.meta.nextPage === undefined
                            ? []
                            : [
                                  {
                                      tool: "clockify_expenses_list",
                                      args: {
                                          ...(userId && { userId }),
                                          page: result.meta.nextPage,
                                          ...(result.meta.nextOffset === undefined
                                              ? {}
                                              : { offset: result.meta.nextOffset }),
                                          pageSize: result.meta.pageSize,
                                          limit: result.meta.limit,
                                          maxPages:
                                              result.meta.nextMaxPages ?? result.meta.maxPages,
                                          ...(args.start !== undefined
                                              ? { start: args.start }
                                              : {}),
                                          ...(args.end !== undefined ? { end: args.end } : {}),
                                      },
                                      reason: "Continue the bounded client-side expense scan.",
                                  },
                              ],
                },
            );
        },
    );

    defineTool(
        server,
        "clockify_expenses_get",
        {
            title: "Get an expense",
            description: "Fetch one expense by ID.",
            inputSchema: { expenseId: z.string().min(1) },
        },
        async (args) => {
            const expense = await ctx.client.expenses.get({
                workspaceId: ctx.workspaceId,
                expenseId: args.expenseId,
            });
            return successResult("clockify_expenses_get", expense, {
                workspaceId: ctx.workspaceId,
                expenseId: args.expenseId,
                ...totalUnitOf([expense]),
            });
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_expenses_delete",
        {
            title: "Delete an expense",
            description:
                "Permanently delete one expense by ID.",
            inputSchema: { expenseId: z.string().min(1) },
        },
        {
            preview: async (args) => ({
                action: "delete",
                entity: "expense",
                id: args.expenseId,
                request: { workspaceId: ctx.workspaceId, expenseId: args.expenseId },
            }),
            execute: async (preview) => {
                await dispatchedWrite(() => ctx.client.expenses.delete(preview.request));
                return successResult(
                    "clockify_expenses_delete",
                    { deleted: true, expenseId: preview.id },
                    { workspaceId: ctx.workspaceId, expenseId: preview.id },
                    writeReceipt("deleted", "expense", preview.id),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_expenses_create",
        {
            title: "Create an expense",
            description:
                "Create an expense by category, project and date. Amount in MAJOR units, or in units of a priced category. Defaults to the caller. For a receipt use clockify_api_expenses_create with the file as base64 in body.file.",
            inputSchema: {
                ...expenseAmountAndCategory,
                projectId: z.string().min(1).describe("ID or name."),
                date: z.string().min(1),
                taskId: z.string().optional().describe("ID or name."),
                notes: z.string().optional(),
                billable: z.boolean().optional(),
                userId: z.string().optional().describe("ID or name."),
            },
        },
        {
            preview: async (args) => {
                const work = await expenseWork(ctx, args);
                const { fields, warnings } = await newExpenseBillable(ctx, args.billable, work);
                const request: ClockifyApi.ExpenseCreateRequest = defined({
                    ...args,
                    ...work,
                    ...fields,
                    date: normaliseExpenseDate(args.date),
                    categoryId: await resolveExpenseCategoryId(ctx, args.categoryId),
                    userId: args.userId ? await resolveUserId(ctx, args.userId) : await currentUserId(ctx),
                    workspaceId: ctx.workspaceId,
                });
                return { action: "create", entity: "expense", request, ...(warnings.length > 0 && { warnings }) };
            },
            execute: async (preview) => {
                const created = await dispatchedWrite(() => ctx.client.expenses.create(preview.request));
                return successResult(
                    "clockify_expenses_create",
                    created,
                    { workspaceId: ctx.workspaceId, ...totalUnitOf([created]) },
                    writeReceipt("created", "expense", { id: entityId(created) }, { warnings: preview.warnings ?? [] }),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_expenses_update",
        {
            title: "Update an expense",
            description:
                "Update an expense by ID (full replace of amount, category, date, plus any optional fields supplied). Amount in MAJOR units, or in units of a priced category. For a receipt use clockify_api_expenses_update with the file as base64 in body.file.",
            inputSchema: {
                expenseId: z.string().min(1),
                ...expenseAmountAndCategory,
                date: z.string().min(1),
                projectId: z.string().optional().describe("ID or name."),
                taskId: z.string().optional().describe("ID or name."),
                notes: z.string().optional(),
                billable: z.boolean().optional(),
                userId: z.string().optional().describe("ID or name."),
            },
            idempotent: true,
        },
        {
            preview: async (args) => {
                const { expenseId, ...rest } = args;
                const fields = { ...rest, ...(await expenseWork(ctx, rest)) };
                const body: ExpenseUpdateBody = defined({
                    ...fields,
                    categoryId: await resolveExpenseCategoryId(ctx, args.categoryId),
                    date: normaliseExpenseDate(args.date),
                    changeFields: expenseChangeFields(fields),
                    userId: args.userId ? await resolveUserId(ctx, args.userId) : await currentUserId(ctx),
                });
                return {
                    action: "update",
                    entity: "expense",
                    id: expenseId,
                    request: { body, workspaceId: ctx.workspaceId, expenseId },
                };
            },
            execute: async (preview) => {
                const updated = await dispatchedWrite(() => ctx.client.expenses.update(preview.request));
                return successResult(
                    "clockify_expenses_update",
                    updated,
                    { workspaceId: ctx.workspaceId, expenseId: preview.id, ...totalUnitOf([updated]) },
                    writeReceipt("updated", "expense", preview.id),
                );
            },
        },
    );

    defineTool(
        server,
        "clockify_expenses_categories_list",
        {
            title: "List expense categories",
            description: "List workspace expense categories with bounded pagination controls.",
            inputSchema: {
                page: zNumberLike(z.number().int().min(1).default(1)).optional(),
                pageSize: zPageSize,
            },
        },
        async (args) => {
            const page = args.page ?? 1;
            const pageSize = args.pageSize ?? DEFAULT_PAGE_SIZE;
            const { items, meta } = await pageWithMeta(
                mapPage(
                    ctx.client.expenseCategories.list({
                        workspaceId: ctx.workspaceId,
                        page,
                        "page-size": pageSize,
                    }),
                    expenseCategoriesOf,
                ),
                { workspaceId: ctx.workspaceId, page, pageSize },
            );
            return successResult("clockify_expenses_categories_list", items, {
                ...meta,
            });
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_expenses_categories_create",
        {
            title: "Create an expense category",
            description:
                "Create a new expense category. Use unit/priceInCents when you want fixed-price categories.",
            inputSchema: {
                name: z.string().min(1),
                unit: z.string().optional(),
                priceInCents: zNumberLike(z.number().int()).optional(),
                hasUnitPrice: z.boolean().optional(),
            },
        },
        {
            preview: async (args) => {
                const body: ClockifyRequestBody<ClockifyApi.ExpenseCategoryRequest> = {
                    name: args.name,
                };
                if (args.unit) body.unit = args.unit;
                if (args.priceInCents !== undefined) body.priceInCents = args.priceInCents;
                if (args.hasUnitPrice !== undefined) body.hasUnitPrice = args.hasUnitPrice;
                return {
                    action: "create",
                    entity: "expense_category",
                    name: args.name,
                    request: { workspaceId: ctx.workspaceId, body },
                };
            },
            execute: async (preview) => {
                const created = await dispatchedWrite(() => ctx.client.expenseCategories.create(preview.request));
                return successResult(
                    "clockify_expenses_categories_create",
                    created,
                    { workspaceId: ctx.workspaceId },
                    writeReceipt("created", "expense_category", {
                        id: entityId(created),
                        name: preview.name,
                    }),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_expenses_categories_update",
        {
            title: "Update an expense category",
            description: "Update an expense category name, unit pricing, or price behavior by ID.",
            inputSchema: {
                categoryId: z.string().min(1),
                name: z.string().min(1).optional(),
                unit: z.string().optional(),
                priceInCents: zNumberLike(z.number().int()).optional(),
                hasUnitPrice: z.boolean().optional(),
            },
            idempotent: true,
        },
        {
            preview: async (args) => {
                const current = await findExpenseCategory(ctx.client, {
                    workspaceId: ctx.workspaceId,
                    categoryId: args.categoryId,
                });
                if (current === undefined) {
                    throw new TypeError(
                        "Cannot update expense category: current category was not found.",
                    );
                }
                const patch = {
                    name: args.name,
                    unit: args.unit,
                    priceInCents: args.priceInCents,
                    hasUnitPrice: args.hasUnitPrice,
                };
                const body = expenseCategoryUpdate.body(current, patch);
                if (expenseCategoryUpdate.changed(current, patch).length === 0) {
                    throw new TypeError(
                        "Expense category update is a no-op; provide a changed field.",
                    );
                }
                const req: ClockifyApi.UpdateExpenseCategoriesRequest = {
                    body,
                    workspaceId: ctx.workspaceId,
                    categoryId: args.categoryId,
                };
                return {
                    action: "update",
                    entity: "expense_category",
                    id: args.categoryId,
                    request: req,
                    patch,
                    baseline: replacedFields(expenseCategoryUpdate.body, current, patch),
                };
            },
            execute: async (preview) => {
                const updated = await checkedWrite(
                    () => unchangedSincePreview("expense category", preview.id, preview.baseline, async () => {
                        const now = await findExpenseCategory(ctx.client, { workspaceId: ctx.workspaceId, categoryId: preview.id });
                        return now === undefined ? undefined : replacedFields(expenseCategoryUpdate.body, now, preview.patch);
                    }),
                    () => ctx.client.expenseCategories.update(preview.request),
                );
                return successResult(
                    "clockify_expenses_categories_update",
                    updated,
                    { workspaceId: ctx.workspaceId, categoryId: preview.id },
                    writeReceipt("updated", "expense_category", preview.id),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_expenses_categories_delete",
        {
            title: "Delete an expense category",
            description:
                "Permanently delete an expense category by ID.",
            inputSchema: { categoryId: z.string().min(1) },
        },
        {
            preview: async (args) => ({
                action: "archive_then_delete",
                entity: "expense_category",
                id: args.categoryId,
                archiveRequest: {
                    workspaceId: ctx.workspaceId,
                    categoryId: args.categoryId,
                    archived: true,
                },
                deleteRequest: { workspaceId: ctx.workspaceId, categoryId: args.categoryId },
            }),
            execute: async (preview) => {
                await dispatchedWrite(() => ctx.client.expenseCategories.archive(preview.archiveRequest));
                try {
                    await dispatchedWrite(() => ctx.client.expenseCategories.delete(preview.deleteRequest));
                } catch (err) {
                    return deleteAfterUpdateError("clockify_expenses_categories_delete", err, {
                        type: "expense_category", id: preview.id, state: "archived",
                    });
                }
                return successResult(
                    "clockify_expenses_categories_delete",
                    { deleted: true, categoryId: preview.id },
                    { workspaceId: ctx.workspaceId, categoryId: preview.id },
                    writeReceipt("deleted", "expense_category", preview.id),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_expenses_categories_archive",
        {
            title: "Archive or reactivate an expense category",
            description: "Archive an expense category.",
            inputSchema: {
                categoryId: z.string().min(1),
                archived: z.boolean(),
            },
            idempotent: true,
        },
        {
            preview: async (args) => ({
                action: args.archived ? "archive" : "reactivate",
                entity: "expense_category",
                id: args.categoryId,
                request: {
                    workspaceId: ctx.workspaceId,
                    categoryId: args.categoryId,
                    body: { archived: args.archived },
                },
            }),
            execute: async (preview) => {
                const archived = await dispatchedWrite(() => ctx.client.expenseCategories.archive(preview.request));
                return successResult(
                    "clockify_expenses_categories_archive",
                    archived,
                    { workspaceId: ctx.workspaceId, categoryId: preview.id },
                    writeReceipt("updated", "expense_category", preview.id),
                );
            },
        },
    );
}
