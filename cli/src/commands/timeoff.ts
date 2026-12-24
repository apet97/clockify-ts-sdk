import { policy } from "@apet97/clockify115-sdk/behavior";
import type { ClockifyApi, ClockifyRequestBody } from "@apet97/clockify115-sdk/requests";
import type { Command } from "commander";

import { UsageError } from "../failure.js";
import { dispatchedWrite } from "../write-outcome.js";

import { registerBalanceAssignmentCommands } from "./balanceAssignment.js";
import {
    accountWindow,
    clampPageSize,
    MAX_PAGE_SIZE,
    parseIntArg,
    printPage,
    printWrote,
    requireDateOrRfc3339,
    requireRfc3339Timestamp,
    resolveContext,
    splitList,
} from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import { resolveOptions, resolveUserIds } from "./resolve-refs.js";
import type { Registrar } from "./types.js";

const DEFAULT_TIME_OFF_LIMIT = policy.paging.cliTimeOff;

interface TimeOffListRequest {
    workspaceId: string;
    page: number;
    pageSize: number;
    start?: string;
    end?: string;
    statuses: ClockifyApi.RequestStatusType[];
    users?: string[];
}

export const registerTimeOffCommand: Registrar = (program, services) => {
    const timeoff = program.command("timeoff").description("Time-off requests.");

    registerBalanceAssignmentCommands(timeoff, services);

    leafCommand(timeoff, "list", "read")
        .description("List time-off requests in the workspace, whatever their status.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 timeoff list\n" +
                "  $ clk115 timeoff list --status PENDING --user \"Ana Kovac\"\n",
        )
        .option("--page <n>", "Page number.", parseIntArg, 1)
        .option("--limit <n>", `Items per page (default ${DEFAULT_TIME_OFF_LIMIT}, max ${MAX_PAGE_SIZE}).`, parseIntArg, DEFAULT_TIME_OFF_LIMIT)
        .option("--start <date>", "Window start: a calendar date (YYYY-MM-DD) in your Clockify time zone, or an RFC3339 instant. Needs --end.")
        .option("--end <date>", "Window end: a calendar date (YYYY-MM-DD) in your Clockify time zone, inclusive, or an RFC3339 instant.")
        .option(
            "--status <statuses>",
            "Comma-separated statuses (PENDING, APPROVED, REJECTED, ALL).",
            "ALL",
        )
        .option("--user <names|ids>", "Only the requests of these people: names, emails or IDs, separated by commas.")
        .action(async function (this: Command, opts) {
            const start = opts.start ? requireDateOrRfc3339(opts.start, "start") : undefined;
            const end = opts.end ? requireDateOrRfc3339(opts.end, "end") : undefined;
            // Clockify answers a start without an end with 400 (live-time-off.json row 90). An end alone works.
            if (start !== undefined && end === undefined) throw new UsageError("--start needs --end, the last day of the window.");
            const statuses = splitList(opts.status).map((s) => s.toUpperCase());
            const known = new Set(["PENDING", "APPROVED", "REJECTED", "ALL"]);
            const invalid = statuses.filter((status) => !known.has(status));
            if (invalid.length > 0 || statuses.length === 0) throw new UsageError(`Unknown time-off status: ${invalid.join(", ") || opts.status}; provide PENDING, APPROVED, REJECTED, or ALL`);
            const { client, workspaceId, output } = await resolveContext(this, services);
            const req: TimeOffListRequest = {
                ...(await accountWindow({ ...(start && { start }), ...(end && { end }) }, client, output)),
                workspaceId,
                page: opts.page,
                pageSize: clampPageSize(opts.limit),
                // Without statuses Clockify lists the pending requests only (live-time-off-days-with-time.json rows 10 and 11).
                statuses: statuses as ClockifyApi.RequestStatusType[],
            };
            if (opts.user) req.users = await resolveUserIds(client, workspaceId, splitList(opts.user));
            const response = await client.timeOff.list(req);
            const items = response.requests ?? [];
            const rows = items.map(({ id, userId, policyId, status, timeOffPeriod, note }: {
                id?: string;
                userId?: string;
                policyId?: string;
                status?: { statusType?: string } | string | null;
                timeOffPeriod?: { period?: { start?: string; end?: string } };
                note?: string | null;
            }) => {
                const statusValue =
                    typeof status === "object" && status !== null
                        ? status.statusType ?? ""
                        : typeof status === "string"
                          ? status
                          : "";
                return {
                    id: id ?? "",
                    user: userId ?? "",
                    policy: policyId ?? "",
                    status: statusValue,
                    start: timeOffPeriod?.period?.start ?? "",
                    end: timeOffPeriod?.period?.end ?? "",
                    note: note ?? "",
                };
            });
            printPage(rows, { page: opts.page, size: clampPageSize(opts.limit), noun: "requests" }, output);
        });

    leafCommand(timeoff, "submit", "write")
        .description("Submit a time-off request against a policy.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 timeoff submit --policy Vacation --start 2026-07-01 --days 1\n",
        )
        .requiredOption("--policy <name|id>", "Time-off policy name or ID.")
        .requiredOption(
            "--start <date>",
            "Period start (date-only YYYY-MM-DD for DAYS-unit policies, RFC3339 for HOURS-unit).",
        )
        .option(
            "--end <date>",
            "Period end (RFC3339); HOURS-unit policies need it, DAYS-unit use --days. Provide --end or --days.",
        )
        .option(
            "--days <n>",
            "Days requested; DAYS-unit policies need it. Provide --end or --days.",
            parseIntArg,
        )
        .option("--note <text>", "Optional request note.")
        .option("--half-day", "Mark as a half-day request.", false)
        .option(
            "--half-day-period <period>",
            "Which half (FIRST_HALF or SECOND_HALF). It asks for half a day, also without --half-day.",
        )
        .action(async function (this: Command, opts) {
            if (opts.end === undefined && !Number.isFinite(opts.days)) {
                throw new UsageError(
                    "provide --end (date-range / HOURS-unit policies) or --days (DAYS-unit policies)",
                );
            }
            if (opts.end !== undefined && Number.isFinite(opts.days)) {
                throw new UsageError(
                    "--end and --days are mutually exclusive: --end for HOURS-unit policies, --days for DAYS-unit policies",
                );
            }
            const halfDayPeriod =
                opts.halfDayPeriod === undefined ? "NOT_DEFINED" : String(opts.halfDayPeriod).toUpperCase();
            if (!["FIRST_HALF", "SECOND_HALF", "NOT_DEFINED"].includes(halfDayPeriod)) {
                throw new UsageError(
                    `--half-day-period must be FIRST_HALF, SECOND_HALF, or NOT_DEFINED (got "${String(opts.halfDayPeriod)}").`,
                );
            }
            const start = requireDateOrRfc3339(opts.start, "start");
            const end =
                opts.end === undefined
                    ? undefined
                    : requireRfc3339Timestamp(opts.end, "end");
            const { client, workspaceId, output } = await resolveContext(this, services);
            await resolveOptions(client, workspaceId, opts);
            const period: ClockifyApi.PeriodV1Request = { start };
            if (end !== undefined) period.end = end;
            if (Number.isFinite(opts.days)) period.days = opts.days;
            const body: ClockifyRequestBody<ClockifyApi.SubmitTimeOffRequest> = {
                note: opts.note ?? "",
                timeOffPeriod: {
                    isHalfDay: opts.halfDay === true || halfDayPeriod !== "NOT_DEFINED",
                    ...(halfDayPeriod !== "NOT_DEFINED" && { halfDayPeriod: halfDayPeriod as ClockifyApi.HalfDayPeriod }),
                    period,
                },
            };
            const req: ClockifyApi.SubmitTimeOffRequest = {
                workspaceId,
                policyId: opts.policy,
                body,
            };
            const created: {
                id?: string;
                status?: { statusType?: string };
                userId?: string;
            } = await dispatchedWrite(this, () => client.timeOff.submit(req));
            const data = {
                id: created.id ?? "",
                user: created.userId ?? "",
                status: created.status?.statusType ?? "",
            };
            printWrote(output, {
                action: "timeoff.submit",
                entity: "time_off_request",
                verb: "created",
                ids: { timeOffRequestId: data.id },
                data,
                ref: { id: data.id },
                next: [
                    { command: "clk115 timeoff list --json", reason: "Review request status." },
                ],
            });
        });
};
