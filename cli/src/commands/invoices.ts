/**
 * `clk115 invoices list` / `clk115 invoices create`.
 */
import { type ClockifyApi, type ClockifyRequestBody } from "clockify-sdk-ts-115/requests";
import type { Command } from "commander";

import { UsageError } from "../failure.js";
import { printRecords } from "../output.js";
import { printReceipt } from "../receipt.js";

import { clampPageSize, parseIntArg, promoteDateBoundary, resolveContext } from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import type { Registrar } from "./types.js";

/** The wire enum for `InvoiceCreateRequest.timeViewMode`. The `satisfies`
 *  clause makes a future spec change red the type-check instead of drifting. */
const TIME_VIEW_MODES = [
    "TIME_SENSITIVE_VIEW",
    "AGGREGATED_TIME_VIEW",
] as const satisfies readonly ClockifyApi.TimeViewMode[];

export const registerInvoicesCommand: Registrar = (program, services) => {
    const invoices = program.command("invoices").description("Manage invoices.");

    leafCommand(invoices, "list", "read")
        .description("List invoices in the workspace.")
        .addHelpText("after", "\nExamples:\n" + "  $ clk115 invoices list\n")
        .option("--limit <n>", "Items per page (default 25, max 200).", parseIntArg, 25)
        .option("--page <n>", "Page number.", parseIntArg, 1)
        .action(async function (this: Command, opts) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            const response = (await client.invoices.list({
                workspaceId,
                page: opts.page,
                "page-size": clampPageSize(opts.limit, 200),
            })) as {
                invoices?: unknown[];
            };
            const items = response.invoices ?? [];
            const rows = items.map((raw) => {
                const inv = raw as {
                    id?: string;
                    number?: string;
                    clientId?: string;
                    clientName?: string;
                    currency?: string;
                    amount?: number;
                    status?: string;
                    issuedDate?: string;
                    dueDate?: string;
                };
                return {
                    id: inv.id ?? "",
                    number: inv.number ?? "",
                    client: inv.clientName ?? inv.clientId ?? "",
                    currency: inv.currency ?? "",
                    amount: inv.amount ?? 0,
                    status: inv.status ?? "",
                    issued: inv.issuedDate ?? "",
                    due: inv.dueDate ?? "",
                };
            });
            printRecords(rows, output);
        });

    leafCommand(invoices, "create", "write")
        .description("Create an invoice draft.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 invoices create --client client_123 --number INV-001 \\\n" +
                "      --currency USD --issued 2026-06-01 --due 2026-06-15\n",
        )
        .requiredOption("--client <id>", "Client ID.")
        .requiredOption("--number <text>", "Invoice number.")
        .requiredOption("--currency <code>", "ISO currency code (e.g. USD, EUR).")
        .requiredOption("--issued <date>", "Issued date (YYYY-MM-DD or RFC3339).")
        .requiredOption("--due <date>", "Due date (YYYY-MM-DD or RFC3339).")
        .option("--time-view-mode <mode>", "Time view mode: TIME_SENSITIVE_VIEW or AGGREGATED_TIME_VIEW.")
        .action(async function (this: Command, opts) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            const body: ClockifyRequestBody<ClockifyApi.InvoiceCreateRequest> = {
                clientId: opts.client,
                number: opts.number,
                currency: opts.currency,
                issuedDate: normaliseInvoiceDate(opts.issued, "issued"),
                dueDate: normaliseInvoiceDate(opts.due, "due"),
            };
            if (opts.timeViewMode !== undefined) {
                const mode = String(opts.timeViewMode).toUpperCase();
                if (!(TIME_VIEW_MODES as readonly string[]).includes(mode)) {
                    throw new UsageError(
                        `Unknown --time-view-mode "${String(opts.timeViewMode)}". Provide one of: ${TIME_VIEW_MODES.join(", ")}.`,
                    );
                }
                body.timeViewMode = mode as ClockifyApi.TimeViewMode;
            }
            const req: ClockifyApi.InvoiceCreateRequest = { workspaceId, body };
            const created = (await client.invoices.create(req)) as {
                id?: string;
                number?: string;
                status?: string;
                currency?: string;
                amount?: number;
            };
            const data = {
                id: created.id ?? "",
                number: created.number ?? "",
                status: created.status ?? "",
                currency: created.currency ?? "",
                amount: created.amount ?? 0,
            };
            printReceipt(
                {
                    ok: true,
                    action: "invoices.create",
                    entity: "invoice",
                    ids: { invoiceId: data.id },
                    data,
                    changed: { created: [{ type: "invoice", id: data.id, name: data.number }] },
                    next: [
                        {
                            command: "clk115 invoices list --json",
                            reason: "Verify the invoice draft appears.",
                        },
                    ],
                },
                output,
            );
        });
};

// Clockify's invoice API expects an RFC3339 datetime, but CLI users
// naturally type `--issued 2026-05-26`. Promote a date-only value to
// midnight UTC so the call doesn't 400 on a format mismatch.
function normaliseInvoiceDate(value: string, label: string): string {
    return promoteDateBoundary(value, label, "start");
}
