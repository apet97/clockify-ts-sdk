import { typedApprovalRequest, type ClockifyApi, type ClockifyRequestBody } from "@apet97/clockify115-sdk/requests";
import type { Command } from "commander";

import { UsageError } from "../failure.js";
import { dispatchedWrite } from "../write-outcome.js";

import { clampPageSize, DEFAULT_PAGE_LIMIT, PAGE_LIMIT_HELP, parseIntArg, printPage, printWrote, requireRfc3339Timestamp, resolveContext } from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import { resolveOptions } from "./resolve-refs.js";
import type { Registrar } from "./types.js";

type ApprovalPeriod = "WEEKLY" | "SEMI_MONTHLY" | "MONTHLY";

const PERIODS: readonly ApprovalPeriod[] = ["WEEKLY", "SEMI_MONTHLY", "MONTHLY"];
const SELF_TYPES = ["TIMESHEET", "EXPENSE"] as const;
const OTHER_TYPES = ["TIMESHEET", "EXPENSE", "TIMESHEET_AND_EXPENSE"] as const;
const LISTED_STATES = ["PENDING", "APPROVED", "WITHDRAWN_APPROVAL"] as const satisfies readonly ClockifyApi.ApprovalRequestFilterState[];

function requireEnum<T extends string>(
    value: string,
    allowed: readonly T[],
    flag: string,
): T {
    const upper = value.toUpperCase();
    const match = allowed.find((candidate) => candidate === upper);
    if (!match) {
        throw new UsageError(`--${flag} must be one of: ${allowed.join(", ")} (got ${JSON.stringify(value)}).`);
    }
    return match;
}

function approvalReceiptData(created: ClockifyApi.ApprovalRequestDtoV1): {
    id: string;
    user: string;
    type: string;
    status: string;
} {
    return {
        id: created.id ?? "",
        user: created.owner?.userId ?? "",
        type: created.type ?? "",
        status: created.status?.state ?? "",
    };
}

/** Clockify takes the UTC date of periodStart, and a later day of a week can name the next week. */
const PERIOD_START =
    "First day of the period at 00:00 UTC, such as 2026-03-04T00:00:00Z. A week begins on the person's own week start.";

export const registerApprovalsCommand: Registrar = (program, services) => {
    const approvals = program.command("approvals").description("Approval requests.");

    leafCommand(approvals, "list", "read")
        .description("List the approval requests that you can decide on: the pending ones, unless --status names another state.")
        .addHelpText("after", "\nExamples:\n" + "  $ clk115 approvals list\n" + "  $ clk115 approvals list --status APPROVED\n")
        .option("--status <status>", `One of ${LISTED_STATES.join(", ")}.`, "PENDING")
        .option("--limit <n>", PAGE_LIMIT_HELP, parseIntArg, DEFAULT_PAGE_LIMIT)
        .option("--page <n>", "Page number.", parseIntArg, 1)
        .action(async function (this: Command, opts) {
            const status = requireEnum(opts.status, LISTED_STATES, "status");
            const { client, workspaceId, output } = await resolveContext(this, services);
            // Without `types`, Clockify leaves out the requests for expenses alone (live-approval-details.json rows 23 and 85).
            const items = await client.approvals.list({
                workspaceId, status, types: [...OTHER_TYPES], page: opts.page, "page-size": clampPageSize(opts.limit),
            });
            printPage(items.map(({ approvalRequest: request }) => ({
                id: request?.id ?? "",
                user: request?.owner?.userName ?? "",
                type: request?.type ?? "",
                start: request?.dateRange?.start ?? "",
                end: request?.dateRange?.end ?? "",
                status: request?.status?.state ?? "",
            })), { page: opts.page, size: clampPageSize(opts.limit), noun: "approval requests", also: ` --status ${status}` }, output);
        });

    leafCommand(approvals, "submit-with-type", "write")
        .description("Submit the current user's approval request with an explicit type.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 approvals submit-with-type --type TIMESHEET --period-start 2026-06-01T00:00:00Z\n",
        )
        .requiredOption("--type <type>", "Approval request type: TIMESHEET or EXPENSE.")
        .requiredOption("--period-start <date>", PERIOD_START)
        .option("--period <period>", "Approval period: WEEKLY, SEMI_MONTHLY, or MONTHLY.")
        .action(async function (this: Command, opts) {
            const type = requireEnum(opts.type, SELF_TYPES, "type");
            const periodStart = requireRfc3339Timestamp(opts.periodStart, "period-start");
            const body: ClockifyRequestBody<ClockifyApi.SubmitWithTypeApprovalsRequest> = {
                periodStart,
            };
            if (opts.period) body.period = requireEnum(opts.period, PERIODS, "period");
            const { client, workspaceId, output } = await resolveContext(this, services);
            const created = await dispatchedWrite(this, () => client.approvals.submitWithType(typedApprovalRequest({ workspaceId, type, body })));
            const data = approvalReceiptData(created);
            printWrote(output, {
                action: "approvals.submit-with-type",
                entity: "approval_request",
                verb: "created",
                ids: { approvalRequestId: data.id },
                data,
                ref: { id: data.id },
                next: [
                    {
                        command: "clk115 approvals list --json",
                        reason: "Review the submitted request.",
                    },
                ],
            });
        });

    leafCommand(approvals, "submit-for-user-with-type", "write")
        .description("Submit another user's approval request with an explicit type.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 approvals submit-for-user-with-type --user \"Ana Kovac\" --type TIMESHEET \\\n" +
                "      --period-start 2026-06-01T00:00:00Z\n",
        )
        .requiredOption("--user <name|id>", "Name, email or ID of the person whose request is submitted.")
        .requiredOption(
            "--type <type>",
            "Approval request type: TIMESHEET, EXPENSE, or TIMESHEET_AND_EXPENSE.",
        )
        .requiredOption("--period-start <date>", PERIOD_START)
        .option("--period <period>", "Approval period: WEEKLY, SEMI_MONTHLY, or MONTHLY.")
        .action(async function (this: Command, opts) {
            const type = requireEnum(opts.type, OTHER_TYPES, "type");
            const periodStart = requireRfc3339Timestamp(opts.periodStart, "period-start");
            const body: ClockifyRequestBody<ClockifyApi.SubmitForUserWithTypeApprovalsRequest> = {
                periodStart,
            };
            if (opts.period) body.period = requireEnum(opts.period, PERIODS, "period");
            const { client, workspaceId, output } = await resolveContext(this, services);
            await resolveOptions(client, workspaceId, opts);
            const created = await dispatchedWrite(this, () => client.approvals.submitForUserWithType({
                workspaceId,
                userId: opts.user,
                type,
                body,
            }));
            const data = approvalReceiptData(created);
            printWrote(output, {
                action: "approvals.submit-for-user-with-type",
                entity: "approval_request",
                verb: "created",
                ids: { approvalRequestId: data.id, userId: opts.user },
                data,
                ref: { id: data.id },
                next: [
                    {
                        command: "clk115 approvals list --json",
                        reason: "Review the submitted request.",
                    },
                ],
            });
        });
};
