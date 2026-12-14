import type { ClockifyErrorCode } from "@apet97/clockify115-sdk/error-codes";
import { readCompleteRecord } from "@apet97/clockify115-sdk/iter";
import type { McpServer } from "@modelcontextprotocol/server";

import type { AccessReport } from "../capability-report.js";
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

/** Keep orientation small. Doctor includes all checks and setting explanations.
 * An undecided example is guidance only and has no permission source. */
function statusAccess(report: AccessReport) {
    const { role, roles, admin, plan, settings, requiredFields } = report;
    const common = report.statements.filter(({ action, entity }) =>
        action === "projects.create" || action === "tasks.create" || action === "invoices.list" ||
        action === "sharedReports.create" || action === "timeEntries.createForUser" ||
        (action === "timeEntries.create" && entity?.mode === "manual") ||
        (action === "approvals.updateStatus" && entity?.approvalType === "TIMESHEET"));
    return {
        role, roles, admin, ...(plan && { plan }), ...(settings && { settings }), requiredFields,
        limits: report.limits.map(({ setting, where, state }) => ({ setting, where, state })),
        can: common.filter(s => s.state === "allowed").map(s => s.text),
        cannot: common.filter(s => s.state === "denied").map(s => s.text),
        statements: common.map(({ action, state, evidence, text, source, entity, reason }) => ({
            action, state, evidence, text,
            ...(evidence !== "none" && { source, ...(entity && { entity }), ...(reason && { reason }) }),
        })),
        details: "clockify_doctor",
    };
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
            const user: { email?: string; name?: string; settings?: { timeZone?: string } } = await readCompleteRecord(ctx.client.users.getCurrentUser());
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
                    ...(access ? { access: statusAccess(access) } : {}),
                },
                entryRateMeta(running ? [running] : undefined),
                {
                    entity: "workspace",
                    ids: { workspaceId: ctx.workspaceId, userId },
                    next: [
                        access?.statements.some(s => s.action === "projects.create" && s.state === "allowed")
                            ? { tool: "clockify_create_work_package", reason: "Create or reuse work items after checking visibility and task access." }
                            : { tool: "clockify_review_day", reason: "Check today's entries for missing details before logging work." },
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
