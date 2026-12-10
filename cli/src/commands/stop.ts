import { findRunningEntry } from "@apet97/clockify115-sdk/timer";
import type { Command } from "commander";

import { printReceipt } from "../receipt.js";
import { dispatchedWrite } from "../write-outcome.js";

import { requireCurrentUserId, resolveContext } from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import type { Registrar } from "./types.js";

export const registerStopCommand: Registrar = (program, services) => {
    leafCommand(program, "stop", "write")
        .description("Stop the running timer for the current user.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 stop\n" +
                "  $ clk115 stop --json\n",
        )
        .action(async function (this: Command) {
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

            const end = new Date().toISOString();
            const stopped = await dispatchedWrite(this, client.timeEntries.updateForUser({ workspaceId, userId, end }));
            const entry: { id?: string; description?: string; timeInterval?: { duration?: string } } = stopped;
            const data = {
                ...entry,
                id: entry.id ?? "",
                description: entry.description ?? "",
                duration: entry.timeInterval?.duration ?? "",
            };
            printReceipt(
                {
                    ok: true,
                    action: "timer.stop",
                    entity: "time_entry",
                    ids: { entryId: data.id },
                    data,
                    changed: { updated: [{ type: "time_entry", id: data.id }] },
                    next: [{ command: `clk115 entries get-many --ids ${data.id} --json`, reason: "Review the stopped entry." }],
                },
                output,
            );
        });
};
