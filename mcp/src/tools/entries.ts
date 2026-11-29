import type { McpServer } from "@modelcontextprotocol/server";
import type { ClockifyApi, ClockifyRequestBody } from "clockify-sdk-ts-115/requests";
import { z } from "zod";

import { zNumberLike, zStringList, zTimeViewMode } from "../arg-shapes.js";
import type { Context } from "../client.js";
import {
    dispatchedWrite,
    defineGuardedTool,
    defineTool,
    entityId,
    errorResult,
    successResult,
    writeReceipt,
} from "../result.js";

import { pageWithMeta } from "./paging.js";

export function registerEntriesTools(server: McpServer, ctx: Context): void {
    defineTool(
        server,
        "clockify_entries_list",
        {
            title: "List time entries (current user)",
            description:
                "List the current user's time entries in the pinned workspace, paginated via page and pageSize.",
            inputSchema: {
                page: zNumberLike(z.number().int().min(1).default(1)).optional(),
                pageSize: zNumberLike(z.number().int().min(1).max(200).default(50)).optional(),
                start: z.string().optional().describe("ISO 8601 lower bound (inclusive)."),
                end: z.string().optional().describe("ISO 8601 upper bound (inclusive)."),
                description: z.string().optional(),
                timeViewMode: zTimeViewMode.optional(),
            },
            idempotent: true,
        },
        async (args) => {
            // Use the per-server single-flight memo (fetched at most once) when
            // present; fall back to a direct call for hand-built contexts.
            const userId = ctx.currentUserId
                ? await ctx.currentUserId()
                : (entityId(await ctx.client.users.getCurrentUser()) ?? "");
            if (!userId) {
                return errorResult(
                    "clockify_entries_list",
                    new Error("could not determine user ID from getCurrentUser response"),
                );
            }
            const page = args.page ?? 1;
            const pageSize = args.pageSize ?? 50;
            const req: ClockifyApi.ListForUserTimeEntriesRequest = {
                workspaceId: ctx.workspaceId,
                userId,
                page,
                "page-size": pageSize,
            };
            if (args.start) req.start = args.start;
            if (args.end) req.end = args.end;
            if (args.description) req.description = args.description;
            if (args.timeViewMode) req.timeViewMode = args.timeViewMode;
            const { items: entries, meta } = await pageWithMeta(
                ctx.client.timeEntries.listForUser(req),
                {
                    workspaceId: ctx.workspaceId,
                    page,
                    pageSize,
                },
            );
            return successResult("clockify_entries_list", entries, {
                ...meta,
                userId,
            });
        },
    );

    defineTool(
        server,
        "clockify_entries_log",
        {
            title: "Log a finished time entry",
            description:
                "Create a finished time entry from an explicit start + end, or duration + end.",
            inputSchema: {
                description: z.string().min(1),
                start: z.string().describe("ISO 8601 start timestamp.").optional(),
                end: z.string().describe("ISO 8601 end timestamp (defaults to now).").optional(),
                durationSeconds: zNumberLike(z.number().int().min(1))
                    .describe("If set with `end`, computes start = end - durationSeconds.")
                    .optional(),
                projectId: z.string().optional(),
                taskId: z.string().optional(),
                tagIds: zStringList(z.array(z.string())).optional(),
                billable: z.boolean().optional(),
            },
        },
        async (args) => {
            let start = args.start;
            const endIso = args.end ?? new Date().toISOString();
            if (!start) {
                if (args.durationSeconds === undefined) {
                    return errorResult(
                        "clockify_entries_log",
                        new Error(
                            "provide either `start` or `durationSeconds` (with optional `end`)",
                        ),
                        "Pass start as an ISO 8601 string, or durationSeconds to anchor against end (defaults to now).",
                    );
                }
                const endMs = Date.parse(endIso);
                if (Number.isNaN(endMs)) {
                    return errorResult(
                        "clockify_entries_log",
                        new Error(
                            `invalid end ${JSON.stringify(args.end)}: not a valid ISO 8601 timestamp`,
                        ),
                    );
                }
                start = new Date(endMs - args.durationSeconds * 1000).toISOString();
            }
            const body: ClockifyRequestBody<ClockifyApi.CreateTimeEntryRequest> = {
                start,
                end: endIso,
                description: args.description,
            };
            if (args.projectId) body.projectId = args.projectId;
            if (args.taskId) body.taskId = args.taskId;
            if (args.tagIds && args.tagIds.length > 0) body.tagIds = args.tagIds;
            if (args.billable !== undefined) body.billable = args.billable;
            const req: ClockifyApi.CreateTimeEntryRequest = { workspaceId: ctx.workspaceId, body };
            const entry = await dispatchedWrite(ctx.client.timeEntries.create(req));
            // Return the wire entity as-is. The request body's flat fields
            // (start/end/description/...) used to be spread on top of it,
            // which both duplicated data.timeInterval as phantom top-level
            // start/end fields (the response never has flat start/end -- only
            // timeInterval) and could shadow entry's actual value with the
            // pre-request one wherever the server normalizes on write (e.g.
            // millisecond truncation). Live-verified 2026-08-07: creating a
            // real entry, the wire timeInterval.start truncates milliseconds
            // versus what was sent.
            return successResult(
                "clockify_entries_log",
                entry,
                undefined,
                writeReceipt("created", "time_entry", {
                    id: entityId(entry),
                    name: args.description,
                }),
            );
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_entries_delete",
        {
            title: "Delete a time entry",
            description:
                "Permanently delete one time entry by ID. Run dry_run first, then retry with the returned confirm_token.",
            inputSchema: { timeEntryId: z.string().min(1) },
        },
        {
            preview: (args) => ({
                action: "delete",
                entity: "time_entry",
                id: args.timeEntryId,
                request: { workspaceId: ctx.workspaceId, timeEntryId: args.timeEntryId },
            }),
            execute: async (preview) => {
                await dispatchedWrite(ctx.client.timeEntries.delete(preview.request));
                return successResult(
                    "clockify_entries_delete",
                    { deleted: true, timeEntryId: preview.id },
                    undefined,
                    writeReceipt("deleted", "time_entry", preview.id),
                );
            },
        },
    );

    defineTool(
        server,
        "clockify_entries_get",
        {
            title: "Get a time entry",
            description: "Fetch one time entry by ID from the pinned Clockify workspace.",
            inputSchema: { timeEntryId: z.string().min(1) },
            idempotent: true,
        },
        async (args) => {
            const entry = await ctx.client.timeEntries.get({
                workspaceId: ctx.workspaceId,
                timeEntryId: args.timeEntryId,
            });
            return successResult("clockify_entries_get", entry, {
                workspaceId: ctx.workspaceId,
                timeEntryId: args.timeEntryId,
            });
        },
    );

    defineTool(
        server,
        "clockify_entries_get_many",
        {
            title: "Get several time entries",
            description:
                "Fetch several time entries by ID in one call. The endpoint silently omits IDs it cannot resolve, so the result can be shorter than timeEntryIds; compare `count` against the number of IDs you sent.",
            inputSchema: {
                timeEntryIds: zStringList(z.array(z.string().min(1)).min(1).max(200)),
                hydrated: z
                    .boolean()
                    .optional()
                    .describe("Include project, task, and tag detail on each entry."),
            },
            idempotent: true,
        },
        async (args) => {
            // A POST that only reads: the ID list is too large for a query
            // string, so Clockify takes it in the request body.
            const entries = await ctx.client.timeEntries.getMultipleTimeEntries({
                workspaceId: ctx.workspaceId,
                body: {
                    timeEntryIds: args.timeEntryIds,
                    ...(args.hydrated !== undefined ? { hydrated: args.hydrated } : {}),
                },
            });
            return successResult("clockify_entries_get_many", entries, {
                workspaceId: ctx.workspaceId,
                requestedCount: args.timeEntryIds.length,
                count: entries.length,
            });
        },
    );

    // Guarded, not routine: this is an unconditional PUT-replace, so one call
    // clears every field the caller omits. The description said so while the
    // risk class let the call through with no dry_run — prose was the only
    // thing standing between a caller and silent data loss. It stays a replace
    // (clockify_fix_entry already owns the read-then-preserve path); the dry_run
    // now shows the exact body before it lands.
    defineGuardedTool(
        server,
        ctx,
        "clockify_entries_update",
        {
            title: "Update a time entry",
            description:
                "Destructive full REPLACE of a time entry (PUT semantics): every optional field you omit — end, description, projectId, taskId, tagIds, billable, and any custom-field values — is CLEARED on the entry. Supply every field you want to keep, or use clockify_fix_entry, which reads the entry first and preserves untouched fields. Run dry_run first, then retry with the returned confirm_token.",
            inputSchema: {
                timeEntryId: z.string().min(1),
                start: z.string().min(1),
                end: z.string().optional(),
                description: z.string().optional(),
                projectId: z.string().optional(),
                taskId: z.string().optional(),
                tagIds: zStringList(z.array(z.string())).optional(),
                billable: z.boolean().optional(),
            },
            idempotent: true,
        },
        {
            preview: (args) => {
                const body: ClockifyRequestBody<ClockifyApi.UpdateTimeEntriesRequest> = {
                    start: args.start,
                };
                if (args.end) body.end = args.end;
                if (args.description !== undefined) body.description = args.description;
                if (args.projectId) body.projectId = args.projectId;
                if (args.taskId) body.taskId = args.taskId;
                if (args.tagIds) body.tagIds = args.tagIds;
                if (args.billable !== undefined) body.billable = args.billable;
                return {
                    action: "replace",
                    entity: "time_entry",
                    id: args.timeEntryId,
                    request: {
                        workspaceId: ctx.workspaceId,
                        timeEntryId: args.timeEntryId,
                        body,
                    },
                };
            },
            execute: async (preview) => {
                const updated = await dispatchedWrite(ctx.client.timeEntries.update(preview.request));
                return successResult(
                    "clockify_entries_update",
                    updated,
                    {
                        workspaceId: preview.request.workspaceId,
                        timeEntryId: preview.id,
                    },
                    writeReceipt("updated", "time_entry", preview.id),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_entries_mark_invoiced",
        {
            title: "Mark time entries invoiced",
            description:
                "Mark the given time entries as invoiced (or clear the flag with invoiced:false) in the pinned workspace.",
            inputSchema: {
                timeEntryIds: zStringList(z.array(z.string().trim().min(1)).min(1)),
                invoiced: z.boolean().default(true).optional(),
            },
            idempotent: true,
        },
        {
            preview: (args) => ({
                workspaceId: ctx.workspaceId,
                timeEntryIds: [...args.timeEntryIds],
                invoiced: args.invoiced ?? true,
            }),
            execute: async (request) => {
                await dispatchedWrite(ctx.client.timeEntries.markInvoiced(request));
                // One EntityRef per id — comma-joining every id into a single ref id
                // emitted a malformed `changed.updated[].id` that no consumer could
                // chain on.
                return successResult(
                    "clockify_entries_mark_invoiced",
                    { invoiced: request.invoiced, timeEntryIds: request.timeEntryIds },
                    {
                        workspaceId: request.workspaceId,
                        count: request.timeEntryIds.length,
                    },
                    {
                        entity: "time_entry",
                        changed: {
                            updated: request.timeEntryIds.map((id) => ({
                                type: "time_entry",
                                id,
                            })),
                        },
                        ids: { workspaceId: request.workspaceId },
                    },
                );
            },
        },
    );
}
