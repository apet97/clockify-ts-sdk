/**
 * `clk115 entries list` and `clk115 entries delete <id>`.
 */
import type { ClockifyApi } from "clockify-sdk-ts-115";
import type { Command } from "commander";

import { UsageError } from "../failure.js";
import { printRecords } from "../output.js";
import { printReceipt } from "../receipt.js";
import { dispatchedWrite } from "../write-outcome.js";

import {
    clampPageSize,
    parseIntArg,
    parseTimeViewMode,
    promoteDateBoundary,
    requireCurrentUserId,
    resolveContext,
    splitList,
    TIME_VIEW_MODE_HELP,
} from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import type { Registrar } from "./types.js";

export const registerEntriesCommand: Registrar = (program, services) => {
    const entries = program.command("entries").description("Manage time entries.");

    leafCommand(entries, "list", "read")
        .description("List the current user's time entries.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 entries list --limit 10\n" +
                "  $ clk115 entries list --from 2026-06-01 --to 2026-06-30\n",
        )
        .option("--limit <n>", "Items per page (default 25, max 200).", parseIntArg, 25)
        .option("--page <n>", "Page number (default 1).", parseIntArg, 1)
        .option("--from <date>", "Inclusive start bound (YYYY-MM-DD or RFC3339).")
        .option("--to <date>", "Include this calendar date (YYYY-MM-DD), or exclude the RFC3339 instant itself.")
        .option("--description <text>", "Filter by description substring.")
        .option("--time-view-mode <mode>", TIME_VIEW_MODE_HELP)
        .action(async function (this: Command, opts) {
            // Validate both bounds before accessing credentials or looking up the user.
            const start = opts.from ? promoteDateBoundary(opts.from, "from", "start") : undefined;
            let end = opts.to ? promoteDateBoundary(opts.to, "to", "start") : undefined;
            if (end && end !== opts.to) {
                // The API excludes the end second. Include the whole requested calendar date.
                const midnight = new Date(end);
                midnight.setUTCDate(midnight.getUTCDate() + 1);
                // The last four-digit year has no RFC 3339 next day.
                end = midnight.getUTCFullYear() > 9999
                    ? promoteDateBoundary(opts.to, "to", "end")
                    : midnight.toISOString().replace(".000Z", "Z");
            }
            const timeViewMode = opts.timeViewMode === undefined ? undefined : parseTimeViewMode(opts.timeViewMode);
            const { client, workspaceId, output } = await resolveContext(this, services);
            const userId = await requireCurrentUserId(client);
            const req: ClockifyApi.ListForUserTimeEntriesRequest = {
                workspaceId,
                userId,
                page: opts.page,
                "page-size": clampPageSize(opts.limit, 200),
            };
            if (start !== undefined) req.start = start;
            if (end !== undefined) req.end = end;
            if (opts.description) req.description = opts.description;
            if (timeViewMode !== undefined) req.timeViewMode = timeViewMode;
            const items = await client.timeEntries.listForUser(req);
            const rows = items.map((raw) => {
                const e = raw as {
                    id?: string;
                    description?: string;
                    projectId?: string | null;
                    taskId?: string | null;
                    billable?: boolean;
                    timeInterval?: { start?: string; end?: string; duration?: string };
                };
                return {
                    id: e.id ?? "",
                    description: e.description ?? "",
                    project: e.projectId ?? "",
                    task: e.taskId ?? "",
                    billable: e.billable === true,
                    start: e.timeInterval?.start ?? "",
                    end: e.timeInterval?.end ?? "",
                    duration: e.timeInterval?.duration ?? "",
                };
            });
            printRecords(rows, output);
        });

    leafCommand(entries, "get-many", "read")
        .description("Look up several time entries by ID in one call.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 entries get-many --ids entry_1,entry_2\n" +
                "  $ clk115 entries get-many --ids entry_1,entry_2 --hydrated\n",
        )
        .requiredOption("--ids <ids>", "Comma-separated time-entry IDs.")
        .option("--hydrated", "Include project, task, and tag detail.", false)
        .action(async function (this: Command, opts) {
            const timeEntryIds = splitList(opts.ids);
            if (timeEntryIds.length === 0) throw new UsageError("--ids needs at least one time-entry ID");
            const { client, workspaceId, output } = await resolveContext(this, services);
            // The endpoint is a POST that only reads. It returns the entries it
            // finds and silently omits IDs it cannot resolve, so the response
            // can be shorter than the request.
            const items = await client.timeEntries.getMultipleTimeEntries({
                workspaceId,
                body: { timeEntryIds, hydrated: opts.hydrated === true },
            });
            const rows = items.map((entry) => ({
                id: entry.id ?? "",
                description: entry.description ?? "",
                project: entry.projectId ?? "",
                task: entry.taskId ?? "",
                ...(opts.hydrated === true && {
                    project: entry.project ?? entry.projectId ?? null,
                    task: entry.task ?? entry.taskId ?? null,
                    tags: entry.tags ?? entry.tagIds ?? [],
                }),
                billable: entry.billable === true,
                start: entry.timeInterval?.start ?? "",
                end: entry.timeInterval?.end ?? "",
                duration: entry.timeInterval?.duration ?? "",
            }));
            printRecords(rows, output);
        });

    leafCommand(entries, "delete", "destructive")
        .argument("<id>", "Time-entry ID.")
        .description("Delete a time entry by ID.")
        .addHelpText(
            "after",
            "\nExamples:\n" + "  $ clk115 entries delete entry_123\n",
        )
        .action(async function (this: Command, id: string) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            await dispatchedWrite(this, client.timeEntries.delete({ workspaceId, timeEntryId: id }));
            printReceipt(
                {
                    ok: true,
                    action: "entries.delete",
                    entity: "time_entry",
                    ids: { entryId: id },
                    data: { id, deleted: true, message: `deleted time entry ${id}` },
                    changed: { deleted: [{ type: "time_entry", id }] },
                    next: [{ command: "clk115 entries list --json", reason: "Verify the entry no longer appears." }],
                },
                output,
            );
        });
};
