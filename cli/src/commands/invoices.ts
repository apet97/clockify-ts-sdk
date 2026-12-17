import { type ClockifyApi, type ClockifyRequestBody } from "@apet97/clockify115-sdk/requests";
import type { Command } from "commander";

import { printRecords } from "../output.js";
import { printReceipt } from "../receipt.js";
import { dispatchedWrite } from "../write-outcome.js";

import {
    clampPageSize,
    DEFAULT_PAGE_LIMIT,
    PAGE_LIMIT_HELP,
    parseIntArg,
    parseTimeViewMode,
    promoteDateBoundary,
    resolveContext,
    TIME_VIEW_MODE_HELP,
} from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import type { Registrar } from "./types.js";

export const registerInvoicesCommand: Registrar = (program, services) => {
    const invoices = program.command("invoices").description("Manage invoices.");

    leafCommand(invoices, "list", "read")
        .description("List invoices in the workspace.")
        .addHelpText("after", "\nExamples:\n" + "  $ clk115 invoices list\n")
        .option("--limit <n>", PAGE_LIMIT_HELP, parseIntArg, DEFAULT_PAGE_LIMIT)
        .option("--page <n>", "Page number.", parseIntArg, 1)
        .action(async function (this: Command, opts) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            const response = await client.invoices.list({
                workspaceId,
                page: opts.page,
                "page-size": clampPageSize(opts.limit),
            });
            const items = response.invoices ?? [];
            const rows = items.map((raw) => {
                const inv: Partial<ClockifyApi.InvoiceInfoV1> = raw;
                return {
                    id: inv.id ?? "",
                    number: inv.number ?? "",
                    client: inv.clientName ?? inv.clientId ?? "",
                    currency: inv.currency ?? "",
                    ...(output.mode === "table" ? { amount: inv.amount ?? "—" } : {
                        amount: inv.amount ?? 0,
                        totalMinor: inv.amount ?? null,
                        amountSource: inv.amount == null ? "unavailable" : "total",
                    }),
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
        .option("--time-view-mode <mode>", TIME_VIEW_MODE_HELP)
        .action(async function (this: Command, opts) {
            const body: ClockifyRequestBody<ClockifyApi.InvoiceCreateRequest> = {
                clientId: opts.client,
                number: opts.number,
                currency: opts.currency,
                issuedDate: normaliseInvoiceDate(opts.issued, "issued"),
                dueDate: normaliseInvoiceDate(opts.due, "due"),
            };
            if (opts.timeViewMode !== undefined) body.timeViewMode = parseTimeViewMode(opts.timeViewMode);
            const { client, workspaceId, output } = await resolveContext(this, services);
            const req: ClockifyApi.InvoiceCreateRequest = { workspaceId, body };
            const created: {
                id?: string;
                number?: string;
                status?: string;
                currency?: string;
                amount?: number;
            } = await dispatchedWrite(this, client.invoices.create(req));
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

function normaliseInvoiceDate(value: string, label: string): string {
    return promoteDateBoundary(value, label, "start");
}
