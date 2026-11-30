/**
 * `clk115 start [description]` — start a running timer. Optional
 * --project / --task / --tag flags resolve names to IDs via list
 * queries so the user does not have to keep IDs at hand.
 */
import { type ClockifyApi, type ClockifyRequestBody } from "clockify-sdk-ts-115/requests";
import type { Command } from "commander";

import { UsageError } from "../failure.js";
import { printReceipt } from "../receipt.js";
import { dispatchedWrite } from "../write-outcome.js";

import { resolveContext } from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import { resolveProjectId, resolveTaskId, resolveTagIds } from "./resolve-refs.js";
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
            "Start a running time entry. Resolves project/task/tag names to IDs automatically.",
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
        .option("--billable", "Mark the entry as billable.", false)
        .action(async function (this: Command, description: string | undefined, opts: StartOpts) {
            if (opts.task && !opts.project) {
                throw new UsageError(
                    "--task requires --project: a task can only be resolved within a project.",
                );
            }
            const { client, workspaceId, output } = await resolveContext(this, services);

            const projectId = opts.project
                ? await resolveProjectId(client, workspaceId, opts.project)
                : undefined;
            const taskId =
                opts.task && projectId
                    ? await resolveTaskId(client, workspaceId, projectId, opts.task)
                    : undefined;
            const tagIds = opts.tag
                ? await resolveTagIds(client, workspaceId, opts.tag)
                : undefined;

            const body: ClockifyRequestBody<ClockifyApi.CreateTimeEntryRequest> = {
                start: new Date().toISOString(),
            };
            if (description) body.description = description;
            if (projectId) body.projectId = projectId;
            if (taskId) body.taskId = taskId;
            if (tagIds && tagIds.length > 0) body.tagIds = tagIds;
            if (opts.billable) body.billable = true;

            const req: ClockifyApi.CreateTimeEntryRequest = { workspaceId, body };
            const created = await dispatchedWrite(this, client.timeEntries.create(req));
            const entry = created as {
                id?: string;
                description?: string;
                projectId?: string | null;
                timeInterval?: { start?: string };
            };
            const data = {
                id: entry.id ?? "",
                description: entry.description ?? "",
                projectId: entry.projectId ?? "",
                startedAt: entry.timeInterval?.start ?? body.start,
            };
            printReceipt(
                {
                    ok: true,
                    action: "timer.start",
                    entity: "time_entry",
                    ids: { entryId: data.id },
                    data,
                    changed: { created: [{ type: "time_entry", id: data.id }] },
                    next: [{ command: "clk115 stop --json", reason: "Stop this running timer." }],
                },
                output,
            );
        });
};
