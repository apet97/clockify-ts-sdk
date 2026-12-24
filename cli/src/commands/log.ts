import { type ClockifyApi, type ClockifyRequestBody } from "@apet97/clockify115-sdk/requests";
import type { Command } from "commander";

import { parseDuration } from "../duration.js";
import { UsageError } from "../failure.js";
import { dispatchedWrite } from "../write-outcome.js";

import { accountTimes, LOCAL_TIME_HELP, printWrote, requireTime, resolveContext } from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import { entryRefs } from "./resolve-refs.js";
import type { Registrar } from "./types.js";

interface LogOpts {
    project?: string;
    task?: string;
    tag?: string[];
    billable?: boolean;
    end?: string;
}

export const registerLogCommand: Registrar = (program, services) => {
    leafCommand(program, "log", "write")
        .description("Log a finished time entry. Duration accepts 1h30m / 90m / PT1H30M.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 log 1h30m \"Client call\"\n" +
                "  $ clk115 log 45m \"Code review\" --project Website --billable\n" +
                "  $ clk115 log 1h \"Planning\" --end 2026-06-22T17:00\n",
        )
        .argument("<duration>", "Duration like '1h30m', '45m', or ISO 8601 'PT1H30M'. A plain number is minutes: 8 is 8 minutes, 8h is 8 hours.")
        .argument("<description>", "What you worked on.")
        .option("-p, --project <name|id>", "Project name or ID.")
        .option("-t, --task <name|id>", "Task name or ID.")
        .option("--tag <name|id...>", "Tag name(s) or ID(s). Repeat the flag for multiple tags.")
        .option("--billable", "Mark the entry as billable. Without a flag it is billable when its project is, and its task if it has one.")
        .option("--no-billable", "Mark the entry as not billable.")
        .option("--end <time>", `When the work ended: HH:mm for today, ${LOCAL_TIME_HELP}. Defaults to now.`)
        .action(async function (
            this: Command,
            duration: string,
            description: string,
            opts: LogOpts,
        ) {
            if (opts.task && !opts.project) {
                throw new UsageError(
                    "--task requires --project: a task entry must be scoped to its project.",
                );
            }
            const seconds = parseDuration(duration);
            const endInput = requireTime(opts.end ?? new Date().toISOString(), "end", { bare: true });
            const { client, workspaceId, output } = await resolveContext(this, services);
            const endMs = Date.parse((await accountTimes({ end: endInput }, client)).end);
            const endIso = new Date(endMs).toISOString();
            const startIso = new Date(endMs - seconds * 1000).toISOString();
            const body: ClockifyRequestBody<ClockifyApi.CreateTimeEntryRequest> = {
                start: startIso,
                end: endIso,
                description,
                ...(await entryRefs(client, workspaceId, opts)),
            };

            const req: ClockifyApi.CreateTimeEntryRequest = { workspaceId, body };
            const created = await dispatchedWrite(this, () => client.timeEntries.create(req));
            const data = {
                id: created.id ?? "",
                description: created.description ?? "",
                duration: created.timeInterval?.duration ?? "",
                billable: created.billable ?? false,
                start: startIso,
                end: endIso,
            };
            printWrote(output, {
                action: "entries.log",
                entity: "time_entry",
                verb: "created",
                ids: { entryId: data.id },
                data,
                ref: { id: data.id },
                next: [
                    {
                        command: `clk115 entries get-many --ids ${data.id} --json`,
                        reason: "Verify the entry as Clockify stored it.",
                    },
                ],
            });
        });
};
