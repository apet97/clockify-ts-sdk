import { policy } from "@apet97/clockify115-sdk/behavior";
import { AUDIT_LOG_ACTIONS, type ClockifyApi } from "@apet97/clockify115-sdk/requests";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { zNumberLike, zStringList } from "../arg-shapes.js";
import type { Context } from "../client.js";
import { defineTool, InvalidToolArguments, successResult } from "../result.js";

const AUTHORS_MODE = ["CONTAINS", "DOES_NOT_CONTAIN"] as const;

const MAX_AUDIT_WINDOW_MS = policy.dates.auditWindow * 86_400_000;
const AUDIT_LOG_MAX_PAGE_SIZE = policy.paging.audit;

function assertAuditWindow(start: string, end: string): void {
    const startMs = new Date(start).getTime();
    const endMs = new Date(end).getTime();
    if (Number.isNaN(startMs) || Number.isNaN(endMs)) {
        throw new InvalidToolArguments("Audit log search requires valid RFC3339 start and end values.");
    }
    const elapsedMs = endMs - startMs;
    if (elapsedMs < 0) {
        throw new InvalidToolArguments("Audit log search requires start ≤ end.");
    }
    if (elapsedMs > MAX_AUDIT_WINDOW_MS) {
        throw new InvalidToolArguments(
            "Audit log search window must be 31 days or less; narrow the start/end range.",
        );
    }
}

export function registerAuditTools(server: McpServer, ctx: Context): void {
    defineTool(
        server,
        "clockify_audit_log_search",
        {
            title: "Search the workspace audit log",
            description:
                "Search the audit log. Window must be ≤ 31 days (enforced locally); actions filter is required, authors filter is optional (defaults to all authors).",
            inputSchema: {
                start: z.string().min(1).describe("RFC3339 window start."),
                end: z.string().min(1).describe("RFC3339 window end."),
                actions: zStringList(z.array(z.enum(AUDIT_LOG_ACTIONS)).min(1)).describe(
                    "Audit action names, e.g. CREATE_PROJECT, UPDATE_PROJECT.",
                ),
                authorIds: zStringList(z.array(z.string()))
                    .optional()
                    .describe("Author IDs; pass SYSTEM to include system events."),
                authorsMode: z.enum(AUTHORS_MODE).optional().default("CONTAINS"),
                page: zNumberLike(z.number().int().min(1).default(1)).optional(),
                pageSize: zNumberLike(z.number().int().min(1).max(AUDIT_LOG_MAX_PAGE_SIZE).default(AUDIT_LOG_MAX_PAGE_SIZE)).optional(),
            },
            idempotent: true,
        },
        async (args) => {
            assertAuditWindow(args.start, args.end);
            const req: ClockifyApi.SearchAuditLogReportRequest = {
                workspaceId: ctx.workspaceId,
                start: args.start,
                end: args.end,
                actions: args.actions,
                authors: {
                    authorIds: args.authorIds ?? [],
                    contains: args.authorsMode ?? "CONTAINS",
                },
                page: args.page ?? 1,
                "page-size": args.pageSize ?? AUDIT_LOG_MAX_PAGE_SIZE,
            };
            const result = await ctx.client.auditLogReport.search(req);
            return successResult("clockify_audit_log_search", result, {
                workspaceId: ctx.workspaceId,
            });
        },
    );
}
