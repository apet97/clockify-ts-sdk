import { policy } from "@apet97/clockify115-sdk/behavior";
import {
    AUDIT_LOG_ACTIONS,
    type AuditLogAction,
    type ClockifyApi,
} from "@apet97/clockify115-sdk/requests";
import type { Command } from "commander";

import { UsageError } from "../failure.js";

import {
    accountWindow,
    clampPageSize,
    parseIntArg,
    printPage,
    requireDateOrRfc3339,
    resolveContext,
    splitList,
} from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import type { Registrar } from "./types.js";

const AUDIT_LOG_MAX_PAGE_SIZE = policy.paging.audit;

export const registerAuditLogCommand: Registrar = (program, services) => {
    const audit = program.command("audit-log").description("Workspace audit log.");

    leafCommand(audit, "search", "read")
        .description("Search the workspace audit log.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 audit-log search --actions CREATE_PROJECT --start 2026-06-01 --end 2026-06-30\n",
        )
        .requiredOption(
            "--start <date>",
            "Window start: a calendar date (YYYY-MM-DD) in your Clockify time zone, or an RFC3339 instant (2026-05-01T00:00:00Z).",
        )
        .requiredOption(
            "--end <date>",
            "Window end: a calendar date in your Clockify time zone, inclusive, or an RFC3339 instant; the server caps the window at 31 days.",
        )
        .requiredOption(
            "--actions <list>",
            "Comma-separated action names (e.g. CREATE_PROJECT,UPDATE_PROJECT).",
        )
        .option(
            "--authors <ids>",
            "Comma-separated author IDs to include. Pass SYSTEM to include system audit events.",
        )
        .option(
            "--authors-mode <mode>",
            "Author filter mode (CONTAINS|DOES_NOT_CONTAIN). Defaults to CONTAINS when authors are provided.",
            "CONTAINS",
        )
        .option("--page <n>", "Page number.", parseIntArg, 1)
        .option(
            "--limit <n>",
            `Items per page (default ${AUDIT_LOG_MAX_PAGE_SIZE}, max ${AUDIT_LOG_MAX_PAGE_SIZE} — the audit-log server caps page size).`,
            parseIntArg,
            AUDIT_LOG_MAX_PAGE_SIZE,
        )
        .action(async function (this: Command, opts) {
            const actions = splitList(opts.actions).map((action) => action.toUpperCase());
            if (actions.length === 0) {
                throw new UsageError("--actions must include at least one action name");
            }
            const knownActions = new Set<string>(AUDIT_LOG_ACTIONS);
            const invalidActions = actions.filter((action) => !knownActions.has(action));
            if (invalidActions.length > 0) {
                throw new UsageError(`Unknown audit action(s): ${invalidActions.join(", ")}; provide known audit action names such as CREATE_PROJECT or UPDATE_PROJECT`);
            }
            const authorIds = opts.authors ? splitList(opts.authors) : [];
            const mode = String(opts.authorsMode).toUpperCase();
            if (mode !== "CONTAINS" && mode !== "DOES_NOT_CONTAIN") {
                throw new UsageError(
                    `--authors-mode must be CONTAINS or DOES_NOT_CONTAIN (got "${String(opts.authorsMode)}").`,
                );
            }
            const authors: Record<string, unknown> = {
                authorIds,
                contains: mode,
            };
            const start = requireDateOrRfc3339(opts.start, "start");
            const end = requireDateOrRfc3339(opts.end, "end");
            const { client, workspaceId, output } = await resolveContext(this, services);
            const req: ClockifyApi.SearchAuditLogReportRequest = {
                workspaceId,
                ...(await accountWindow({ start, end }, client, output)),
                actions: actions as AuditLogAction[],
                authors,
                page: opts.page,
                "page-size": clampPageSize(opts.limit, AUDIT_LOG_MAX_PAGE_SIZE),
            };
            const response = (await client.auditLogReport.search(req)) as
                | { response?: unknown[]; entries?: unknown[] }
                | unknown[];
            // The API document says `response`, the SDK's type says an array. No recording decides between them.
            const items = Array.isArray(response) ? response : (response.response ?? response.entries ?? []);
            const rows = items.map((raw) => {
                const e = raw as ClockifyApi.AuditLogEntry & {
                    id?: string;
                    timestamp?: string;
                    action?: string;
                    authorId?: string;
                    authorName?: string;
                    entityType?: string;
                    entityId?: string;
                };
                return {
                    id: e.id ?? "",
                    timestamp: e.timestamp ?? "",
                    action: e.action ?? "",
                    author: e.userName ?? e.userEmail ?? e.userId ?? e.authorName ?? e.authorId ?? "",
                    entityType: e.entityType ?? "",
                    entityId: e.entityId ?? "",
                    userId: e.userId ?? "",
                    content: e.content ?? "",
                    previousContent: e.previousContent ?? "",
                };
            });
            printPage(rows, { page: opts.page, size: clampPageSize(opts.limit, AUDIT_LOG_MAX_PAGE_SIZE), noun: "rows" }, output);
        });
};
