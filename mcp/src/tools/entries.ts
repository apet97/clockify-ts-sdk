import { entryListBounds, entryStartsIn } from "@apet97/clockify115-sdk/dates";
import { clockifyErrorDetail } from "@apet97/clockify115-sdk/errors";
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
    InvalidToolArguments,
    isCallToolResult,
    successResult,
    writeReceipt,
} from "../result.js";

import { newEntryBillable } from "./billable.js";
import { droppedFromEntry } from "./kept-flags.js";
import { pageWithMeta } from "./paging.js";
import { userRefHelpers } from "./user-refs.js";
import { checkBounds, instantMs, workedInterval } from "./worked-interval.js";

/** What a person who confirms a deletion has to see: an ID says nothing to them. A caller may delete an entry that they cannot read. */
async function entryInWords(ctx: Context, timeEntryId: string) {
    const { client, workspaceId } = ctx;
    try {
        const entry = await client.timeEntries.get({ workspaceId, timeEntryId });
        const { projectId, userId, timeInterval } = entry;
        const [me, project] = await Promise.all([
            client.users.getCurrentUser().catch(() => undefined),
            projectId ? client.projects.get({ workspaceId, projectId }).catch(() => undefined) : undefined,
        ]);
        return {
            person: (me?.id === userId ? me?.name : (await userRefHelpers(ctx).listUsers().catch(() => [])).find(({ id }) => id === userId)?.name) ?? userId,
            description: entry.description,
            start: timeInterval?.start, end: timeInterval?.end, duration: timeInterval?.duration, project: project?.name ?? projectId,
        };
    } catch {
        return undefined;
    }
}

/**
 * A row of a list without its empty fields and without the IDs that `meta` has. A page of 200 full rows is about 130,000
 * characters, and a third of it says nothing. The times of a running entry keep their nulls: they say that it runs.
 */
function listRow(entry: object): Record<string, unknown> {
    return Object.fromEntries(Object.entries(entry).filter(([key, value]) =>
        key !== "userId" && key !== "workspaceId" &&
        value !== null && value !== undefined && value !== "" && !(Array.isArray(value) && value.length === 0)));
}

export function registerEntriesTools(server: McpServer, ctx: Context): void {
    defineTool(
        server,
        "clockify_entries_list",
        {
            title: "List time entries (current user)",
            description:
                "List the current user's time entries: what they worked on today or between any start and end, optionally filtered by description. With start or end, a page holds only the entries that start in that window, so it can hold fewer than pageSize; follow meta.hasMore. An absent field is empty.",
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
                instantMs(bound, value);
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
            return successResult("clockify_entries_list", inWindow.map(listRow), {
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
                "Create a finished time entry from any two of start, end and durationSeconds.",
            inputSchema: {
                description: z.string().min(1),
                start: z.string().describe("ISO 8601 start timestamp.").optional(),
                end: z.string().describe("ISO 8601 end timestamp. With durationSeconds alone, now.").optional(),
                durationSeconds: zNumberLike(z.number().int().min(1))
                    .describe("Sets the end after `start` or the start before `end`; must agree with both.")
                    .optional(),
                projectId: z.string().optional(),
                taskId: z.string().optional(),
                tagIds: zStringList(z.array(z.string())).optional(),
                billable: z.boolean().optional(),
            },
        },
        async (args) => {
            let interval: { start: string; end: string };
            if (args.durationSeconds !== undefined) {
                interval = workedInterval(args, args.durationSeconds, "durationSeconds");
            } else if (args.start && args.end) {
                checkBounds(args);
                interval = { start: args.start, end: args.end };
            } else {
                return errorResult(
                    "clockify_entries_log",
                    new InvalidToolArguments("give two of start, end and durationSeconds; durationSeconds alone ends now"),
                    "Add the end or durationSeconds. For work that still goes on, start a timer with clockify_timer_start.",
                );
            }
            const body: ClockifyRequestBody<ClockifyApi.CreateTimeEntryRequest> = {
                ...interval,
                description: args.description,
            };
            if (args.projectId) body.projectId = args.projectId;
            if (args.taskId) body.taskId = args.taskId;
            if (args.tagIds && args.tagIds.length > 0) body.tagIds = args.tagIds;
            const { fields, warningsFor } = await newEntryBillable(ctx, args.billable, args);
            Object.assign(body, fields);
            const req: ClockifyApi.CreateTimeEntryRequest = { workspaceId: ctx.workspaceId, body };
            const entry = await dispatchedWrite(() => ctx.client.timeEntries.create(req));
            return successResult(
                "clockify_entries_log",
                entry,
                undefined,
                writeReceipt("created", "time_entry", {
                    id: entityId(entry),
                    name: args.description,
                }, { warnings: warningsFor(entry) }),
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
                const about = await entryInWords(ctx, args.timeEntryId);
                return {
                    action: "delete", entity: "time_entry", id: args.timeEntryId, request,
                    ...(about ? { about } : { warning: "The entry could not be read, so this preview cannot say which one goes." }),
                };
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
                "Fetch entries by ID. One unknown or deleted ID refuses them all, and the error says which: take it out and send the rest again.",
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
            }).catch((err: unknown) => {
                // live-timers.json row 125.
                const unknown = /^Time entry with ID (\S+) doesn't belong to Workspace/.exec(clockifyErrorDetail(err))?.[1];
                if (unknown === undefined) throw err;
                return errorResult("clockify_entries_get_many", err, {
                    hint: `The entry ${unknown} was deleted or is in another workspace. One such ID refuses the whole call. Take it out and send the other IDs again.`,
                });
            });
            if (isCallToolResult(entries)) return entries;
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
                "Destructive full REPLACE (PUT). Omitted end, description, projectId, taskId, tagIds and custom fields are CLEARED; billable is kept. Supply them or use clockify_fix_entry.",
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
                checkBounds(args);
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
                const updated = await dispatchedWrite(() => ctx.client.timeEntries.update(preview.request));
                return successResult(
                    "clockify_entries_update",
                    updated,
                    {
                        workspaceId: preview.request.workspaceId,
                        timeEntryId: preview.id,
                    },
                    writeReceipt("updated", "time_entry", preview.id, { warnings: droppedFromEntry(preview.request.body, ["taskId", "tagIds"], updated) }),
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
