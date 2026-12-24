import { readCompleteRecord } from "@apet97/clockify115-sdk/iter";
import { findHoliday } from "@apet97/clockify115-sdk/lookup";
import type { ClockifyApi, ClockifyRequestBody } from "@apet97/clockify115-sdk/requests";
import { resolveUserFilter } from "@apet97/clockify115-sdk/resolve";
import { holidayUpdate, type HolidayPatch } from "@apet97/clockify115-sdk/updates";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { dayAsInstant, FIRST_DAY, LAST_DAY, zStringList } from "../arg-shapes.js";
import type { Context } from "../client.js";
import { canonicalJson } from "../orchestration/confirmation.js";
import {
    checkedWrite,
    dispatchedWrite,
    defineGuardedTool,
    defineTool,
    entityId,
    errorResult,
    successResult,
    replacedFields,
    unchangedSincePreview,
    writeReceipt,
} from "../result.js";
import { scopeFilter } from "../scope-filter.js";

import { clarifyResult } from "./resolve-clarify.js";
import { resolveAssignees, userRefHelpers } from "./user-refs.js";

const HOLIDAY_CREATE_NAME_MAX_LENGTH = 100;
const HOLIDAY_UPDATE_NAME_MAX_LENGTH = 50;
const HOLIDAY_COLOR_SCHEMA = z.string().regex(/^#[0-9A-Fa-f]{6}$/, "color must be #RRGGBB");

function holidayBaseline(holiday: unknown, assigned: { userIds?: string[]; userGroupIds?: string[] }, patch: HolidayPatch): unknown {
    const record = holiday as Record<string, unknown>;
    const missing = Object.entries(assigned).filter(([key]) => record[key] === undefined);
    const color = typeof record.color === "string" ? record.color : undefined;
    return replacedFields((current, given?: HolidayPatch) => holidayUpdate.body(current, { ...given, color }), { ...record, ...Object.fromEntries(missing) }, patch);
}

export function registerHolidaysTools(server: McpServer, ctx: Context): void {
    const { listUsers, meUserId } = userRefHelpers(ctx);
    defineTool(
        server,
        "clockify_holidays_list",
        {
            title: "List workspace holidays",
            description: "List all holidays defined in the workspace.",
            inputSchema: {},
        },
        async () => {
            // Clockify answers with the whole list, whatever the page (live-holidays.json rows 45 and 46).
            const items: unknown[] = await readCompleteRecord(ctx.client.holidays.list({ workspaceId: ctx.workspaceId }));
            return successResult("clockify_holidays_list", items, {
                workspaceId: ctx.workspaceId,
                count: items.length,
            });
        },
    );

    defineTool(
        server,
        "clockify_holidays_list_in_period",
        {
            title: "List holidays in a period for a user",
            description: "List holidays applying to a user within a date range.",
            inputSchema: {
                userId: z.string().min(1),
                start: z.string().min(1).describe(FIRST_DAY),
                end: z.string().min(1).describe(LAST_DAY),
            },
        },
        async (args) => {
            const filter = await resolveUserFilter(args.userId, {
                verb: "list holidays for",
                meUserId: await meUserId(args.userId),
                listUsers,
            });
            if (!filter.ok)
                return clarifyResult(
                    "clockify_holidays_list_in_period",
                    "userId",
                    "user",
                    filter.clarify,
                );
            const assignedTo = filter.userId ?? args.userId;
            const items: unknown[] = await ctx.client.holidays.listInPeriod({
                workspaceId: ctx.workspaceId,
                "assigned-to": assignedTo,
                // Clockify reads both as days in the caller's time zone.
                start: await dayAsInstant(ctx, "start", args.start),
                end: await dayAsInstant(ctx, "end", args.end),
            });
            return successResult("clockify_holidays_list_in_period", items, {
                workspaceId: ctx.workspaceId,
                userId: assignedTo,
            });
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_holidays_create",
        {
            title: "Create a holiday",
            description:
                "Create a workspace holiday with date range, color, and assignment options.",
            inputSchema: {
                name: z.string().min(1).max(HOLIDAY_CREATE_NAME_MAX_LENGTH),
                startDate: z.string().min(1).describe("YYYY-MM-DD."),
                endDate: z.string().min(1).describe("YYYY-MM-DD."),
                occursAnnually: z.boolean().optional(),
                everyoneIncludingNew: z.boolean().optional(),
                userIds: zStringList(z.array(z.string()))
                    .optional()
                    .describe("Assign to these users (sent as a CONTAINS filter)."),
                userGroupIds: zStringList(z.array(z.string()))
                    .optional()
                    .describe("Assign to these user groups (sent as a CONTAINS filter)."),
                color: HOLIDAY_COLOR_SCHEMA.optional(),
            },
        },
        {
            preview: async (args) => {
                const assignees = await resolveAssignees(
                    ctx,
                    "clockify_holidays_create",
                    "assign the holiday to",
                    args,
                );
                if (!assignees.ok) return assignees.result;
                const body: ClockifyRequestBody<ClockifyApi.CreateHolidayRequest> = {
                    name: args.name,
                    datePeriod: { startDate: args.startDate, endDate: args.endDate },
                };
                if (args.occursAnnually !== undefined) body.occursAnnually = args.occursAnnually;
                if (args.everyoneIncludingNew !== undefined)
                    body.everyoneIncludingNew = args.everyoneIncludingNew;
                if (assignees.userIds?.length) body.users = scopeFilter(assignees.userIds);
                if (assignees.userGroupIds?.length) body.userGroups = scopeFilter(assignees.userGroupIds);
                if (args.color) body.color = args.color;
                const request: ClockifyApi.CreateHolidayRequest = {
                    workspaceId: ctx.workspaceId,
                    ...body,
                };
                return { action: "create", entity: "holiday", name: args.name, request };
            },
            execute: async (preview) => {
                const created = await dispatchedWrite(() => ctx.client.holidays.create(preview.request));
                return successResult(
                    "clockify_holidays_create",
                    created,
                    {
                        workspaceId: ctx.workspaceId,
                    },
                    writeReceipt("created", "holiday", {
                        id: entityId(created),
                        name: preview.name,
                    }),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_holidays_update",
        {
            title: "Update a holiday",
            description:
                "Update one workspace holiday by ID. Replaces the record it read, keeping the assignment and untouched fields except the color: no read returns it.",
            inputSchema: {
                holidayId: z.string().min(1),
                name: z.string().min(1).max(HOLIDAY_UPDATE_NAME_MAX_LENGTH).optional(),
                startDate: z.string().optional().describe("YYYY-MM-DD. To move the holiday, give endDate too."),
                endDate: z.string().optional(),
                occursAnnually: z.boolean().optional(),
                userIds: zStringList(z.array(z.string()))
                    .optional()
                    .describe("Replace the users; named groups stay."),
                userGroupIds: zStringList(z.array(z.string()))
                    .optional()
                    .describe("Replace the user groups; named users stay."),
                color: HOLIDAY_COLOR_SCHEMA.optional(),
                everyoneIncludingNew: z.boolean().optional(),
            },
            idempotent: true,
        },
        {
            preview: async (args) => {
                const assignees = await resolveAssignees(
                    ctx,
                    "clockify_holidays_update",
                    "assign the holiday to",
                    args,
                );
                if (!assignees.ok) return assignees.result;
                const ref = { workspaceId: ctx.workspaceId, holidayId: args.holidayId };
                const existing = await findHoliday(ctx.client, ref);
                if (existing === undefined) {
                    throw new TypeError(`Holiday ${args.holidayId} was not found.`);
                }
                // Beside `everyoneIncludingNew: true` Clockify takes a list, and the holiday stays for everyone.
                const limited = (assignees.userIds ?? assignees.userGroupIds) !== undefined
                    && existing.everyoneIncludingNew === true && args.everyoneIncludingNew !== true;
                const target = {
                    ...existing,
                    ...(limited && { everyoneIncludingNew: false, userIds: [], userGroupIds: [] }),
                    ...(assignees.userIds && { userIds: assignees.userIds }),
                    ...(assignees.userGroupIds && { userGroupIds: assignees.userGroupIds }),
                };
                const patch = {
                    name: args.name,
                    datePeriod:
                        args.startDate === undefined && args.endDate === undefined
                            ? undefined
                            : { startDate: args.startDate, endDate: args.endDate },
                    occursAnnually: args.occursAnnually,
                    everyoneIncludingNew: args.everyoneIncludingNew,
                    color: args.color,
                };
                const body = holidayUpdate.body(target, patch);
                if (body.name.length > HOLIDAY_UPDATE_NAME_MAX_LENGTH) {
                    throw new TypeError(
                        `Holiday update name must contain at most ${HOLIDAY_UPDATE_NAME_MAX_LENGTH} characters; provide a shorter name.`,
                    );
                }
                // Clockify stores a holiday that ends before it starts (live-holidays.json rows 91 and 100).
                if (body.datePeriod.endDate < body.datePeriod.startDate) {
                    throw new TypeError(
                        `The holiday would end on ${body.datePeriod.endDate}, before it starts on ${body.datePeriod.startDate}. To move a holiday, give startDate and endDate.`,
                    );
                }
                if (!body.users && !body.userGroups && body.everyoneIncludingNew !== true) {
                    return errorResult(
                        "clockify_holidays_update",
                        new Error(
                            `Holiday ${args.holidayId} has no resolvable user/group assignment to preserve; provide userIds or userGroupIds.`,
                        ),
                    );
                }
                const reassigned = (["userIds", "userGroupIds"] as const).some(
                    (key) =>
                        existing[key] === undefined ||
                        canonicalJson(target[key] ?? []) !== canonicalJson(existing[key] ?? []),
                );
                if (!limited && !reassigned && holidayUpdate.changed(existing, patch).length === 0) {
                    throw new TypeError(
                        "Holiday update is a no-op: the supplied fields match current state; provide a changed field.",
                    );
                }
                const request: ClockifyApi.UpdateHolidaysRequest = {
                    workspaceId: ctx.workspaceId,
                    holidayId: args.holidayId,
                    ...body,
                };
                const assigned = {
                    ...(assignees.userIds && { userIds: assignees.userIds }),
                    ...(assignees.userGroupIds && { userGroupIds: assignees.userGroupIds }),
                };
                return { action: "update", entity: "holiday", id: args.holidayId, request, patch, assigned, baseline: holidayBaseline(existing, assigned, patch) };
            },
            execute: async (preview) => {
                const updated = await checkedWrite(
                    () => unchangedSincePreview("holiday", preview.id, preview.baseline, async () => {
                        const now = await findHoliday(ctx.client, { workspaceId: ctx.workspaceId, holidayId: preview.id });
                        return now === undefined ? undefined : holidayBaseline(now, preview.assigned, preview.patch);
                    }),
                    () => ctx.client.holidays.update(preview.request),
                );
                return successResult(
                    "clockify_holidays_update",
                    updated,
                    {
                        workspaceId: ctx.workspaceId,
                        holidayId: preview.id,
                    },
                    writeReceipt("updated", "holiday", preview.id),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_holidays_delete",
        {
            title: "Delete a holiday",
            description:
                "Permanently delete one workspace holiday by ID.",
            inputSchema: { holidayId: z.string().min(1) },
        },
        {
            preview: async (args) => ({
                action: "delete",
                entity: "holiday",
                id: args.holidayId,
                request: { workspaceId: ctx.workspaceId, holidayId: args.holidayId },
            }),
            execute: async (preview) => {
                await dispatchedWrite(() => ctx.client.holidays.delete(preview.request));
                return successResult(
                    "clockify_holidays_delete",
                    { deleted: true, holidayId: preview.id },
                    { workspaceId: ctx.workspaceId, holidayId: preview.id },
                    writeReceipt("deleted", "holiday", preview.id),
                );
            },
        },
    );
}
