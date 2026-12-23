import type { ClockifyApi, ClockifyRequestBody } from "@apet97/clockify115-sdk/requests";
import type { Command } from "commander";

import { UsageError } from "../failure.js";
import { printRecords } from "../output.js";
import { printReceipt } from "../receipt.js";
import { dispatchedWrite } from "../write-outcome.js";

import {
    parseFloatArg,
    parseSignedFloatArg,
    printDeleted,
    printWrote,
    requireCalendarDate,
    resolveContext,
    splitList,
} from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import { resolveOptions, resolveUserIds } from "./resolve-refs.js";
import type { Services } from "./types.js";

function dateRange(opts: {
    start?: string;
    end?: string;
}): ClockifyApi.DateRangeV1Request | undefined {
    if (opts.start === undefined && opts.end === undefined) return undefined;
    const range: ClockifyApi.DateRangeV1Request = {};
    if (opts.start !== undefined) range.start = requireCalendarDate(opts.start, "start");
    if (opts.end !== undefined) range.end = requireCalendarDate(opts.end, "end");
    return range;
}

export function registerBalanceAssignmentCommands(timeoff: Command, services: Services): void {
    const group = timeoff
        .command("balance-assignment")
        .description("Per-user, per-policy time-off balance assignments.");

    leafCommand(group, "list", "read")
        .description("List a user's balance assignments for one policy.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 timeoff balance-assignment list --user \"Ana Kovac\" --policy Vacation\n",
        )
        .requiredOption("--user <name|id>", "Name, email or ID of the person.")
        .requiredOption("--policy <name|id>", "Time-off policy name or ID.")
        .action(async function (this: Command, opts) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            await resolveOptions(client, workspaceId, opts);
            const assignments = await client.balanceAssignment.getBalanceAssignmentsForUserAndPolicy({
                workspaceId,
                userId: opts.user,
                policyId: opts.policy,
            });
            const rows = assignments.map((assignment) => ({
                id: assignment.id ?? "",
                user: assignment.userId ?? "",
                policy: assignment.policyId ?? "",
                balance: assignment.balance ?? 0,
                accrued: assignment.accrued ?? 0,
            }));
            printRecords(rows, output);
        });

    leafCommand(group, "create", "write")
        .description(
            "Add balance for one or more users on a policy. Adds to an existing assignment; creates one when absent.",
        )
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 timeoff balance-assignment create --policy Vacation \\\n" +
                "      --user \"Ana Kovac\" --balance 5\n",
        )
        .requiredOption("--policy <name|id>", "Time-off policy name or ID.")
        .requiredOption("--user <names|ids>", "Names, emails or IDs of the people, separated by commas.")
        .requiredOption("--balance <amount>", "Balance to add, more than 0. To lower a balance, use update --change.", parseFloatArg)
        .option("--note <text>", "Note explaining the balance change.")
        .option("--start <date>", "Balance window start (YYYY-MM-DD).")
        .option("--end <date>", "Balance window end (YYYY-MM-DD).")
        .action(async function (this: Command, opts) {
            const range = dateRange(opts);
            const people = splitList(opts.user);
            if (people.length === 0) throw new UsageError("--user needs at least one user ID or name");
            const { client, workspaceId, output } = await resolveContext(this, services);
            const refs = { policy: opts.policy as string };
            await resolveOptions(client, workspaceId, refs);
            const policyId = refs.policy, userIds = await resolveUserIds(client, workspaceId, people);
            const body: ClockifyRequestBody<ClockifyApi.CreateBalanceAssignmentBalanceAssignmentRequest> =
                {
                    balance: opts.balance,
                    policyId,
                    userIds,
                };
            if (opts.note !== undefined) body.note = opts.note;
            if (range !== undefined) body.dateRange = range;
            await dispatchedWrite(this, () => client.balanceAssignment.createBalanceAssignment({ workspaceId, body }));
            printReceipt(
                {
                    ok: true,
                    action: "timeoff.balance-assignment.create",
                    entity: "balance_assignment",
                    ids: { policyId },
                    data: { policyId, userIds, balance: opts.balance },
                    warnings: [
                        "The API returns no assignment ID. Run the listed read-back to see the resulting balance.",
                    ],
                    next: [
                        {
                            command: `clk115 timeoff balance-assignment list --user ${userIds[0]} --policy ${policyId} --json`,
                            reason: "Read back the resulting balance.",
                        },
                    ],
                },
                output,
            );
        });

    leafCommand(group, "update", "write")
        .description("Apply a balance delta to one assignment. The change adds to the current balance.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 timeoff balance-assignment update --id ba_123 --user \"Ana Kovac\" \\\n" +
                "      --policy Vacation --change -2\n",
        )
        .requiredOption("--id <id>", "Balance assignment ID.")
        .requiredOption("--user <name|id>", "Name, email or ID of the person.")
        .requiredOption("--policy <name|id>", "Time-off policy name or ID.")
        .requiredOption(
            "--change <amount>",
            "Balance delta; negative withdraws balance.",
            parseSignedFloatArg,
        )
        .option("--note <text>", "Note explaining the balance change.")
        .option("--start <date>", "Balance window start (YYYY-MM-DD).")
        .option("--end <date>", "Balance window end (YYYY-MM-DD).")
        .action(async function (this: Command, opts) {
            const range = dateRange(opts);
            const { client, workspaceId, output } = await resolveContext(this, services);
            await resolveOptions(client, workspaceId, opts);
            const body: ClockifyRequestBody<ClockifyApi.UpdateBalanceAssignmentBalanceAssignmentRequest> =
                { balanceChange: opts.change };
            if (opts.note !== undefined) body.note = opts.note;
            if (range !== undefined) body.dateRange = range;
            await dispatchedWrite(this, () => client.balanceAssignment.updateBalanceAssignment({
                workspaceId,
                userId: opts.user,
                policyId: opts.policy,
                balanceAssignmentId: opts.id,
                body,
            }));
            printWrote(output, {
                action: "timeoff.balance-assignment.update",
                entity: "balance_assignment",
                verb: "updated",
                ids: { balanceAssignmentId: opts.id, userId: opts.user, policyId: opts.policy },
                data: { id: opts.id, balanceChange: opts.change },
                ref: { id: opts.id },
                next: [
                    {
                        command: `clk115 timeoff balance-assignment list --user ${opts.user} --policy ${opts.policy} --json`,
                        reason: "Read back the resulting balance.",
                    },
                ],
            });
        });

    leafCommand(group, "delete", "destructive")
        .description("Delete a balance assignment. The API requires a note.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 timeoff balance-assignment delete --id ba_123 --user \"Ana Kovac\" \\\n" +
                "      --policy Vacation --note \"Correcting overage\"\n",
        )
        .requiredOption("--id <id>", "Balance assignment ID.")
        .requiredOption("--user <name|id>", "Name, email or ID of the person.")
        .requiredOption("--policy <name|id>", "Time-off policy name or ID.")
        .requiredOption("--note <text>", "Note explaining the deletion. The API rejects an empty note.")
        .action(async function (this: Command, opts) {
            if (typeof opts.note !== "string" || opts.note.trim() === "") {
                throw new UsageError(
                    "--note must be a non-empty note: the API rejects an empty note on balance-assignment delete.",
                );
            }
            const { client, workspaceId, output } = await resolveContext(this, services);
            await resolveOptions(client, workspaceId, opts);
            await dispatchedWrite(this, () => client.balanceAssignment.deleteBalanceAssignment({
                workspaceId,
                userId: opts.user,
                policyId: opts.policy,
                balanceAssignmentId: opts.id,
                body: { note: opts.note },
            }));
            printDeleted(output, {
                action: "timeoff.balance-assignment.delete",
                entity: "balance_assignment",
                id: opts.id,
                ids: { balanceAssignmentId: opts.id, userId: opts.user, policyId: opts.policy },
                list: `timeoff balance-assignment list --user ${opts.user} --policy ${opts.policy}`,
            });
        });
}
