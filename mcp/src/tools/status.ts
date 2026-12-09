import type { ClockifyErrorCode } from "@apet97/clockify115-sdk/error-codes";
import type { McpServer } from "@modelcontextprotocol/server";

import type { Context } from "../client.js";
import { failureHint } from "../diagnose.js";
import { httpCredentialSource } from "../http-context.js";
import { defineTool, entityId, successResult, type RecoveryHint } from "../result.js";

import { readAccessReport } from "./access.js";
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
            description: "Return the workspace ID, the user, their role and its limits, the current time and any running timer.",
            idempotent: true,
        },
        async () => {
            const user: { email?: string; name?: string; settings?: { timeZone?: string } } = await ctx.client.users.getCurrentUser();
            const userId = entityId(user) ?? "";
            const running = await findRunningEntry(ctx, userId);
            const access = await readAccessReport(ctx, { id: userId, ...(user.email ? { email: user.email } : {}) });
            return successResult(
                "clockify_status",
                {
                    workspaceId: ctx.workspaceId,
                    user: {
                        id: userId,
                        email: user.email ?? "",
                        name: user.name ?? "",
                    },
                    runningEntry: running,
                    time: { now: new Date().toISOString(), ...(user.settings?.timeZone ? { timeZone: user.settings.timeZone } : {}) },
                    ...(access ? { access } : {}),
                },
                entryRateMeta(running ? [running] : undefined),
                {
                    entity: "workspace",
                    ids: { workspaceId: ctx.workspaceId, userId },
                    next: [
                        // A role that is not an admin tracks time on projects that exist; creating them may be closed to it.
                        access && !access.admin
                            ? { tool: "clockify_log_work", reason: "Log finished work on a project by name." }
                            : {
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
