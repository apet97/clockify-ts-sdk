/**
 * `clk115 scheduling list` / `clk115 scheduling create`.
 *
 * Live Clockify scheduling has strict role gating (workspace owner +
 * scheduling addon enabled). `create` therefore defaults to draft mode
 * (`published: false`). A create failure surfaces normally; if the draft is
 * created but the separate publish call fails, the receipt preserves the ID
 * and exact publish request before the command returns a failure exit code.
 */
import { type ClockifyApi, type ClockifyRequestBody } from "clockify-sdk-ts-115/requests";
import type { Command } from "commander";

import type { ClockifyClient } from "../client.js";
import { AlreadyReportedError, printRecords, printWarning } from "../output.js";
import { printReceipt } from "../receipt.js";
import { dispatchedWrite, writeFailure } from "../write-outcome.js";

import {
    clampPageSize,
    parseFloatArg,
    parseIntArg,
    promoteDateBoundary,
    requireRfc3339Timestamp,
    resolveContext,
} from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import type { Registrar } from "./types.js";

const PUBLISH_SCOPE_WARNING = "Publishing this window includes all other drafts for the same user.";

type SchedulingPublicationState =
    | { readonly kind: "draft" }
    | { readonly kind: "published" }
    | { readonly kind: "unknown"; readonly cause: unknown; readonly warning: string }
    | {
          readonly kind: "publish_failed";
          readonly cause: unknown;
          readonly warning: string;
          readonly publishRequest: ClockifyRequestBody<ClockifyApi.PublishSchedulingRequest>;
      };

async function readPublication(
    client: ClockifyClient,
    window: ClockifyApi.ListSchedulingRequest,
    id: string,
): Promise<boolean | undefined> {
    try {
        const rows = await client.scheduling.list(window);
        const row = rows.find((item) => item.id === id);
        return row && "published" in row && typeof row.published === "boolean"
            ? row.published
            : undefined;
    } catch {
        return undefined;
    }
}

interface CreatedAssignment {
    id: string;
    userId?: string;
    projectId?: string;
    hoursPerDay?: number;
    start?: string;
    end?: string;
    period?: { start?: string; end?: string };
}

/** The first created row, or undefined when the response names none. */
function identifiedAssignment(rows: unknown): CreatedAssignment | undefined {
    const first: unknown = Array.isArray(rows) ? rows[0] : undefined;
    if (first === null || typeof first !== "object" || !("id" in first)) return undefined;
    return typeof first.id === "string" && first.id.trim() !== "" ? (first as CreatedAssignment) : undefined;
}

