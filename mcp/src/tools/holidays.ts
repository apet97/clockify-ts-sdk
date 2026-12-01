import type { McpServer } from "@modelcontextprotocol/server";
import { findHoliday } from "clockify-sdk-ts-115/lookup";
import type { ClockifyApi, ClockifyRequestBody } from "clockify-sdk-ts-115/requests";
import { resolveGroupRefs, resolveUserFilter, resolveUserRefs } from "clockify-sdk-ts-115/resolve";
import { holidayUpdate } from "clockify-sdk-ts-115/updates";
import { z } from "zod";

import { zStringList } from "../arg-shapes.js";
import type { Context } from "../client.js";
import { canonicalJson } from "../orchestration/confirmation.js";
import {
    dispatchedWrite,
    defineGuardedTool,
    defineTool,
    entityId,
    errorResult,
    successResult,
    writeReceipt,
} from "../result.js";
import { scopeFilter } from "../scope-filter.js";

import { collectPagedList } from "./paging.js";
import { clarifyResult } from "./resolve-clarify.js";
import { listGroupRefs, userRefHelpers } from "./user-refs.js";

const HOLIDAY_CREATE_NAME_MAX_LENGTH = 100;
const HOLIDAY_UPDATE_NAME_MAX_LENGTH = 50;
// Matches projects.ts's PROJECT_COLOR_SCHEMA: pre-validate the same hex shape
// client-side so a bad value fails fast with a stable message instead of an
// opaque 400 from the wire — holidays gained a color field without the guard
// projects already had.
const HOLIDAY_COLOR_SCHEMA = z.string().regex(/^#[0-9A-Fa-f]{6}$/, "color must be #RRGGBB");

export function registerHolidaysTools(server: McpServer, ctx: Context): void {
    const { listUsers, meUserId } = userRefHelpers(ctx);
    const listGroups = () => listGroupRefs(ctx);
    defineTool(
        server,
        "clockify_holidays_list",
        {
            title: "List workspace holidays",
            description: "List all holidays defined in the workspace.",
            inputSchema: {},
        },
        async () => {
            const items = (await collectPagedList((page) =>
                ctx.client.holidays.list({
                    workspaceId: ctx.workspaceId,
                    page,
                    "page-size": 200,
                }),
            )) as unknown[];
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
                start: z.string().min(1),
                end: z.string().min(1),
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
            const items = (await ctx.client.holidays.listInPeriod({
                workspaceId: ctx.workspaceId,
                "assigned-to": assignedTo,
                start: args.start,
                end: args.end,
            })) as unknown[];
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
                let resolvedUserIds = args.userIds;
                let resolvedGroupIds = args.userGroupIds;
                if (args.userIds?.length) {
                    const r = await resolveUserRefs(args.userIds, {
                        verb: "assign the holiday to",
                        meUserId: await meUserId(args.userIds),
                        listUsers,
                        verifyIds: true,
                    });
                    if (!r.ok)
                        return clarifyResult(
                            "clockify_holidays_create",
                            "userIds",
                            "user",
                            r.clarify,
                        );
                    resolvedUserIds = r.userIds;
                }
                if (args.userGroupIds?.length) {
                    const r = await resolveGroupRefs(args.userGroupIds, {
                        verb: "assign the holiday to",
                        listGroups,
                    });
                    if (!r.ok)
                        return clarifyResult(
                            "clockify_holidays_create",
                            "userGroupIds",
                            "group",
                            r.clarify,
                        );
                    resolvedGroupIds = r.groupIds;
                }
                const body: ClockifyRequestBody<ClockifyApi.CreateHolidayRequest> = {
                    name: args.name,
                    datePeriod: { startDate: args.startDate, endDate: args.endDate },
                };
                if (args.occursAnnually !== undefined) body.occursAnnually = args.occursAnnually;
                if (args.everyoneIncludingNew !== undefined)
                    body.everyoneIncludingNew = args.everyoneIncludingNew;
                if (resolvedUserIds?.length) body.users = scopeFilter(resolvedUserIds);
                if (resolvedGroupIds?.length) body.userGroups = scopeFilter(resolvedGroupIds);
                if (args.color) body.color = args.color;
                const request: ClockifyApi.CreateHolidayRequest = {
                    workspaceId: ctx.workspaceId,
                    ...body,
                };
                return { action: "create", entity: "holiday", name: args.name, request };
            },
            execute: async (preview) => {
                const created = await dispatchedWrite(ctx.client.holidays.create(preview.request));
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
                "Update one workspace holiday by ID. Reads the holiday then replaces it (PUT semantics), preserving untouched fields and the user/group assignment.",
            inputSchema: {
                holidayId: z.string().min(1),
                name: z.string().min(1).max(HOLIDAY_UPDATE_NAME_MAX_LENGTH).optional(),
                startDate: z.string().optional(),
                endDate: z.string().optional(),
                occursAnnually: z.boolean().optional(),
                userIds: zStringList(z.array(z.string()))
                    .optional()
                    .describe("Replace the assignment with these users."),
                userGroupIds: zStringList(z.array(z.string()))
                    .optional()
                    .describe("Replace the assignment with these user groups."),
                color: HOLIDAY_COLOR_SCHEMA.optional(),
            },
            idempotent: true,
        },
        {
            preview: async (args) => {
                // Resolve the EXPLICIT replacement assignment (a name in an id slot)
                // before reconstructing scope. The carried-forward existing ids are
                // already real and are NOT re-resolved.
                let resolvedUserIds = args.userIds;
                let resolvedGroupIds = args.userGroupIds;
                if (args.userIds?.length) {
                    const r = await resolveUserRefs(args.userIds, {
                        verb: "assign the holiday to",
                        meUserId: await meUserId(args.userIds),
                        listUsers,
                        verifyIds: true,
                    });
                    if (!r.ok)
                        return clarifyResult(
                            "clockify_holidays_update",
                            "userIds",
                            "user",
                            r.clarify,
                        );
                    resolvedUserIds = r.userIds;
                }
                if (args.userGroupIds?.length) {
                    const r = await resolveGroupRefs(args.userGroupIds, {
                        verb: "assign the holiday to",
                        listGroups,
                    });
                    if (!r.ok)
                        return clarifyResult(
                            "clockify_holidays_update",
                            "userGroupIds",
                            "group",
                            r.clarify,
                        );
                    resolvedGroupIds = r.groupIds;
                }
                const ref = { workspaceId: ctx.workspaceId, holidayId: args.holidayId };
                const existing = await findHoliday(ctx.client, ref);
                if (existing === undefined) {
                    throw new TypeError(`Holiday ${args.holidayId} was not found.`);
                }
                const scope = (ids: string[] | undefined) =>
                    ids === undefined ? undefined : ids.length > 0 ? scopeFilter(ids) : null;
                const users = scope(resolvedUserIds);
                const userGroups = scope(resolvedGroupIds);
                const patch = {
                    name: args.name,
                    datePeriod:
                        args.startDate === undefined && args.endDate === undefined
                            ? undefined
                            : { startDate: args.startDate, endDate: args.endDate },
                    occursAnnually: args.occursAnnually,
                    color: args.color,
                    users: users ?? undefined,
                    userGroups: userGroups ?? undefined,
                };
                const body = holidayUpdate.body(existing, patch);
                if (users === null) delete body.users;
                if (userGroups === null) delete body.userGroups;
                if (body.name.length > HOLIDAY_UPDATE_NAME_MAX_LENGTH) {
                    throw new TypeError(
                        `Holiday update name must contain at most ${HOLIDAY_UPDATE_NAME_MAX_LENGTH} characters; provide a shorter name.`,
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
                if (canonicalJson(holidayUpdate.body(existing)) === canonicalJson(body)) {
                    throw new TypeError(
                        "Holiday update is a no-op: the supplied fields match current state; provide a changed field.",
                    );
                }
                const request: ClockifyApi.UpdateHolidaysRequest = {
                    workspaceId: ctx.workspaceId,
                    holidayId: args.holidayId,
                    ...body,
                };
                return { action: "update", entity: "holiday", id: args.holidayId, request };
            },
            execute: async (preview) => {
                const updated = await dispatchedWrite(ctx.client.holidays.update(preview.request));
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
                "Permanently delete one workspace holiday by ID. Run dry_run first, then retry with the returned confirm_token.",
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
                await dispatchedWrite(ctx.client.holidays.delete(preview.request));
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
