import { type ClockifyApi, type ClockifyRequestBody } from "@apet97/clockify115-sdk/requests";
import { isBillableWork } from "@apet97/clockify115-sdk/timer";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { zStringList } from "../arg-shapes.js";
import type { Context } from "../client.js";
import { dispatchedWrite, defineTool, entityId, errorResult, successResult, writeReceipt } from "../result.js";

import { confirmNoneRuns, stopRunningTimer } from "./timer-stop.js";

export function registerTimerTools(server: McpServer, ctx: Context): void {
    defineTool(
        server,
        "clockify_timer_start",
        {
            title: "Start a timer",
            description:
                "Start a running time entry for the current user. Description and IDs are optional.",
            inputSchema: {
                description: z.string().optional(),
                projectId: z.string().optional(),
                taskId: z.string().optional(),
                tagIds: zStringList(z.array(z.string())).optional(),
                billable: z.boolean().optional(),
            },
            idempotent: false,
        },
        async (args) => {
            const body: ClockifyRequestBody<ClockifyApi.CreateTimeEntryRequest> = {
                start: new Date().toISOString(),
            };
            if (args.description) body.description = args.description;
            if (args.projectId) body.projectId = args.projectId;
            if (args.taskId) body.taskId = args.taskId;
            if (Array.isArray(args.tagIds) && args.tagIds.length > 0) body.tagIds = args.tagIds;
            if (args.billable !== undefined) body.billable = args.billable;
            else if (args.projectId && await isBillableWork(ctx.client, { workspaceId: ctx.workspaceId, projectId: args.projectId, taskId: args.taskId })) body.billable = true;
            const req: ClockifyApi.CreateTimeEntryRequest = { workspaceId: ctx.workspaceId, body };
            const entry = await dispatchedWrite(() => ctx.client.timeEntries.create(req), () => confirmNoneRuns(ctx));
            return successResult(
                "clockify_timer_start",
                entry,
                undefined,
                writeReceipt("created", "time_entry", { id: entityId(entry), name: args.description }),
            );
        },
    );

    defineTool(
        server,
        "clockify_timer_stop",
        {
            title: "Stop the running timer",
            description:
                "Stop the running timer for the current user. Returns ok with a note if no timer was running.",
            idempotent: true,
        },
        async () => {
            const userId = ctx.currentUserId
                ? await ctx.currentUserId()
                : (entityId(await ctx.client.users.getCurrentUser()) ?? "");
            if (!userId) {
                return errorResult(
                    "clockify_timer_stop",
                    new Error("could not determine user ID from getCurrentUser response"),
                );
            }
            const outcome = await stopRunningTimer(ctx, userId, new Date().toISOString());
            if (!outcome.running) {
                return successResult("clockify_timer_stop", {
                    running: false,
                    note: "no timer was running",
                });
            }
            return successResult(
                "clockify_timer_stop",
                outcome.entry,
                { workspaceId: ctx.workspaceId, userId },
                writeReceipt("updated", "time_entry", { id: entityId(outcome.entry) }),
            );
        },
    );
}
