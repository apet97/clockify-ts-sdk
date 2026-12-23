import { type ClockifyApi, type ClockifyRequestBody } from "@apet97/clockify115-sdk/requests";
import { findRunningEntry } from "@apet97/clockify115-sdk/timer";
import type { Command } from "commander";

import { GuidedFailure, UsageError } from "../failure.js";
import { followUpCommand, printReceipt } from "../receipt.js";
import { dispatchedWrite } from "../write-outcome.js";

import { requireCurrentUserId, resolveContext } from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import { entryRefs } from "./resolve-refs.js";
import type { Registrar } from "./types.js";

interface StartOpts {
    project?: string;
    task?: string;
    tag?: string[];
    billable?: boolean;
}

export const registerStartCommand: Registrar = (program, services) => {
    leafCommand(program, "start", "write")
        .description(
            "Start a running time entry. Clockify then ends the timer that runs. Resolves project/task/tag names to IDs automatically.",
        )
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 start \"Writing docs\"\n" +
                "  $ clk115 start \"Fix bug\" --project Website --tag urgent --billable\n",
        )
        .argument("[description]", "Description for the time entry.")
        .option("-p, --project <name>", "Project name or ID.")
        .option("-t, --task <name>", "Task name or ID.")
        .option("--tag <name...>", "Tag name(s) or ID(s). Repeat the flag for multiple tags.")
        .option("--billable", "Mark the entry as billable. Without a flag it is billable when its project is, and its task if it has one.")
        .option("--no-billable", "Mark the entry as not billable.")
        .action(async function (this: Command, description: string | undefined, opts: StartOpts) {
            if (opts.task && !opts.project) {
                throw new UsageError(
                    "--task requires --project: a task can only be resolved within a project.",
                );
            }
            const { client, workspaceId, output } = await resolveContext(this, services);
            const refs = await entryRefs(client, workspaceId, opts);
            const body: ClockifyRequestBody<ClockifyApi.CreateTimeEntryRequest> = {
                start: new Date().toISOString(),
                ...(description ? { description } : {}),
                ...refs,
            };

            const req: ClockifyApi.CreateTimeEntryRequest = { workspaceId, body };
            // Clockify ends the running timer when another one starts, and the user can start one during a pause.
            const noneRuns = async () => {
                const running = await findRunningEntry(client, { workspaceId, userId: await requireCurrentUserId(client) });
                if (!running) return;
                throw new GuidedFailure(
                    `Entry ${running.id} runs now, and a start would end it. The new timer was not started.`,
                    `See it with \`${followUpCommand("clk115 status --json", output)}\`. If the new timer should replace it, repeat the command.`,
                    { cause: new Error("another timer is running") },
                );
            };
            const created = await dispatchedWrite(this, () => client.timeEntries.create(req), noneRuns);
            const data = {
                id: created.id ?? "",
                description: created.description ?? "",
                projectId: created.projectId ?? "",
                billable: created.billable ?? false,
                startedAt: created.timeInterval?.start ?? body.start,
            };
            printReceipt(
                {
                    ok: true,
                    action: "timer.start",
                    entity: "time_entry",
                    ids: { entryId: data.id },
                    data,
                    changed: { created: [{ type: "time_entry", id: data.id }] },
                    next: [{ command: `clk115 stop --id ${data.id} --json`, reason: "Stop this running timer." }],
                },
                output,
            );
        });
};
