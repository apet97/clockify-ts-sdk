import { createInterface } from "node:readline";

import { signalExitCode } from "./interrupts.js";
import { AlreadyReportedError, terminalSafe, type OutputOptions } from "./output.js";

/** Of the deletes that first take an active record out of use. */
export const YES_FLAG = ["--yes", "Do not ask before an active record is deleted."] as const;
export const YES_HELP =
    "\nOn a terminal the command asks before it deletes an active record. It does not ask with --yes, with --json or\n" +
    "--output ndjson, or when standard input or standard error is not a terminal, as in a script.\n";

/** Asks the person at the terminal. Everything but yes ends the command before its first write. A script is never asked. */
export async function confirmDelete(question: string, { yes }: { yes?: boolean }, { mode }: OutputOptions): Promise<void> {
    if (yes || mode === "json" || mode === "ndjson" || !process.stdin.isTTY || !process.stderr.isTTY) return;
    const reader = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
    const answer = await new Promise<string>((resolve, reject) => {
        reader.once("SIGINT", () => {
            reject(new AlreadyReportedError(signalExitCode("SIGINT")));
        });
        reader.once("close", () => {
            resolve("");
        });
        reader.question(`${terminalSafe(question)} [y/N] `, resolve);
    }).finally(() => {
        reader.close();
    });
    if (/^y(es)?$/i.test(answer.trim())) return;
    console.error("Nothing was changed or deleted.");
    throw new AlreadyReportedError(1);
}
