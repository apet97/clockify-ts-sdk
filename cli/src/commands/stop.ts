/**
 * `clk115 stop` — stop the running timer for the current user.
 */
import type { Command } from "commander";


import { printReceipt } from "../receipt.js";
import { dispatchedWrite } from "../write-outcome.js";

import { requireCurrentUserId, resolveContext } from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import type { Registrar } from "./types.js";

type CliTimerStopState =
    | { readonly kind: "idle" }
    | { readonly kind: "running"; readonly entry: { id: string; userId: string } };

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

            // The dedicated /stop route (timeEntries.stopTimer) is dead (404 code 3000);
            // look the caller's running entry up, then stop it through the bound bare
            // route (timeEntries.updateForUser with { end }). Looking up first means we
            // never report "no timer was running" while a real timer keeps ticking. The
            // lookup is self-scoped: the workspace-wide in-progress list 403s (code 501)
            // for non-admins when the workspace sets onlyAdminsSeeAllTimeEntries.
            let timerState: CliTimerStopState = { kind: "idle" };
            // Wire-shaped: a mocked or partial entry may omit timeInterval.
            const entries: ReadonlyArray<{ id?: string; userId?: string; timeInterval?: { end?: string | null } }> =
                await client.timeEntries.listForUser({
                    workspaceId,
                    userId,
                    "in-progress": true,
                    "page-size": 1,
                });
            const running = entries.find(
                (entry) => entry.userId === userId && entry.id && entry.timeInterval?.end == null,
            );
            if (running?.id && running.userId) {
                timerState = { kind: "running", entry: { id: running.id, userId: running.userId } };
            }
            if (timerState.kind === "idle") {
                // Emit a receipt on the no-op arm too, so a script switching on
                // `payload.action === "timer.stop"` sees the same shape either way.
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
            const entry = stopped as { id?: string; description?: string; timeInterval?: { duration?: string } };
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
                    next: [{ command: "clk115 entries list --json", reason: "Review the stopped entry." }],
                },
                output,
            );
        });
};
