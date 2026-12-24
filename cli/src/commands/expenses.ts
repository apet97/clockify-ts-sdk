import { policy } from "@apet97/clockify115-sdk/behavior";
import { listExpensesFiltered } from "@apet97/clockify115-sdk/expense-list";
import { expenseAmountToWire } from "@apet97/clockify115-sdk/money";
import { isBillableWork } from "@apet97/clockify115-sdk/timer";
import { expenseChangeFields } from "@apet97/clockify115-sdk/updates";
import { InvalidArgumentError, type Command } from "commander";

import { UsageError } from "../failure.js";
import { resolveFlags } from "../flags.js";
import { pickFields, printObject, printRecords, printWarning, warnUnknownFields } from "../output.js";
import { dispatchedWrite } from "../write-outcome.js";

import {
    clampPageSize,
    LISTED_MONEY_HELP,
    majorUnits,
    MAX_PAGE_SIZE,
    parseFloatArg,
    parseIntArg,
    printDeleted,
    printScan,
    printWrote,
    promoteDateBoundary,
    requireCurrentUserId,
    resolveContext,
    rootProgram,
} from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import { resolveOptions } from "./resolve-refs.js";
import type { Registrar } from "./types.js";

const DEFAULT_EXPENSE_LIMIT = policy.paging.expenseCliLimit;
const MAX_EXPENSE_LIMIT = policy.paging.expenseMax;
const DEFAULT_EXPENSE_PAGE_SIZE = policy.paging.expenseDefault;
const DEFAULT_EXPENSE_PAGES = policy.paging.expensePages;
const MAX_EXPENSE_PAGES = policy.paging.expenseMaxPages;

/** Clockify multiplies the amount by the category's unit price when it has one (money-expenses.json rows 19 and 20). */
const EXPENSE_AMOUNT_HELP =
    "Amount in major currency units (42.50), not cents. In a category with a unit price, amount is the number of units and Clockify computes the total.";

