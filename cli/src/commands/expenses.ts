/**
 * `clk115 expenses {list,create,get,update,delete}`. `create` posts a scalar
 * body (no receipt upload required): the live create-expense endpoint validates
 * the scalar fields, and the synced SDK's `ExpenseCreateRequestFlattened.file`
 * is OPTIONAL, so this mirrors the MCP `clockify_expenses_create` tool and the
 * raw SDK `expenses.create`. Like that tool, `--user` defaults to the API-key
 * owner. Unlike the MCP tool, `--category` takes a raw category ID (the CLI does
 * not resolve category names — same as `expenses update`).
 */
import { listExpensesFiltered } from "clockify-sdk-ts-115/expense-list";
import { expenseAmountToWire } from "clockify-sdk-ts-115/money";
import { InvalidArgumentError, type Command } from "commander";

import { UsageError } from "../failure.js";
import { printNdjson, printObject, printRecords, printWarning } from "../output.js";
import { printReceipt } from "../receipt.js";
import { dispatchedWrite } from "../write-outcome.js";

import {
    clampPageSize,
    parseFloatArg,
    parseIntArg,
    promoteDateBoundary,
    requireCurrentUserId,
    resolveContext,
} from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import type { Registrar } from "./types.js";

// Clockify's expense PUT needs an explicit list of which fields to apply;
// derive it from the scalar fields the caller actually supplied (mirrors
// the MCP `clockify_expenses_update` tool).
const EXPENSE_CHANGE_FIELDS = {
    amount: "AMOUNT",
    date: "DATE",
    projectId: "PROJECT",
    taskId: "TASK",
    categoryId: "CATEGORY",
    notes: "NOTES",
    billable: "BILLABLE",
} as const;

type ExpenseChangeField = (typeof EXPENSE_CHANGE_FIELDS)[keyof typeof EXPENSE_CHANGE_FIELDS];

interface ExpenseUpdateFields {
    amount: number;
    categoryId: string;
    date: string;
    projectId?: string;
    taskId?: string;
    notes?: string;
    billable?: boolean;
}

function expenseChangeFields(fields: ExpenseUpdateFields): ExpenseChangeField[] {
    return Object.entries(EXPENSE_CHANGE_FIELDS)
        .filter(([key]) => fields[key as keyof ExpenseUpdateFields] !== undefined)
        .map(([, value]) => value);
}

/** `--amount` in major units, refused when the number sent could differ from the one typed. */
function parseExpenseAmount(value: string): number {
    const amount = parseFloatArg(value);
    try {
        return expenseAmountToWire(amount);
    } catch (cause) {
        if (!(cause instanceof RangeError)) throw cause;
        throw new InvalidArgumentError(`must not exceed ${Number.MAX_SAFE_INTEGER}, the largest amount that can be sent exactly.`);
    }
}

