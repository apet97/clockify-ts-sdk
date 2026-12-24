import { policy } from "@apet97/clockify115-sdk/behavior";
import { findSharedReport } from "@apet97/clockify115-sdk/lookup";
import { defined, SHARED_REPORT_TYPES, type ClockifyApi, type ClockifyRequestBody } from "@apet97/clockify115-sdk/requests";
import { sharedReportConflicts, sharedReportUpdate } from "@apet97/clockify115-sdk/updates";
import type { Command } from "commander";

import { LookupError, UsageError } from "../failure.js";
import { printObject, type OutputRecord } from "../output.js";
import { dispatchedWrite, replacingWrite } from "../write-outcome.js";

import {
    clampPageSize,
    MAX_PAGE_SIZE,
    parseIntArg,
    parseTimeViewMode,
    printDeleted,
    printPage,
    printWrote,
    resolveBaseContext,
    resolveContext,
    splitList,
    TIME_VIEW_MODE_HELP,
    warnFullPage,
} from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import type { Registrar } from "./types.js";

/** A detailed report has one page of its entries, and names the page beside them. */
interface ViewedReport {
    timeentries?: unknown;
    filters?: { filter?: { detailedFilter?: { page?: number; pageSize?: number } | null } };
}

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

const DEFAULT_LINK_LIMIT = policy.paging.default;
const { reportCap: MAX_REPORT_PAGE_SIZE, reportDefault: DEFAULT_REPORT_PAGE_SIZE } = policy.paging;

const SHARED_REPORT_VIEW_EXPORT_TYPES = ["JSON_V1", "JSON", "CSV"] as const;

const idList = (value: unknown): string[] | undefined => typeof value === "string" ? splitList(value) : undefined;