interface ExpenseUpdateFields {
    amount: number;
    categoryId: string;
    date: string;
    projectId?: string;
    taskId?: string;
    notes?: string;
    billable?: boolean;
}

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
        .description("List your own expenses, or those of another person with --user.")
        .addHelpText(
            "after",
            LISTED_MONEY_HELP + "\nExamples:\n" +
                "  $ clk115 expenses list\n" +
                "  $ clk115 expenses list --json --with-meta\n" +
                "  $ clk115 expenses list --start 2026-06-01 --end 2026-06-30\n",
        )
        .option("--user <name|id>", "List the expenses of this person: name, email or ID. Clockify has no list of everybody's expenses.")
        .option("--with-meta", "Include scan metadata in JSON or as the final NDJSON line.")
        .option(
            "--limit <n>",
            `Total records to return (default ${DEFAULT_EXPENSE_LIMIT}, max ${MAX_EXPENSE_LIMIT}).`,
            parseIntArg,
            DEFAULT_EXPENSE_LIMIT,
        )
        .option(
            "--page-size <n>",
            `Records fetched per page (default ${DEFAULT_EXPENSE_PAGE_SIZE}, max ${MAX_PAGE_SIZE}).`,
            parseIntArg,
            DEFAULT_EXPENSE_PAGE_SIZE,
        )
        .option(
            "--max-pages <n>",
            `Maximum pages to scan (default ${DEFAULT_EXPENSE_PAGES}, max ${MAX_EXPENSE_PAGES}).`,
            parseIntArg,
            DEFAULT_EXPENSE_PAGES,
        )
        .option(
            "--offset <n>",
            "Matching rows to skip on the first page when resuming.",
            (value) => value === "0" ? 0 : parseIntArg(value),
            0,
        )
        .option("--page <n>", "Page number.", parseIntArg, 1)
        .option("--require-complete", "Print the rows, then exit 1 when more may be available.", false)
        .option(
            "--start <date>",
            "Inclusive start bound (YYYY-MM-DD or RFC3339 with explicit Z/offset).",
        )
        .option(
            "--end <date>",
            "Inclusive end bound (YYYY-MM-DD or RFC3339 with explicit Z/offset).",
        )
        .action(async function (this: Command, opts) {
            if (opts.withMeta && resolveFlags(rootProgram(this)).mode === "csv") {
                throw new UsageError("--with-meta needs --output json or ndjson.");
            }
            const { client, workspaceId, output } = await resolveContext(this, services);
            await resolveOptions(client, workspaceId, opts);
            let requested = false;
            const result = await listExpensesFiltered(
                (request) => {
                    requested = true;
                    return client.expenses.list(request);
                },
                { workspaceId, ...(opts.user !== undefined && { "user-id": opts.user as string }) },
                {
                    page: opts.page as number,
                    offset: opts.offset as number,
                    pageSize: clampPageSize(opts.pageSize as number),
                    limit: opts.limit as number,
                    maxPages: opts.maxPages as number,
                    ...(opts.start !== undefined ? { start: opts.start as string } : {}),
                    ...(opts.end !== undefined ? { end: opts.end as string } : {}),
                },
            ).catch((cause: unknown) => {
                if (!requested && cause instanceof RangeError) throw new UsageError(cause.message);
                throw cause;
            });
            const rows = result.items.map(({ id, category: categoryField, project, quantity, total, amount, currency, date, billable }: {
                id?: string;
                category?: { name?: string } | string | null;
                project?: { id?: string } | null;
                quantity?: number;
                total?: number;
                amount?: number;
                currency?: string;
                date?: string;
                billable?: boolean;
            }) => {
                const category =
                    typeof categoryField === "object" && categoryField !== null
                        ? categoryField.name ?? ""
                        : typeof categoryField === "string"
                          ? categoryField
                          : "";
                return {
                    id: id ?? "",
                    date: date ?? "",
                    category,
                    projectId: project?.id ?? "",
                    ...(output.mode === "table" ? { amount: majorUnits(total) } : {
                        amount: total ?? amount ?? quantity ?? 0,
                        totalMinor: total ?? null,
                        amountSource: total == null ? "unavailable" : "total",
                    }),
                    currency: currency ?? "",
                    billable: billable === true,
                };
            });
            for (const warning of result.warnings) printWarning(warning, output);
            const { meta } = result;
            let gap: string | undefined;
            if (meta.hasMore) {
                const continuation = meta.nextPage === undefined
                    ? "Reached the last supported page."
                    : `Keep the same filters and page size and append --page ${meta.nextPage} --offset ${meta.nextOffset ?? 0} --max-pages ${meta.nextMaxPages}`;
                const reason = rows.length === meta.limit
                    ? `Returned the requested --limit of ${meta.limit} expenses. More rows may be available.`
                    : "The --max-pages cap stopped the scan before all pages were examined. Matches may be missing.";
                gap = `${reason} ${continuation}`;
            }
            printScan(() => {
                if (opts.withMeta && output.mode === "json") {
                    const { fields, ...shape } = output;
                    warnUnknownFields(rows, output);
                    printObject({ items: rows.map((row) => pickFields(row, fields)), meta }, shape);
                    return;
                }
                printRecords(rows, output);
                if (opts.withMeta && output.mode === "ndjson") console.log(JSON.stringify({ meta }));
            }, gap, opts.requireComplete as boolean, output);
        });

    leafCommand(expenses, "create", "write")
        .requiredOption("--amount <n>", EXPENSE_AMOUNT_HELP, parseExpenseAmount)
        .requiredOption("--category <name|id>", "Expense category name or ID.")
        .requiredOption("--date <date>", "Expense date (YYYY-MM-DD or ISO).")
        .option("--user <name|id>", "Name, email or ID of the owner (defaults to the API-key owner).")
        .option("--project <name|id>", "Project name or ID.")
        .option("--task <name|id>", "Task name or ID. A name needs --project.")
        .option("--notes <text>", "Notes.")
        .option("--billable", "Mark as billable. Without a flag it is billable when its project is, and its task if it has one.")
        .option("--no-billable", "Mark as non-billable.")
        .description(
            "Create an expense from amount, category, and date; defaults the user to the API-key owner.",
        )
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 expenses create --amount 42.50 --category Travel --date 2026-06-01\n",
        )
        .action(async function (this: Command, opts) {
            const date = promoteDateBoundary(opts.date, "date", "start");
            const { client, workspaceId, output } = await resolveContext(this, services);
            await resolveOptions(client, workspaceId, opts);
            const userId =
                (opts.user as string | undefined) ||
                (await requireCurrentUserId(client, "pass --user"));
            const fields: ExpenseUpdateFields = {
                amount: opts.amount,
                categoryId: opts.category,
                date,
            };
            if (opts.project) fields.projectId = opts.project;
            if (opts.task) fields.taskId = opts.task;
            if (opts.notes !== undefined) fields.notes = opts.notes;
            // Clockify saves an expense without `billable` as not billable, and an invoice imports only billable ones.
            const work = opts.billable === undefined && opts.project
                ? await isBillableWork(client, { workspaceId, projectId: opts.project, taskId: opts.task }) : false;
            const billable = opts.billable ?? (work === true ? true : undefined);
            if (billable !== undefined) fields.billable = billable;
            const created: { id?: string } = await dispatchedWrite(this, () => client.expenses.create({
                ...fields,
                userId,
                workspaceId,
            }));
            const data = { id: created.id ?? "" };
            printWrote(output, {
                action: "expenses.create",
                entity: "expense",
                warnings: work === undefined
                    ? ["The project or its task could not be read, so it is not known whether this expense is billable. It was saved as not billable, and no invoice imports it. If the project is billable, repeat the values with `clk115 expenses update` and --billable."]
                    : [],
                verb: "created",
                ids: { expenseId: data.id },
                data,
                ref: { id: data.id },
                next: [
                    {
                        command: `clk115 expenses get ${data.id} --json`,
                        reason: "Verify the new expense.",
                    },
                ],
            });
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
        .requiredOption("--amount <n>", EXPENSE_AMOUNT_HELP, parseExpenseAmount)
        .requiredOption("--category <name|id>", "Expense category name or ID.")
        .requiredOption("--date <date>", "Expense date (YYYY-MM-DD or ISO).")
        .requiredOption("--user <name|id>", "Name, email or ID of the owner. Another person than now moves the expense to that person.")
        .option("--project <name|id>", "Project name or ID.")
        .option("--task <name|id>", "Task name or ID. A name needs --project.")
        .option("--notes <text>", "Notes.")
        .option("--billable", "Mark as billable.")
        .option("--no-billable", "Mark as non-billable.")
        .description(
            "Update an expense by ID (full replace of amount, category, date, plus any optional fields supplied).",
        )
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 expenses update expense_123 --amount 50 --category Travel \\\n" +
                "      --date 2026-06-01 --user \"Ana Kovac\"\n",
        )
        .action(async function (this: Command, id: string, opts) {
            const date = promoteDateBoundary(opts.date, "date", "start");
            const { client, workspaceId, output } = await resolveContext(this, services);
            await resolveOptions(client, workspaceId, opts);
            const fields: ExpenseUpdateFields = { amount: opts.amount, categoryId: opts.category, date };
            if (opts.project) fields.projectId = opts.project;
            if (opts.task) fields.taskId = opts.task;
            if (opts.notes !== undefined) fields.notes = opts.notes;
            if (opts.billable !== undefined) fields.billable = opts.billable;
            // Clockify keeps the owner unless changeFields has USER (money-expenses.json rows 43 and 51), and refuses a
            // move by a team manager (live-manager-expenses.json row 23), so USER goes only with another owner.
            const { userId: owner } = await client.expenses.get({ workspaceId, expenseId: id });
            const changeFields = expenseChangeFields({ ...fields, userId: owner === opts.user ? undefined : opts.user });
            const updated: { id?: string } = await dispatchedWrite(this, () => client.expenses.update({
                ...fields,
                changeFields,
                userId: opts.user,
                expenseId: id,
                workspaceId,
            }));
            const data = { id: updated.id ?? id };
            printWrote(output, {
                action: "expenses.update",
                entity: "expense",
                verb: "updated",
                ids: { expenseId: data.id },
                data,
                ref: { id: data.id },
                next: [
                    {
                        command: `clk115 expenses get ${data.id} --json`,
                        reason: "Verify the update.",
                    },
                ],
            });
        });

    leafCommand(expenses, "delete", "destructive")
        .argument("<id>", "Expense ID.")
        .description("Delete an expense by ID.")
        .addHelpText("after", "\nExamples:\n" + "  $ clk115 expenses delete expense_123\n")
        .action(async function (this: Command, id: string) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            await dispatchedWrite(this, () => client.expenses.delete({ workspaceId, expenseId: id }));
            printDeleted(output, {
                action: "expenses.delete",
                entity: "expense",
                id,
                ids: { expenseId: id },
                list: "expenses list",
            });
        });
};
