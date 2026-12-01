import type { McpServer } from "@modelcontextprotocol/server";
import type { ClockifyErrorCode } from "clockify-sdk-ts-115/error-codes";

import type { Context } from "../client.js";
import { failureHint } from "../diagnose.js";
import { httpCredentialSource } from "../http-context.js";
import { defineTool, entityId, successResult, type RecoveryHint } from "../result.js";

import { findRunningEntry } from "./timer-stop.js";
import { entryRateMeta } from "./workflows/review.js";

function statusRecovery(err: unknown, code: ClockifyErrorCode): RecoveryHint {
    const base = failureHint(err, code);
    if (!httpCredentialSource.getStore() && (code === "setup_required" || code === "auth_or_permission")) {
        return { ...base, hint: `${base.hint} For first-time setup, get the clockify-getting-started prompt.` };
    }
    return base;
}

export function registerStatusTool(server: McpServer, ctx: Context): void {
    defineTool(
        server,
        "clockify_status",
        {
            title: "Clockify status",
            description: "Return the pinned workspace ID, the current user, and any running timer for that user.",
            idempotent: true,
        },
        async () => {
            const user = await ctx.client.users.getCurrentUser();
            const userId = entityId(user) ?? "";
            const running = await findRunningEntry(ctx, userId);
            return successResult(
                "clockify_status",
                {
                    workspaceId: ctx.workspaceId,
                    user: {
                        id: userId,
                        email: (user as { email?: string }).email ?? "",
                        name: (user as { name?: string }).name ?? "",
                    },
                    runningEntry: running,
                },
                entryRateMeta(running ? [running] : undefined),
                {
                    entity: "workspace",
                    ids: { workspaceId: ctx.workspaceId, userId },
                    next: [
                        {
                            tool: "clockify_create_work_package",
                            reason: "Create or reuse project/task/tag objects before logging work.",
                        },
                        {
                            tool: running ? "clockify_stop_work" : "clockify_start_work",
                            reason: running ? "Stop the currently running timer." : "Start a timer for current work.",
                        },
                    ],
                },
            );
        },
        statusRecovery,
    );
}
