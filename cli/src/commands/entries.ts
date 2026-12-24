import type { ClockifyApi } from "@apet97/clockify115-sdk";
import { dayIn, entryListBounds, entryStartsIn } from "@apet97/clockify115-sdk/dates";
import type { Command } from "commander";

import { formatIsoDuration } from "../duration.js";
import { UsageError } from "../failure.js";
import { printRecords } from "../output.js";
import { dispatchedWrite } from "../write-outcome.js";

import {
    clampPageSize,
    DEFAULT_PAGE_LIMIT,
    MAX_PAGE_SIZE,
    PAGE_LIMIT_HELP,
    parseIntArg,
    parseTimeViewMode,
    printDeleted,
    printPage,
    promoteDateBoundary,
    requireUserId,
    resolveContext,
    splitList,
    statedTimeZone,
    TIME_VIEW_MODE_HELP,
} from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import type { Registrar } from "./types.js";

type ListedEntry = Partial<ClockifyApi.TimeEntry>;

const entryRow = ({ id, description, projectId, taskId, billable, timeInterval }: ListedEntry) => ({
    id: id ?? "",
    description: description ?? "",
    project: projectId ?? "",
    task: taskId ?? "",
    billable: billable === true,
    start: timeInterval?.start ?? "",
    end: timeInterval?.end ?? "",
    duration: timeInterval?.duration ?? "",
});

/** The rows of a table: names in the place of IDs, and the clock of the person's zone. Without a zone the times stay in UTC, with their `Z`. */
function tableRows(entries: readonly ListedEntry[], timeZone: string | undefined): ReturnType<typeof entryRow>[] {
    const clock = timeZone === undefined ? undefined
        : new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    const local = (instant: string) => (clock && timeZone && instant ? `${dayIn(instant, timeZone)} ${clock.format(new Date(instant))}` : instant);
    const name = (record: Record<string, unknown> | null | undefined, id: string) => (typeof record?.name === "string" && record.name) || id;
    return entries.map((entry) => {
        const row = entryRow(entry);
        return {
            ...row,
            project: name(entry.project, row.project),
            task: name(entry.task, row.task),
            start: local(row.start),
            end: local(row.end),
            duration: row.duration && formatIsoDuration(row.duration),
        };
    });
}

export const registerEntriesCommand: Registrar = (program, services) => {
    const entries = program.command("entries").description("Manage time entries.");

    leafCommand(entries, "list", "read")
        .description("List the current user's time entries. For other people use `clk115 reports detailed`.")
        .addHelpText(
            "after",
            "\nA table shows names and the time in your Clockify time zone. JSON, NDJSON and CSV have IDs and UTC.\n" +
                "\nExamples:\n" +
                "  $ clk115 entries list --limit 10\n" +
                "  $ clk115 entries list --from 2026-06-01 --to 2026-06-30\n",
        )
        .option("--limit <n>", PAGE_LIMIT_HELP, parseIntArg, DEFAULT_PAGE_LIMIT)
        .option("--page <n>", "Page number (default 1).", parseIntArg, 1)
        .option("--from <date>", "Inclusive start bound: a calendar date (YYYY-MM-DD) in your Clockify time zone, or an RFC3339 instant.")
        .option("--to <date>", "Include this calendar date (YYYY-MM-DD) in your Clockify time zone, or exclude the RFC3339 instant itself.")
        .option("--description <text>", "Filter by description substring.")
        .option("--time-view-mode <mode>", TIME_VIEW_MODE_HELP)
        .action(async function (this: Command, opts) {
            const start = opts.from ? promoteDateBoundary(opts.from, "from", "start") : undefined;
            let end = opts.to ? promoteDateBoundary(opts.to, "to", "start") : undefined;
            if (end && end !== opts.to) {
                const midnight = new Date(end);
                midnight.setUTCDate(midnight.getUTCDate() + 1);
                end = midnight.getUTCFullYear() > 9999
                    ? promoteDateBoundary(opts.to, "to", "end")
                    : midnight.toISOString().replace(".000Z", "Z");
            }
            const timeViewMode = opts.timeViewMode === undefined ? undefined : parseTimeViewMode(opts.timeViewMode);
            const { client, workspaceId, output } = await resolveContext(this, services);
            const user = await client.users.getCurrentUser();
            const userId = requireUserId(user);
            const table = output.mode === "table";
            const page: number = opts.page;
            const pageSize = clampPageSize(opts.limit);
            const req: ClockifyApi.ListForUserTimeEntriesRequest = { workspaceId, userId, page, "page-size": pageSize, ...(table && { hydrated: true }) };
            // Clockify reads start and end as wall-clock time in the caller's time zone. A bare date sent as midnight is
            // therefore the caller's own day. An RFC3339 bound is an instant that Clockify would read up to 14 hours
            // away: ask for the wider window and keep the entries that start in the one given.
            const instants: { start?: string; end?: string } = {};
            if (start !== undefined && start === opts.from) instants.start = start;
            if (end !== undefined && end === opts.to) instants.end = end;
            if (start !== undefined) req.start = instants.start ? entryListBounds({ start, end: start }).start : start;
            if (end !== undefined) req.end = instants.end ? entryListBounds({ start: end, end }).end : end;
            if (opts.description) req.description = opts.description;
            if (timeViewMode !== undefined) req.timeViewMode = timeViewMode;
            const windowed = instants.start !== undefined || instants.end !== undefined;
            let items: ClockifyApi.TimeEntry[] = [];
            if (windowed) {
                // Page through the entries inside the instants, not through the wider window: only the last page is short.
                const last = page * pageSize;
                for (let from = 1, more = true; more && items.length < last; from += 1) {
                    const listed = await client.timeEntries.listForUser({ ...req, page: from, "page-size": MAX_PAGE_SIZE });
                    items.push(...listed.filter((entry) => entryStartsIn(entry, instants)));
                    more = listed.length >= MAX_PAGE_SIZE;
                }
                items = items.slice(last - pageSize, last);
            } else {
                items = await client.timeEntries.listForUser(req);
            }
            const rows = table ? tableRows(items, statedTimeZone(user)) : items.map(entryRow);
            printPage(rows, { page, size: pageSize, noun: "entries" }, output);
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
            await dispatchedWrite(this, () => client.timeEntries.delete({ workspaceId, timeEntryId: id }));
            printDeleted(output, {
                action: "entries.delete",
                entity: "time_entry",
                id,
                ids: { entryId: id },
                list: "entries list",
            });
        });
};
