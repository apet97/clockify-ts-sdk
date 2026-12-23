import { type ClockifyApi, type ClockifyRequestBody } from "@apet97/clockify115-sdk/requests";
import type { Command } from "commander";

import { dispatchedWrite } from "../write-outcome.js";

import {
    clampPageSize,
    DEFAULT_PAGE_LIMIT,
    LISTED_MONEY_HELP,
    majorUnits,
    PAGE_LIMIT_HELP,
    parseIntArg,
    parseTimeViewMode,
    printPage,
    printWrote,
    promoteDateBoundary,
    resolveContext,
    TIME_VIEW_MODE_HELP,
} from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import { resolveOptions } from "./resolve-refs.js";
import type { Registrar } from "./types.js";

export const registerInvoicesCommand: Registrar = (program, services) => {
    const invoices = program.command("invoices").description("Manage invoices.");

    leafCommand(invoices, "list", "read")
        .description("List invoices in the workspace.")
        .addHelpText("after", LISTED_MONEY_HELP + "\nExamples:\n" + "  $ clk115 invoices list\n")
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
            const rows = items.map(({ id, number, clientName, clientId, currency, amount, status, issuedDate, dueDate }: Partial<ClockifyApi.InvoiceInfoV1>) => ({
                id: id ?? "",
                number: number ?? "",
                client: clientName ?? clientId ?? "",
                currency: currency ?? "",
                ...(output.mode === "table" ? { amount: majorUnits(amount) } : {
                    amount: amount ?? 0,
                    totalMinor: amount ?? null,
                    amountSource: amount == null ? "unavailable" : "total",
                }),
                status: status ?? "",
                issued: issuedDate ?? "",
                due: dueDate ?? "",
            }));
            printPage(rows, { page: opts.page, size: clampPageSize(opts.limit), noun: "invoices" }, output);
        });

    leafCommand(invoices, "create", "write")
        .description("Create an invoice draft.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 invoices create --client Acme --number INV-001 \\\n" +
                "      --currency USD --issued 2026-06-01 --due 2026-06-15\n",
        )
        .requiredOption("--client <name|id>", "Client name or ID.")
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
                issuedDate: promoteDateBoundary(opts.issued, "issued", "start"),
                dueDate: promoteDateBoundary(opts.due, "due", "start"),
            };
            if (opts.timeViewMode !== undefined) body.timeViewMode = parseTimeViewMode(opts.timeViewMode);
            const { client, workspaceId, output } = await resolveContext(this, services);
            await resolveOptions(client, workspaceId, opts);
            const req: ClockifyApi.InvoiceCreateRequest = { workspaceId, body: { ...body, clientId: opts.client } };
            const created: {
                id?: string;
                number?: string;
                status?: string;
                currency?: string;
                amount?: number;
            } = await dispatchedWrite(this, () => client.invoices.create(req));
            const data = {
                id: created.id ?? "",
                number: created.number ?? "",
                // Clockify answers a new invoice without its status and its amount.
                ...(created.status !== undefined && { status: created.status }),
                currency: created.currency ?? "",
                ...(created.amount !== undefined && { amount: created.amount }),
            };
            printWrote(output, {
                action: "invoices.create",
                entity: "invoice",
                verb: "created",
                ids: { invoiceId: data.id },
                data,
                ref: { id: data.id, name: data.number },
                next: [
                    {
                        command: "clk115 invoices list --json",
                        reason: "Verify the invoice draft appears.",
                    },
                ],
            });
        });
};
