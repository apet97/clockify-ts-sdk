import { entryListBounds, entryStartsIn } from "@apet97/clockify115-sdk/dates";
import type { ClockifyApi, ClockifyRequestBody } from "@apet97/clockify115-sdk/requests";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { DEFAULT_PAGE_SIZE, zNumberLike, zPageSize, zStringList, zTimeViewMode } from "../arg-shapes.js";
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
import { guardSdkWrite } from "../write-guard.js";

import { pageWithMeta } from "./paging.js";

/** A date and time with Z or a numeric offset. */
const INSTANT = /^\d{4}-\d{2}-\d{2}T.*(?:[zZ]|[+-]\d{2}:?\d{2})$/;

export function registerEntriesTools(server: McpServer, ctx: Context): void {
    defineTool(
        server,
        "clockify_entries_list",
        {
            title: "List time entries (current user)",
            description:
                "List the current user's time entries: what they worked on today or between any start and end, optionally filtered by description. With start or end, a page holds only the entries that start in that window, so it can hold fewer than pageSize; follow meta.hasMore.",
            inputSchema: {
                page: zNumberLike(z.number().int().min(1).default(1)).optional(),
                pageSize: zPageSize,
                start: z.string().optional().describe("Lower bound (inclusive): entries that start at or after this instant, e.g. 2026-06-01T00:00:00Z."),
                end: z.string().optional().describe("Upper bound (exclusive): entries that start before this instant, e.g. 2026-06-02T00:00:00Z."),
                description: z.string().optional(),
                timeViewMode: zTimeViewMode.optional(),
            },
            idempotent: true,
        },
        async (args) => {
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
            const pageSize = args.pageSize ?? DEFAULT_PAGE_SIZE;
            const req: ClockifyApi.ListForUserTimeEntriesRequest = {
                workspaceId: ctx.workspaceId,
                userId,
                page,
                "page-size": pageSize,
            };
            // Clockify reads start and end as wall-clock time in the caller's time zone, up to 14 hours from the
            // instant sent. Ask for the wider window and keep the entries that start in the one given.
            const window: { start?: string; end?: string } = {};
            for (const bound of ["start", "end"] as const) {
                const value = args[bound];
                if (!value) continue;
                if (!INSTANT.test(value) || Number.isNaN(Date.parse(value))) {
                    return errorResult(
                        "clockify_entries_list",
                        new Error(`invalid ${bound} ${JSON.stringify(value)}: give an instant with Z or an offset, such as 2026-06-01T00:00:00Z`),
                    );
                }
                window[bound] = value;
                req[bound] = entryListBounds({ start: value, end: value })[bound];
            }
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
            const inWindow = window.start || window.end ? entries.filter((entry) => entryStartsIn(entry, window)) : entries;
            return successResult("clockify_entries_list", inWindow, {
                ...meta,
                count: inWindow.length,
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
            await guardSdkWrite(ctx, "timeEntries.create", req);
            const entry = await dispatchedWrite(() => ctx.client.timeEntries.create(req));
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
                "Permanently delete one time entry by ID.",
            inputSchema: { timeEntryId: z.string().min(1) },
        },
        {
            preview: async (args) => {
                const request = { workspaceId: ctx.workspaceId, timeEntryId: args.timeEntryId };
                await guardSdkWrite(ctx, "timeEntries.delete", request);
                return { action: "delete", entity: "time_entry", id: args.timeEntryId, request };
            },
            execute: async (preview) => {
                await dispatchedWrite(() => ctx.client.timeEntries.delete(preview.request));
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
            description: "Fetch one time entry by ID.",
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
                "Fetch entries by ID. Unresolved IDs are silently omitted. Compare `count` with the number of IDs sent.",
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

    defineGuardedTool(
        server,
        ctx,
        "clockify_entries_update",
        {
            title: "Update a time entry",
            description:
                "Destructive full REPLACE (PUT). Omitted end, description, projectId, taskId, tagIds, billable and custom fields are CLEARED. Supply all fields to keep or use clockify_fix_entry to preserve them.",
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
            preview: async (args) => {
                const body: ClockifyRequestBody<ClockifyApi.UpdateTimeEntriesRequest> = {
                    start: args.start,
                };
                if (args.end) body.end = args.end;
                if (args.description !== undefined) body.description = args.description;
                if (args.projectId) body.projectId = args.projectId;
                if (args.taskId) body.taskId = args.taskId;
                if (args.tagIds) body.tagIds = args.tagIds;
                if (args.billable !== undefined) body.billable = args.billable;
                await guardSdkWrite(ctx, "timeEntries.update", { workspaceId: ctx.workspaceId, timeEntryId: args.timeEntryId, body });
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
                const updated = await dispatchedWrite(() => ctx.client.timeEntries.update(preview.request));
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
                "Mark the given time entries as invoiced (or clear the flag with invoiced:false).",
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
                await dispatchedWrite(() => ctx.client.timeEntries.markInvoiced(request));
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
