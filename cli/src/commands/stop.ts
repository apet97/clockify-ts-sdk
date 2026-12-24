import { entryLacks, findRunningEntry, refusedEntryFields, requiredEntryFields, type RequiredEntryField } from "@apet97/clockify115-sdk/timer";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";
import type { Command } from "commander";

import { GuidedFailure, UsageError } from "../failure.js";
import { printWarning, type OutputOptions } from "../output.js";
import { followUpCommand, printReceipt, stopCommand } from "../receipt.js";
import { checkedWrite, dispatchedWrite, replacingWrite } from "../write-outcome.js";

import { requireCurrentUserId, resolveContext } from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import { resolveProjectId, resolveTagIds, resolveTaskId } from "./resolve-refs.js";
import type { Registrar } from "./types.js";

function fieldList(fields: readonly RequiredEntryField[]): string {
    const named = fields.map((field) => `a ${field}`);
    return named.length > 1 ? `${named.slice(0, -1).join(", ")} and ${named.at(-1)}` : (named[0] ?? "");
}

async function refusedStop(
    err: unknown,
    entry: Parameters<typeof entryLacks>[1] & { id: string },
    required: () => Promise<RequiredEntryField[]>,
    output: OutputOptions,
): Promise<GuidedFailure | undefined> {
    const refused = refusedEntryFields(err);
    if (refused.length === 0) return undefined;
    const missing = entryLacks([...refused, ...(await required().catch(() => []))], entry);
    if (missing.length === 0) {
        // Clockify gives the same answer for a project that was archived after the start (live-open-entries-and-projects.json rows 14 and 23).
        const field = refused.join(" and ");
        return new GuidedFailure(
            `Clockify did not stop the timer: the ${field} of entry ${entry.id} is archived or done. The timer still runs.`,
            `Set another ${field} and stop the timer in one step: \`${followUpCommand(stopCommand(refused, entry.id), output)}\`. Or have a manager restore the old one, then stop the timer again.`,
            { cause: err },
        );
    }
    const command = followUpCommand(stopCommand(missing, entry.id), output);
    return new GuidedFailure(
        `This workspace requires ${fieldList(missing)} on every time entry, so the timer was not stopped.`,
        `Set ${missing.length > 1 ? "them" : "it"} and stop the timer in one step: \`${command}\`. The rule is "Time entry required fields" (Workspace settings > Time tracking); only a workspace owner or admin can change it.`,
        { cause: err },
    );
}

export const registerStopCommand: Registrar = (program, services) => {
    leafCommand(program, "stop", "write")
        .description("Stop the running timer for the current user, optionally setting fields the workspace requires first.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 stop\n" +
                "  $ clk115 stop --tag Billable --description 'Release notes'\n" +
                "  $ clk115 stop --id 64c777ddd3fcab07cfbb210c\n" +
                "  $ clk115 stop --json\n",
        )
        .option("--id <entryId>", "Stop the timer only if it is this entry; nothing is changed when another timer runs.")
        .option("-p, --project <name>", "Set this project (name or ID) on the entry before stopping it.")
        .option("-t, --task <name>", "Set this task (name or ID) on the entry before stopping it.")
        .option("--tag <name...>", "Set these tags (names or IDs) on the entry before stopping it.")
        .option("-d, --description <text>", "Set this description on the entry before stopping it.")
        .action(async function (this: Command, opts: { id?: string; project?: string; task?: string; tag?: string[]; description?: string }) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            const userId = await requireCurrentUserId(client);

            const running = await findRunningEntry(client, { workspaceId, userId });
            if (running === undefined) {
                printReceipt(
                    {
                        ok: true,
                        action: "timer.stop",
                        entity: "time_entry",
                        ids: {},
                        data: { message: "no timer was running" },
                        changed: {},
                        next: [{ command: "clk115 start --json", reason: "Start a timer." }],
                    },
                    output,
                );
                return;
            }

            const otherTimer = (expected: string) => new GuidedFailure(
                `The running timer is not entry ${expected}, so nothing was stopped.`,
                `See the running timer with \`${followUpCommand("clk115 status --json", output)}\`, then stop it by its own ID.`,
                { cause: new Error("another timer is running") },
            );
            if (opts.id !== undefined && running.id !== opts.id) throw otherTimer(opts.id);
            // Clockify stops whatever timer runs when the request arrives, and the user can start another one during a pause.
            const stillRunning = async () => {
                const now = await findRunningEntry(client, { workspaceId, userId });
                if (now?.id !== running.id) throw otherTimer(running.id);
                return now;
            };

            const warnings: string[] = [];
            let entry: Parameters<typeof entryLacks>[1] & { id: string } = running;
            if ([opts.project, opts.task, opts.tag, opts.description].some((value) => value !== undefined)) {
                const projectId = opts.project === undefined ? undefined : await resolveProjectId(client, workspaceId, opts.project);
                const taskProject = projectId ?? running.projectId;
                if (opts.task !== undefined && !taskProject) {
                    throw new UsageError("--task needs --project: the running entry has no project to find the task in.");
                }
                const taskId = opts.task === undefined || !taskProject ? undefined : await resolveTaskId(client, workspaceId, taskProject, opts.task);
                const tagIds = opts.tag === undefined ? undefined : await resolveTagIds(client, workspaceId, opts.tag);
                const build = (current: typeof running) =>
                    timeEntryUpdate.body(current, { projectId, taskId, tagIds, description: opts.description });
                let latest = build(running);
                const repaired = await replacingWrite(
                    this,
                    async () => latest = build(await stillRunning()),
                    (body) => client.timeEntries.update({ workspaceId, timeEntryId: running.id, body }),
                    latest,
                );
                entry = { ...latest, ...repaired, id: running.id };
                // For a member or a team manager Clockify drops an archived tag that the timer had already, and answers 200.
                const dropped = Array.isArray(repaired.tagIds) || repaired.tagIds === null ? (latest.tagIds ?? []).filter((id) => !repaired.tagIds?.includes(id)) : [];
                if (dropped.length > 0) warnings.push(`Clockify removed tags that the update sent: ${dropped.join(", ")}. For a member or a team manager it drops an archived tag.`);
                for (const warning of warnings) printWarning(warning, output);
            }

            const end = new Date().toISOString();
            const required = async () => requiredEntryFields((await client.workspaces.get({ workspaceId })).workspaceSettings);
            const stop = () => client.timeEntries.updateForUser({ workspaceId, userId, end });
            const check = async () => { await stillRunning(); };
            // The update of the fields can have waited for the rate limit, so the timer is read again before the stop.
            const stopped = await (entry === running ? dispatchedWrite(this, stop, check) : checkedWrite(this, check, stop)).catch(async (err: unknown) => {
                throw (await refusedStop(err, entry, required, output)) ?? err;
            });
            const data = {
                ...stopped,
                id: stopped.id ?? running.id,
                description: stopped.description ?? "",
                duration: stopped.timeInterval?.duration ?? "",
            };
            printReceipt(
                {
                    ok: true,
                    action: "timer.stop",
                    entity: "time_entry",
                    ids: { entryId: data.id },
                    data,
                    changed: { updated: [{ type: "time_entry", id: data.id }] },
                    warnings,
                    next: [{ command: `clk115 entries get-many --ids ${data.id} --json`, reason: "Review the stopped entry." }],
                },
                output,
            );
        });
};
