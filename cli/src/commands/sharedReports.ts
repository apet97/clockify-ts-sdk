/**
 * `clk115 shared-reports {list,view,create,update,delete}` — the shareable
 * (public-link) report definitions surfaced under the reports host. `list`,
 * `create`, `update`, and `delete` are workspace-scoped; `view` is keyed only
 * by the shared-report id (NO workspace scope — the generated method carries
 * the reports-host baseUrl) and returns the rendered report payload.
 */
import { type ClockifyApi, type ClockifyRequestBody } from "clockify-sdk-ts-115/requests";
import type { Command } from "commander";

import { UsageError } from "../failure.js";
import { printObject, printRecords, type OutputRecord } from "../output.js";
import { printReceipt } from "../receipt.js";
import { dispatchedWrite } from "../write-outcome.js";

import { parseTimeViewMode, resolveBaseContext, resolveContext, TIME_VIEW_MODE_HELP } from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import type { Registrar } from "./types.js";

/**
 * The `view` route wraps every payload in a binary response. Supported CLI
 * formats are text-safe, so decode once and parse JSON when possible.
 */
async function readReportBody(response: {
    arrayBuffer: () => Promise<ArrayBuffer>;
}): Promise<OutputRecord> {
    const buffer = await response.arrayBuffer();
    const text = new TextDecoder().decode(buffer);
    if (!text) return { body: "" };
    try {
        const parsed: unknown = JSON.parse(text);
        if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
            return parsed as OutputRecord;
        }
        return { body: parsed };
    } catch {
        return { body: text };
    }
}

export const SHARED_REPORT_TYPES = [
    "SUMMARY",
    "DETAILED",
    "WEEKLY",
    "EXPENSE_DETAILED",
    "INVOICE_TIME",
    "KIOSK_PIN_LIST",
    "ATTENDANCE_DETAILED",
    "ATTENDANCE_SUMMARY",
    "ASSIGNMENT_LIST",
    "ASSIGNMENT_SCHEDULE",
    "APPROVAL_DETAILED",
    "APPROVAL_SUMMARY",
    "BALANCE_LIST",
    "INVOICE_AMOUNT_LIST",
    "INVOICE_DETAILED",
    "TIMEOFF_DETAILED",
    "TIMEOFF_HOLIDAY",
    "TIMEOFF_BALANCE",
    "EXPENSE_SUMMARY",
] as const;

export const SHARED_REPORT_FILTER_EXPORT_TYPES = ["JSON_V1", "JSON", "CSV", "XLSX", "PDF"] as const;
const SHARED_REPORT_VIEW_EXPORT_TYPES = ["JSON_V1", "JSON", "CSV"] as const;
export const SUMMARY_GROUPS = [
    "CLIENT",
    "PROJECT",
    "TASK",
    "DATE",
    "WEEK",
    "MONTH",
    "TIMEENTRY",
    "USER",
    "TAG",
] as const satisfies readonly ClockifyApi.SummaryGroup[];

