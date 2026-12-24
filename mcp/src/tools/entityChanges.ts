import type { ClockifyApi } from "@apet97/clockify115-sdk/requests";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { DEFAULT_PAGE_SIZE, zNumberLike, zStringList } from "../arg-shapes.js";
import type { Context } from "../client.js";
import { defineTool, successResult } from "../result.js";

import { withoutMemberRates } from "./member-rates.js";
import { pageWithMeta } from "./paging.js";

const ENTITY_CHANGE_TYPES = [
    "CLIENTS",
    "PROJECTS",
    "TAGS",
    "TASKS",
    "SCHEDULED_ASSIGNMENT",
    "TIME_ENTRY",
    "TIME_ENTRY_RATE",
    "TIME_ENTRY_CUSTOM_FIELD_VALUE",
] as const;

const EXPERIMENTAL_WARNING = {
    code: "experimental_api",
    message: "Entity-change endpoints are experimental; response shape and behavior may change.",
};

// Asked for until 4 minutes after two deletes: every answer was empty (live-entity-changes.json rows 63, 64, 89 and 90).
const DELETED_ENTRIES_WARNING = {
    code: "deleted_entries_not_listed",
    message: "Clockify did not list deleted time entries here when it was measured. An answer without them does not show that none was deleted.",
};

export function registerEntityChangesTools(server: McpServer, ctx: Context): void {
    defineTool(
        server,
        "clockify_entity_changes_list",
        {
            title: "List experimental entity changes",
            description:
                "Admins only. Experimental API. Select created, updated or deleted via changeType. Deleted time entries were not listed when measured. Omit a bound for a 30-day window, or both to use the current date. Shape and behavior may change.",
            inputSchema: {
                changeType: z.enum(["created", "updated", "deleted"]),
                types: zStringList(z.array(z.enum(ENTITY_CHANGE_TYPES)).min(1)),
                start: z.string().min(1).optional(),
                end: z.string().min(1).optional(),
                page: zNumberLike(z.number().int().min(1)).optional().describe("1-based page number. Default 1."),
                limit: zNumberLike(z.number().int().min(1)).optional().describe(`Records per page. Default ${DEFAULT_PAGE_SIZE}, at most 5000. Follow meta.hasMore.`),
            },
            idempotent: true,
        },
        async (args) => {
            const common = {
                workspaceId: ctx.workspaceId,
                type: args.types,
                ...(args.start !== undefined ? { start: args.start } : {}),
                ...(args.end !== undefined ? { end: args.end } : {}),
                page: args.page ?? 1,
                limit: args.limit ?? DEFAULT_PAGE_SIZE,
            };
            let request: PromiseLike<ClockifyApi.EntityChangeDocument[]>;
            switch (args.changeType) {
                case "created":
                    request = ctx.client.entityChangesExperimental.listCreated(
                        common satisfies ClockifyApi.ListCreatedEntityChangesExperimentalRequest,
                    );
                    break;
                case "updated":
                    request = ctx.client.entityChangesExperimental.listUpdated(
                        common satisfies ClockifyApi.ListUpdatedEntityChangesExperimentalRequest,
                    );
                    break;
                case "deleted":
                    request = ctx.client.entityChangesExperimental.listDeleted(
                        common satisfies ClockifyApi.ListDeletedEntityChangesExperimentalRequest,
                    );
                    break;
                default:
                    throw new TypeError("unsupported changeType");
            }
            const { items, meta } = await pageWithMeta(request, { workspaceId: ctx.workspaceId, page: common.page, pageSize: common.limit });
            const { data, note } = withoutMemberRates(items);
            const missing = args.changeType === "deleted" && args.types.includes("TIME_ENTRY");
            return successResult(
                "clockify_entity_changes_list",
                data,
                { ...meta, changeType: args.changeType, types: args.types, ...note },
                { warnings: [EXPERIMENTAL_WARNING, ...(missing ? [DELETED_ENTRIES_WARNING] : [])] },
            );
        },
    );
}