export const registerSharedReportsCommand: Registrar = (program, services) => {
    const shared = program
        .command("shared-reports")
        .description("Manage shared (public-link) reports.");

    leafCommand(shared, "list", "read")
        .description("List the workspace's shared (public-link) reports.")
        .addHelpText("after", "\nExamples:\n" + "  $ clk115 shared-reports list\n")
        .option("--limit <n>", `Items per page (default ${DEFAULT_LINK_LIMIT}, max ${MAX_PAGE_SIZE}).`, parseIntArg, DEFAULT_LINK_LIMIT)
        .option("--page <n>", "Page number.", parseIntArg, 1)
        .action(async function (this: Command, opts) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            const { page } = opts as { page: number };
            const pageSize = clampPageSize(opts.limit);
            const response = await client.sharedReports.list({ workspaceId, page, pageSize });
            const rows = (response.reports ?? []).map((report) => ({
                id: report.id,
                name: report.name ?? "",
                type: report.type ?? "",
                isPublic: report.isPublic === true,
                link: report.link ?? "",
            }));
            printPage(rows, { page, size: pageSize, noun: "shared reports" }, output);
        });

    leafCommand(shared, "view", "read")
        .argument("<id>", "Shared-report ID.")
        .option(
            "--export-type <type>",
            "Text-safe export type: JSON_V1, JSON, or CSV (default JSON_V1).",
        )
        .option("--page <n>", "Page of a detailed report (default: the first).", parseIntArg)
        .option("--page-size <n>", `Entries per page of a detailed report (max ${MAX_REPORT_PAGE_SIZE}; default: what the report stores, usually ${DEFAULT_REPORT_PAGE_SIZE}).`, parseIntArg)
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
            const given = defined({
                page: opts.page as number | undefined,
                pageSize: opts.pageSize === undefined ? undefined : clampPageSize(opts.pageSize, MAX_REPORT_PAGE_SIZE),
            });
            const response = await client.sharedReports.view({
                sharedReportId: id,
                exportType,
                ...given,
                ...(timeViewMode !== undefined ? { timeViewMode } : {}),
            });
            const report = await readReportBody(response);
            printObject(report, output);
            const { timeentries: entries, filters } = report as ViewedReport;
            if (!Array.isArray(entries)) return;
            const { page, pageSize: size } = { page: 1, pageSize: DEFAULT_REPORT_PAGE_SIZE, ...filters?.filter?.detailedFilter, ...given };
            warnFullPage(entries.length, { page, size, noun: "entries", also: ` --page-size ${size}` }, output);
        });

    leafCommand(shared, "create", "write")
        .requiredOption("--name <text>", "Shared-report name.")
        .requiredOption("--type <type>", `Report type: ${SHARED_REPORT_TYPES.join(", ")}.`)
        .requiredOption("--filter <json>", "Report filter object as a JSON string. Without projects or users ({\"ids\":[...]}) the report shows all time that you see.")
        .option("--public", "Make the report publicly accessible.")
        .option("--no-public", "Make the report private (no public link).")
        .description("Create a shared (public-link) report.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 shared-reports create --name \"Q3 Summary\" --type SUMMARY \\\n" +
                "      --filter '{\"dateRangeStart\":\"2026-07-01T00:00:00Z\",\"dateRangeEnd\":\"2026-09-30T23:59:59Z\",\"exportType\":\"JSON_V1\",\"summaryFilter\":{\"groups\":[\"PROJECT\"]}}' --public\n",
        )
        .action(async function (this: Command, opts) {
            const { parseSharedReportBody } = await import("./shared-report-body.js");
            const body: ClockifyRequestBody<ClockifyApi.SharedReportCreate> = parseSharedReportBody(
                opts,
                "shared-reports.create",
            );
            const { client, workspaceId, output } = await resolveContext(this, services);
            const request: ClockifyApi.SharedReportCreate = { workspaceId, body };
            const created: {
                id?: string;
                name?: string | null;
            } = await dispatchedWrite(this, () => client.sharedReports.create(request));
            const data = { id: created.id ?? "", name: created.name ?? opts.name };
            printWrote(output, {
                action: "shared-reports.create",
                entity: "shared_report",
                verb: "created",
                ids: { sharedReportId: data.id },
                data,
                ref: { id: data.id, name: data.name },
                next: [
                    {
                        command: "clk115 shared-reports list --json",
                        reason: "Verify the report appears.",
                    },
                ],
            });
        });

    leafCommand(shared, "update", "write")
        .argument("<id>", "Shared-report ID.")
        .option("--name <text>", "New name.")
        .option("--public", "Make the report publicly accessible.")
        .option("--no-public", "Make the report private (no public link).")
        .option("--fixed-date", "Lock the report's dates for the people who open it.")
        .option("--no-fixed-date", "Let the people who open the report choose other dates.")
        .option("--visible-to-users <ids>", "IDs of the users that see a private report, separated by commas (\"\" for nobody).")
        .option("--visible-to-user-groups <ids>", "IDs of the user groups that see a private report, separated by commas (\"\" for none).")
        .option("--type <type>", "The stored type. Clockify cannot change it, so another one is refused.")
        .option("--filter <json>", "The stored filter as a JSON string. Clockify cannot change it, so another one is refused.")
        .description("Change the name of a shared report, its visibility, its locked dates or who sees it. The rest stays.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 shared-reports update report_123 --name \"Q3 Summary\" --public\n" +
                "  $ clk115 shared-reports update report_123 --no-public --visible-to-users user_123,user_456\n",
        )
        .action(async function (this: Command, id: string, opts) {
            const { parseSharedReportChange } = await import("./shared-report-body.js");
            const { isPublic, name, type, filter } = parseSharedReportChange(opts, "shared-reports.update");
            const patch = defined({
                name,
                isPublic,
                fixedDate: opts.fixedDate as boolean | undefined,
                visibleToUsers: idList(opts.visibleToUsers),
                visibleToUserGroups: idList(opts.visibleToUserGroups),
            });
            const { client, workspaceId, output } = await resolveContext(this, services);
            const target = { workspaceId, sharedReportId: id };
            const read = async (): Promise<ClockifyApi.SharedReportListItem> => {
                const report = await findSharedReport(client, target);
                if (report === undefined) throw new LookupError("not_found", `Shared report ${id} was not found.`);
                return report;
            };
            const current = await read();
            const conflicts = await sharedReportConflicts(client, current, { type, filter });
            if (conflicts.length > 0) {
                throw new UsageError(
                    `Clockify keeps the type and the filter of a shared report for its life and ignores other values. Different from the stored ones, or not shown to you: ${conflicts.join(", ")}. Nothing was sent. Create a new shared report with \`clk115 shared-reports create\`, or leave out --type and --filter.`,
                );
            }
            if (Object.keys(patch).length === 0) {
                throw new UsageError("shared-reports.update needs a change: provide --name, --public, --fixed-date, --visible-to-users or --visible-to-user-groups.");
            }
            // Clockify resets isPublic and fixedDate and clears the shared users and groups when the update leaves
            // them out (sharedReports.update clears claims), so the builder carries them from the read.
            const updated: {
                id?: string;
                name?: string | null;
            } = await replacingWrite(
                this,
                async () => sharedReportUpdate.body(await read(), patch),
                (body) => client.sharedReports.update({ ...target, body }),
                sharedReportUpdate.body(current, patch),
            );
            const data = { id: updated.id ?? id, name: updated.name ?? current.name ?? "" };
            printWrote(output, {
                action: "shared-reports.update",
                entity: "shared_report",
                verb: "updated",
                ids: { sharedReportId: data.id },
                data,
                ref: { id: data.id, name: data.name },
                next: [
                    {
                        command: "clk115 shared-reports list --json",
                        reason: "Verify the update.",
                    },
                ],
            });
        });

    leafCommand(shared, "delete", "destructive")
        .argument("<id>", "Shared-report ID.")
        .description("Delete a shared report by ID.")
        .addHelpText("after", "\nExamples:\n" + "  $ clk115 shared-reports delete report_123\n")
        .action(async function (this: Command, id: string) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            await dispatchedWrite(this, () => client.sharedReports.delete({ workspaceId, sharedReportId: id }));
            printDeleted(output, {
                action: "shared-reports.delete",
                entity: "shared_report",
                id,
                ids: { sharedReportId: id },
                list: "shared-reports list",
            });
        });
};