export const registerSchedulingCommand: Registrar = (program, services) => {
    const scheduling = program
        .command("scheduling")
        .description("Capacity scheduling assignments.");

    leafCommand(scheduling, "list", "read")
        .description(
            "List scheduling assignments over a date range. --from/--to are required (the endpoint 400s without them).",
        )
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 scheduling list --from 2026-06-01 --to 2026-06-30\n",
        )
        .requiredOption("--from <date>", "Range start (YYYY-MM-DD or RFC3339). Required.")
        .requiredOption("--to <date>", "Range end (YYYY-MM-DD or RFC3339). Required.")
        .option(
            "--limit <n>",
            "Items per page (default 25, max 200).",
            parseIntArg,
            25,
        )
        .option("--page <n>", "Page number.", parseIntArg, 1)
        .option("--name <text>", "Filter by assignment name substring.")
        .action(async function (this: Command, opts) {
            const start = promoteDateBoundary(opts.from, "from", "start");
            const end = promoteDateBoundary(opts.to, "to", "end");
            const { client, workspaceId, output } = await resolveContext(this, services);
            const req: ClockifyApi.ListSchedulingRequest = {
                workspaceId,
                start,
                end,
                page: opts.page,
                "page-size": clampPageSize(opts.limit, 200),
            };
            if (opts.name) req.name = opts.name;
            const items = await client.scheduling.list(req);
            const rows = items.map((raw) => {
                const a = raw as {
                    id?: string;
                    userId?: string;
                    projectId?: string;
                    taskId?: string;
                    hoursPerDay?: number;
                    period?: { start?: string; end?: string };
                    note?: string;
                    billable?: boolean;
                };
                return {
                    id: a.id ?? "",
                    user: a.userId ?? "",
                    project: a.projectId ?? "",
                    task: a.taskId ?? "",
                    hoursPerDay: a.hoursPerDay ?? 0,
                    start: a.period?.start ?? "",
                    end: a.period?.end ?? "",
                    billable: a.billable === true,
                    note: a.note ?? "",
                };
            });
            printRecords(rows, output);
        });

    leafCommand(scheduling, "create", "write")
        .description(
            "Create a scheduling assignment (defaults to draft; pass --publish to publish).",
        )
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 scheduling create --user user_123 --project project_456 \\\n" +
                "      --start 2026-06-01T00:00:00Z --end 2026-06-05T00:00:00Z --hours-per-day 6\n",
        )
        .requiredOption("--user <id>", "User ID to assign.")
        .requiredOption("--project <id>", "Project ID.")
        // RFC3339 only, deliberately: these values are forwarded to the wire
        // verbatim (no promoteDateBoundary), and the generated request body
        // documents `yyyy-MM-ddThh:mm:ssZ` — a bare date would reach Clockify
        // unpromoted, so the help must not promise it.
        .requiredOption("--start <date>", "Period start (RFC3339, e.g. 2026-05-01T00:00:00Z).")
        .requiredOption("--end <date>", "Period end (RFC3339, e.g. 2026-05-05T00:00:00Z).")
        .requiredOption("--hours-per-day <n>", "Daily hour load (e.g. 6).", parseFloatArg)
        .option("--task <id>", "Task ID.")
        .option("--note <text>", "Assignment note.")
        .option("--billable", "Mark assignment as billable.", false)
        .option("--include-non-working-days", "Include weekends/non-working days.", false)
        .option("--publish", "Publish all drafts for this user in the start/end window, including other drafts.", false)
        .action(async function (this: Command, opts) {
            const start = requireRfc3339Timestamp(opts.start, "start");
            const end = requireRfc3339Timestamp(opts.end, "end");
            const { client, workspaceId, output } = await resolveContext(this, services);
            // Live Clockify has no single-assignment create (POST /scheduling/assignments
            // 404s); the real create path is the recurring endpoint, which models a one-off
            // when recurringAssignment is omitted. --publish maps to the separate range-based
            // publish op for the assignment window.
            const body: ClockifyRequestBody<ClockifyApi.CreateRecurringSchedulingRequest> = {
                userId: opts.user,
                projectId: opts.project,
                hoursPerDay: opts.hoursPerDay,
                start,
                end,
            };
            if (opts.task) body.taskId = opts.task;
            if (opts.note) body.note = opts.note;
            if (opts.billable) body.billable = true;
            if (opts.includeNonWorkingDays) body.includeNonWorkingDays = true;
            const req: ClockifyApi.CreateRecurringSchedulingRequest = { workspaceId, body };
            // createRecurring returns an ARRAY (one entry per occurrence; a one-off has one).
            const created = identifiedAssignment(await dispatchedWrite(this, client.scheduling.createRecurring(req)));
            if (created === undefined) {
                // Publishing acts on the user's whole window, so it needs a created row to act for.
                throw new Error(
                    "Clockify accepted the request, but its response identifies no created assignment. " +
                        (opts.publish === true ? "Nothing was published. " : "") +
                        `Check the window with: clk115 scheduling list --from ${start} --to ${end} --json`,
                );
            }
            let publication: SchedulingPublicationState = { kind: "draft" };
            if (opts.publish === true) {
                // publish is range-scoped; narrow to the just-assigned user to limit blast radius.
                const publishRequest: ClockifyRequestBody<ClockifyApi.PublishSchedulingRequest> = {
                    start,
                    end,
                    userFilter: { contains: "CONTAINS", ids: [opts.user] },
                };
                try {
                    await dispatchedWrite(this, client.scheduling.publish({ workspaceId, body: publishRequest }));
                    publication = { kind: "published" };
                } catch (err) {
                    const detail = err instanceof Error ? err.message : String(err);
                    const { classifyWriteOutcome } = await import("clockify-sdk-ts-115/errors");
                    const published = classifyWriteOutcome(err) === "definitely-failed"
                        ? false
                        : await readPublication(client, { workspaceId, start, end }, created.id);
                    if (published === undefined) {
                        publication = {
                            kind: "unknown",
                            cause: err,
                            warning: `Assignment created. Publication state is unknown after the publish error: ${detail}`,
                        };
                    } else if (published) {
                        publication = { kind: "published" };
                    } else {
                        publication = {
                            kind: "publish_failed",
                            cause: err,
                            warning: `The assignment was created but publishing it failed: ${detail}. It remains an unpublished draft.`,
                            publishRequest,
                        };
                    }
                }
            }
            const baseData = {
                id: created.id,
                user: created.userId ?? "",
                project: created.projectId ?? "",
                hoursPerDay: created.hoursPerDay ?? 0,
                start: created.start ?? created.period?.start ?? start,
                end: created.end ?? created.period?.end ?? end,
                published: publication.kind === "unknown" ? "unknown" : publication.kind === "published",
            };
            const recoveryCommand =
                publication.kind === "unknown"
                    ? `clk115 api GET /workspaces/{workspaceId}/scheduling/assignments/all -q start=${start} -q end=${end} --all`
                    : "clk115 api PUT /workspaces/{workspaceId}/scheduling/assignments/publish --body -";
            const recoveryReason =
                publication.kind === "unknown"
                    ? `Check assignment ${baseData.id} before retrying publication.`
                    : "Pipe the stored publishRequest JSON to stdin to publish the created draft.";
            const needsRecovery = publication.kind === "publish_failed" || publication.kind === "unknown";
            const warnings = [];
            if ("warning" in publication) warnings.push(`${publication.warning} ${PUBLISH_SCOPE_WARNING}`);
            else if (publication.kind === "published") warnings.push(PUBLISH_SCOPE_WARNING);
            if (output.mode === "table") {
                for (const warning of warnings) printWarning(warning, output);
            }
            printReceipt(
                {
                    ok: true,
                    action: "scheduling.create",
                    entity: "scheduling_assignment",
                    ids: { assignmentId: baseData.id },
                    data: {
                        ...baseData,
                        ...(opts.publish && { publishScope: { userId: opts.user, start, end } }),
                        ...("cause" in publication && {
                            ...await writeFailure(this, publication.cause),
                            warningCode: publication.kind === "unknown" ? "publish_unknown" : "publish_failed",
                            recoveryCommand,
                            recovery: `Read back the assignment before repeating any write. ${recoveryReason}`,
                        }),
                        ...(publication.kind === "publish_failed" && { publishRequest: publication.publishRequest }),
                    },
                    changed: { created: [{ type: "scheduling_assignment", id: baseData.id }] },
                    warnings,
                    next:
                        needsRecovery
                            ? [{ command: recoveryCommand, reason: recoveryReason }]
                            : [
                                  {
                                      // CLI-8: `scheduling list` exits 2 without
                                      // --from/--to, so the pasted command must carry
                                      // the assignment's own window.
                                      command: `clk115 scheduling list --from ${baseData.start} --to ${baseData.end} --json`,
                                      reason: "Verify the assignment appears.",
                                  },
                              ],
                },
                output,
            );
            if (needsRecovery) {
                throw new AlreadyReportedError();
            }
        });
};
