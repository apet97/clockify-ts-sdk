/**
 * `clk115 status` — show the active workspace, the current user, and
 * any in-progress timer. The first command an operator runs to
 * confirm credentials and orientation.
 */
import { entityId } from "clockify-sdk-ts-115/operation-receipt";
import type { Command } from "commander";


import { formatIsoDuration } from "../duration.js";
import { printObject } from "../output.js";

import { resolveBaseContext } from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import type { Registrar } from "./types.js";

type CliStatusState =
    | {
          readonly kind: "workspace_unconfigured";
          readonly availableWorkspaces: Array<{ id: string; name: string }>;
      }
    | {
          readonly kind: "idle";
          readonly workspaceId: string;
      }
    | {
          readonly kind: "unavailable";
          readonly workspaceId: string;
          readonly reason: "user_id_missing" | "response_unrecognized";
      }
    | {
          readonly kind: "timer_running";
          readonly workspaceId: string;
          readonly entry: unknown;
      };

const TIMER_UNAVAILABLE = {
    user_id_missing: "(timer lookup skipped: current user ID unavailable)",
    response_unrecognized: "(timer state unknown: unrecognized response to the timer lookup)",
} as const;

export const registerStatusCommand: Registrar = (program, services) => {
    leafCommand(program, "status", "read")
        .description("Show the configured workspace, current user, and running timer.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 status\n" +
                "  $ clk115 status --json\n",
        )
        .action(async function (this: Command) {
            const { client, config, output } = await resolveBaseContext(this, services);
            const user = await client.users.getCurrentUser();
            let statusState: CliStatusState;

            // Workspace bootstrap: with only an API key and no workspace
            // configured yet, list the workspaces this key can reach
            // (GET /workspaces needs no workspace id) so the user can pick
            // one instead of dead-ending on "workspace ID not set".
            if (!config.workspaceId) {
                const workspaces = (await client.workspaces.list()) as Array<{
                    id?: string;
                    name?: string;
                }>;
                statusState = {
                    kind: "workspace_unconfigured",
                    availableWorkspaces: workspaces.map((w) => ({
                        id: w.id ?? "",
                        name: w.name ?? "",
                    })),
                };
            } else {
                const workspaceId = config.workspaceId;
                const userId = entityId(user);
                // Self-scoped lookup of the caller's own running entry. The
                // workspace-wide in-progress list 403s (code 501) for project
                // managers, team managers, and regular users when the workspace
                // sets onlyAdminsSeeAllTimeEntries, and pages through everyone
                // else's timers; this route is 200 for every role.
                if (userId?.trim()) {
                    const entries = normaliseEntries(
                        await client.timeEntries.listForUser({
                            workspaceId,
                            userId,
                            "in-progress": true,
                            "page-size": 1,
                        }),
                    );
                    const entry = entries?.find((candidate) => isOwn(candidate, user) && isRunning(candidate));
                    if (entries === undefined) {
                        statusState = { kind: "unavailable", workspaceId, reason: "response_unrecognized" };
                    } else {
                        statusState = entry === undefined ? { kind: "idle", workspaceId } : { kind: "timer_running", workspaceId, entry };
                    }
                } else {
                    statusState = { kind: "unavailable", workspaceId, reason: "user_id_missing" };
                }
            }

            if (statusState.kind === "workspace_unconfigured") {
                printObject(
                    {
                        userId: entityId(user) ?? "",
                        email: (user as { email?: string }).email ?? "",
                        workspaceId: "(not set)",
                        timerState: "unavailable",
                        timerStateReason: "workspace_not_set",
                        availableWorkspaces: statusState.availableWorkspaces,
                        hint: "Set CLOCKIFY_WORKSPACE_ID (or pass --workspace, or add workspaceId to ~/.clockifyrc.json) to one of the ids above.",
                    },
                    output,
                );
                return;
            }
            printObject(
                {
                    workspaceId: statusState.workspaceId,
                    userId: entityId(user) ?? "",
                    email: (user as { email?: string }).email ?? "",
                    name: (user as { name?: string }).name ?? "",
                    timerState: statusState.kind,
                    ...(statusState.kind === "unavailable" && { timerStateReason: statusState.reason }),
                    runningEntry:
                        statusState.kind === "timer_running"
                            ? {
                                  id: entityId(statusState.entry),
                                  description:
                                      (statusState.entry as { description?: string }).description ??
                                      "",
                                  projectId:
                                      (statusState.entry as { projectId?: string | null })
                                          .projectId ?? "",
                                  startedAt: extractStart(statusState.entry),
                                  elapsed: formatRunningElapsed(statusState.entry),
                              }
                            : statusState.kind === "idle" ? "(no timer running)" : TIMER_UNAVAILABLE[statusState.reason],
                },
                output,
            );
        });
};

/** Undefined for a shape that cannot confirm there is no timer, such as a body that was not JSON. */
function normaliseEntries(resp: unknown): unknown[] | undefined {
    if (Array.isArray(resp)) return resp;
    if (resp && typeof resp === "object") {
        const candidate = (resp as { timeEntries?: unknown; data?: unknown }).timeEntries ?? (resp as { data?: unknown }).data;
        if (Array.isArray(candidate)) return candidate;
    }
    return undefined;
}

function isOwn(entry: unknown, user: unknown): boolean {
    const entryUserId = (entry as { userId?: string }).userId;
    const userId = entityId(user);
    return entryUserId !== undefined && userId !== undefined && entryUserId === userId;
}

function isRunning(entry: unknown): boolean {
    return (entry as { timeInterval?: { end?: string | null } }).timeInterval?.end == null;
}

function extractStart(entry: unknown): string {
    const interval = (entry as { timeInterval?: { start?: string } }).timeInterval;
    return interval?.start ?? "";
}

function extractIsoDuration(entry: unknown): string | null {
    const interval = (entry as { timeInterval?: { duration?: string | null } }).timeInterval;
    return interval?.duration ?? null;
}

function humanizeSeconds(total: number): string {
    if (total <= 0) return "0s";
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    const parts: string[] = [];
    if (hours) parts.push(`${hours}h`);
    if (minutes) parts.push(`${minutes}m`);
    if (seconds) parts.push(`${seconds}s`);
    return parts.length > 0 ? parts.join("") : "0s";
}

function formatRunningElapsed(entry: unknown): string {
    const iso = extractIsoDuration(entry);
    if (iso) return formatIsoDuration(iso);
    const startMs = Date.parse(extractStart(entry));
    if (!Number.isFinite(startMs)) return "0s";
    return humanizeSeconds(Math.max(0, Math.round((Date.now() - startMs) / 1000)));
}