export const registerSharedReportsCommand: Registrar = (program, services) => {
    const shared = program
        .command("shared-reports")
        .description("Manage shared (public-link) reports.");

    leafCommand(shared, "list", "read")
        .description("List the workspace's shared (public-link) reports.")
        .addHelpText("after", "\nExamples:\n" + "  $ clk115 shared-reports list\n")
        .action(async function (this: Command) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            const response = await client.sharedReports.list({ workspaceId });
            const rows = (response.reports ?? []).map((report) => ({
                id: report.id ?? "",
                name: report.name ?? "",
                type: report.type ?? "",
                isPublic: report.isPublic === true,
                link: report.link ?? "",
            }));
            printRecords(rows, output);
        });

    leafCommand(shared, "view", "read")
        .argument("<id>", "Shared-report ID.")
        .option(
            "--export-type <type>",
            "Text-safe export type: JSON_V1, JSON, or CSV (default JSON_V1).",
        )
        .option("--time-view-mode <mode>", TIME_VIEW_MODE_HELP)
        .description(
            "View a shared report's rendered data by ID (reports host; not workspace-scoped).",
        )
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 shared-reports view report_123\n" +
                "  $ clk115 shared-reports view report_123 --export-type CSV\n",
        )
        .action(async function (this: Command, id: string, opts) {
            // `view` is NOT workspace-scoped — pass only the shared-report id,
            // and do not demand a configured workspace to run (resolveBaseContext,
            // as used by `api`, `status`, and `users me`).
            const candidate = opts.exportType ? String(opts.exportType).toUpperCase() : "JSON_V1";
            if (candidate === "XLSX" || candidate === "PDF") {
                throw new UsageError(
                    `--export-type ${candidate} is unavailable because the CLI cannot stream binary output to a file yet. Provide one of: ${SHARED_REPORT_VIEW_EXPORT_TYPES.join(", ")}. Run \`clk115 shared-reports list\` and open the report link for binary downloads.`,
                );
            }
            if (!(SHARED_REPORT_VIEW_EXPORT_TYPES as readonly string[]).includes(candidate)) {
                throw new UsageError(
                    `Unknown --export-type "${String(opts.exportType)}". Provide one of: ${SHARED_REPORT_VIEW_EXPORT_TYPES.join(", ")}.`,
                );
            }
            const timeViewMode = opts.timeViewMode === undefined ? undefined : parseTimeViewMode(opts.timeViewMode);
            const { client, output } = await resolveBaseContext(this, services);
            const exportType = candidate as NonNullable<
                ClockifyApi.ViewSharedReportsRequest["exportType"]
            >;
            const response = await client.sharedReports.view({
                sharedReportId: id,
                exportType,
                ...(timeViewMode !== undefined ? { timeViewMode } : {}),
            });
            printObject(await readReportBody(response), output);
        });

    leafCommand(shared, "create", "write")
        .requiredOption("--name <text>", "Shared-report name.")
        .requiredOption("--type <type>", `Report type: ${SHARED_REPORT_TYPES.join(", ")}.`)
        .requiredOption("--filter <json>", "Report filter object as a JSON string.")
        .option("--public", "Make the report publicly accessible.")
        .option("--no-public", "Make the report private (no public link).")
        .description("Create a shared (public-link) report.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 shared-reports create --name \"Q3 Summary\" --type SUMMARY \\\n" +
                "      --filter '{\"dateRangeStart\":\"2026-07-01\",\"dateRangeEnd\":\"2026-09-30\",\"exportType\":\"JSON_V1\"}' --public\n",
        )
        .action(async function (this: Command, opts) {
            // Validate before requiring credentials: a malformed --filter is a
            // usage error whether or not an API key is configured.
            const { parseSharedReportBody } = await import("./shared-report-body.js");
            const body: ClockifyRequestBody<ClockifyApi.SharedReportCreate> = parseSharedReportBody(
                opts,
                "shared-reports.create",
            );
            const { client, workspaceId, output } = await resolveContext(this, services);
            const request: ClockifyApi.SharedReportCreate = { workspaceId, body };
            const created = (await dispatchedWrite(this, client.sharedReports.create(request))) as {
                id?: string;
                name?: string;
            };
            const data = { id: created.id ?? "", name: created.name ?? opts.name };
            printReceipt(
                {
                    ok: true,
                    action: "shared-reports.create",
                    entity: "shared_report",
                    ids: { sharedReportId: data.id },
                    data,
                    changed: { created: [{ type: "shared_report", id: data.id, name: data.name }] },
                    next: [
                        {
                            command: "clk115 shared-reports list --json",
                            reason: "Verify the report appears.",
                        },
                    ],
                },
                output,
            );
        });

    leafCommand(shared, "update", "write")
        .argument("<id>", "Shared-report ID.")
        .requiredOption("--name <text>", "Shared-report name.")
        .requiredOption("--type <type>", `Report type: ${SHARED_REPORT_TYPES.join(", ")}.`)
        .requiredOption("--filter <json>", "Report filter object as a JSON string (full replace).")
        .option("--public", "Make the report publicly accessible.")
        .option("--no-public", "Make the report private (no public link).")
        .description("Replace a shared report by ID (full replace of name, type, and filter).")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 shared-reports update report_123 --name \"Q3 Summary\" \\\n" +
                "      --type SUMMARY --filter '{\"dateRangeStart\":\"2026-07-01\",\"dateRangeEnd\":\"2026-09-30\",\"exportType\":\"JSON_V1\"}'\n",
        )
        .action(async function (this: Command, id: string, opts) {
            const { parseSharedReportBody } = await import("./shared-report-body.js");
            const body: ClockifyRequestBody<ClockifyApi.UpdateSharedReportsRequest> =
                parseSharedReportBody(opts, "shared-reports.update");
            const { client, workspaceId, output } = await resolveContext(this, services);
            const request: ClockifyApi.UpdateSharedReportsRequest = {
                workspaceId,
                sharedReportId: id,
                body,
            };
            const updated = (await dispatchedWrite(this, client.sharedReports.update(request))) as {
                id?: string;
                name?: string;
            };
            const data = { id: updated.id ?? id, name: updated.name ?? opts.name };
            printReceipt(
                {
                    ok: true,
                    action: "shared-reports.update",
                    entity: "shared_report",
                    ids: { sharedReportId: data.id },
                    data,
                    changed: { updated: [{ type: "shared_report", id: data.id, name: data.name }] },
                    next: [
                        {
                            command: "clk115 shared-reports list --json",
                            reason: "Verify the update.",
                        },
                    ],
                },
                output,
            );
        });

    leafCommand(shared, "delete", "destructive")
        .argument("<id>", "Shared-report ID.")
        .description("Delete a shared report by ID.")
        .addHelpText("after", "\nExamples:\n" + "  $ clk115 shared-reports delete report_123\n")
        .action(async function (this: Command, id: string) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            await dispatchedWrite(this, client.sharedReports.delete({ workspaceId, sharedReportId: id }));
            printReceipt(
                {
                    ok: true,
                    action: "shared-reports.delete",
                    entity: "shared_report",
                    ids: { sharedReportId: id },
                    data: { id, deleted: true, message: `deleted shared report ${id}` },
                    changed: { deleted: [{ type: "shared_report", id }] },
                    next: [
                        {
                            command: "clk115 shared-reports list --json",
                            reason: "Verify the report no longer appears.",
                        },
                    ],
                },
                output,
            );
        });
};