export const registerExpensesCommand: Registrar = (program, services) => {
    const expenses = program.command("expenses").description("Inspect workspace expenses.");

    leafCommand(expenses, "list", "read")
        .description("List expenses in the workspace.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 expenses list\n" +
                "  $ clk115 expenses list --json --with-meta\n" +
                "  $ clk115 expenses list --start 2026-06-01 --end 2026-06-30\n",
        )
        .option("--with-meta", "Include scan metadata in JSON or as the final NDJSON line.")
        .option("--limit <n>", "Total records to return (default 25, max 10000).", parseIntArg, 25)
        .option(
            "--page-size <n>",
            "Records fetched per page (default 50, max 200).",
            parseIntArg,
            50,
        )
        .option(
            "--max-pages <n>",
            "Maximum pages to scan (default 100, max 1000).",
            parseIntArg,
            100,
        )
        .option(
            "--offset <n>",
            "Matching rows to skip on the first page when resuming.",
            (value) => value === "0" ? 0 : parseIntArg(value),
            0,
        )
        .option("--page <n>", "Page number.", parseIntArg, 1)
        .option(
            "--start <date>",
            "Inclusive start bound (YYYY-MM-DD or RFC3339 with explicit Z/offset).",
        )
        .option(
            "--end <date>",
            "Inclusive end bound (YYYY-MM-DD or RFC3339 with explicit Z/offset).",
        )
        .action(async function (this: Command, opts) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            let requested = false;
            const result = await listExpensesFiltered(
                (request) => {
                    requested = true;
                    return client.expenses.list(request);
                },
                { workspaceId },
                {
                    page: opts.page as number,
                    offset: opts.offset as number,
                    pageSize: clampPageSize(opts.pageSize as number, 200),
                    limit: opts.limit as number,
                    maxPages: opts.maxPages as number,
                    ...(opts.start !== undefined ? { start: opts.start as string } : {}),
                    ...(opts.end !== undefined ? { end: opts.end as string } : {}),
                },
            ).catch((cause: unknown) => {
                // Only the SDK's local scan-bound checks precede the first fetch.
                if (!requested && cause instanceof RangeError) throw new UsageError(cause.message);
                throw cause;
            });
            const rows = result.items.map((raw) => {
                const e = raw as {
                    id?: string;
                    // The live API can answer `category: null`; the generated
                    // type does not model that, so widen it here.
                    category?: { name?: string } | string | null;
                    project?: { id?: string } | null;
                    quantity?: number;
                    total?: number;
                    amount?: number;
                    currency?: string;
                    date?: string;
                    billable?: boolean;
                };
                const category =
                    typeof e.category === "object" && e.category !== null
                        ? e.category.name ?? ""
                        : typeof e.category === "string"
                          ? e.category
                          : "";
                return {
                    id: e.id ?? "",
                    date: e.date ?? "",
                    category,
                    projectId: e.project?.id ?? "",
                    ...(output.mode === "table" ? { amount: e.total ?? "—" } : {
                        amount: e.total ?? e.amount ?? e.quantity ?? 0,
                        totalMinor: e.total ?? null,
                        amountSource: e.total == null ? "unavailable" : "total",
                    }),
                    currency: e.currency ?? "",
                    billable: e.billable === true,
                };
            });
            for (const warning of result.warnings) printWarning(warning, output);
            const { meta } = result;
            if (meta.hasMore) {
                const continuation = meta.nextPage === undefined
                    ? "Reached the last supported page."
                    : `Keep the same filters and page size and append --page ${meta.nextPage} --offset ${meta.nextOffset ?? 0} --max-pages ${meta.nextMaxPages}`;
                const reason = rows.length === meta.limit
                    ? `Returned the requested --limit of ${meta.limit} expenses. More rows may be available.`
                    : "The --max-pages cap stopped the scan before all pages were examined. Matches may be missing.";
                printWarning(`${reason} ${continuation}`, output);
            }
            if (opts.withMeta && output.mode === "json") {
                printObject({ items: rows, meta }, output);
                return;
            }
            printRecords(rows, output);
            if (opts.withMeta && output.mode === "ndjson") printNdjson({ meta });
        });

    leafCommand(expenses, "create", "write")
        .requiredOption("--amount <n>", "Amount.", parseExpenseAmount)
        .requiredOption("--category <id>", "Expense category ID.")
        .requiredOption("--date <date>", "Expense date (YYYY-MM-DD or ISO).")
        .option("--user <id>", "Owning user ID (defaults to the API-key owner).")
        .option("--project <id>", "Project ID.")
        .option("--task <id>", "Task ID.")
        .option("--notes <text>", "Notes.")
        .option("--billable", "Mark as billable.")
        .option("--no-billable", "Mark as non-billable.")
        .description(
            "Create an expense from amount, category, and date; defaults the user to the API-key owner.",
        )
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 expenses create --amount 42.50 --category cat_123 --date 2026-06-01\n",
        )
        .action(async function (this: Command, opts) {
            const date = promoteDateBoundary(opts.date, "date", "start");
            const { client, workspaceId, output } = await resolveContext(this, services);
            const userId =
                (opts.user as string | undefined) ||
                (await requireCurrentUserId(client, "pass --user"));
            // Create is a POST: unlike the expense PUT it needs no changeFields list.
            const fields: ExpenseUpdateFields = {
                amount: opts.amount,
                categoryId: opts.category,
                date,
            };
            if (opts.project) fields.projectId = opts.project;
            if (opts.task) fields.taskId = opts.task;
            if (opts.notes !== undefined) fields.notes = opts.notes;
            if (opts.billable !== undefined) fields.billable = opts.billable;
            // No cast needed: the create request's multipart `file` is optional, so
            // the scalar body type-checks directly (unlike the expense PUT).
            const created = (await dispatchedWrite(this, client.expenses.create({
                ...fields,
                userId,
                workspaceId,
            }))) as { id?: string };
            const data = { id: created.id ?? "" };
            printReceipt(
                {
                    ok: true,
                    action: "expenses.create",
                    entity: "expense",
                    ids: { expenseId: data.id },
                    data,
                    changed: { created: [{ type: "expense", id: data.id }] },
                    next: [
                        {
                            command: `clk115 expenses get ${data.id} --json`,
                            reason: "Verify the new expense.",
                        },
                    ],
                },
                output,
            );
        });

    leafCommand(expenses, "get", "read")
        .argument("<id>", "Expense ID.")
        .description("Get one expense by ID.")
        .addHelpText("after", "\nExamples:\n" + "  $ clk115 expenses get expense_123\n")
        .action(async function (this: Command, id: string) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            const expense = await client.expenses.get({ workspaceId, expenseId: id });
            printObject(expense, output);
        });

    leafCommand(expenses, "update", "write")
        .argument("<id>", "Expense ID.")
        .requiredOption("--amount <n>", "Amount.", parseExpenseAmount)
        .requiredOption("--category <id>", "Expense category ID.")
        .requiredOption("--date <date>", "Expense date (YYYY-MM-DD or ISO).")
        .requiredOption("--user <id>", "Owning user ID.")
        .option("--project <id>", "Project ID.")
        .option("--task <id>", "Task ID.")
        .option("--notes <text>", "Notes.")
        .option("--billable", "Mark as billable.")
        .option("--no-billable", "Mark as non-billable.")
        .description(
            "Update an expense by ID (full replace of amount, category, date, plus any optional fields supplied).",
        )
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 expenses update expense_123 --amount 50 --category cat_123 \\\n" +
                "      --date 2026-06-01 --user user_123\n",
        )
        .action(async function (this: Command, id: string, opts) {
            const fields: ExpenseUpdateFields = {
                amount: opts.amount,
                categoryId: opts.category,
                date: promoteDateBoundary(opts.date, "date", "start"),
            };
            const { client, workspaceId, output } = await resolveContext(this, services);

            if (opts.project) fields.projectId = opts.project;
            if (opts.task) fields.taskId = opts.task;
            if (opts.notes !== undefined) fields.notes = opts.notes;
            if (opts.billable !== undefined) fields.billable = opts.billable;
            const updated = (await dispatchedWrite(this, client.expenses.update({
                ...fields,
                changeFields: expenseChangeFields(fields),
                userId: opts.user,
                expenseId: id,
                workspaceId,
            }))) as { id?: string };
            const data = { id: updated.id ?? id };
            printReceipt(
                {
                    ok: true,
                    action: "expenses.update",
                    entity: "expense",
                    ids: { expenseId: data.id },
                    data,
                    changed: { updated: [{ type: "expense", id: data.id }] },
                    next: [
                        {
                            command: `clk115 expenses get ${data.id} --json`,
                            reason: "Verify the update.",
                        },
                    ],
                },
                output,
            );
        });

    leafCommand(expenses, "delete", "destructive")
        .argument("<id>", "Expense ID.")
        .description("Delete an expense by ID.")
        .addHelpText("after", "\nExamples:\n" + "  $ clk115 expenses delete expense_123\n")
        .action(async function (this: Command, id: string) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            await dispatchedWrite(this, client.expenses.delete({ workspaceId, expenseId: id }));
            printReceipt(
                {
                    ok: true,
                    action: "expenses.delete",
                    entity: "expense",
                    ids: { expenseId: id },
                    data: { id, deleted: true, message: `deleted expense ${id}` },
                    changed: { deleted: [{ type: "expense", id }] },
                    next: [
                        {
                            command: "clk115 expenses list --json",
                            reason: "Verify the expense no longer appears.",
                        },
                    ],
                },
                output,
            );
        });
};
