import type { Command } from "commander";

import { leafCommand } from "./leaf-command.js";
import type { Registrar } from "./types.js";

function unknownCommand(command: Command, word: string): never {
    return command.error(`error: unknown command '${word}'`, { code: "commander.unknownCommand" });
}

/** The help command that commander adds reads one word, so it printed the help of the group for `help projects delete`. */
export const registerHelpCommand: Registrar = (program) => {
    leafCommand(program, "help", "read")
        .argument("[command...]", "The command, such as `projects delete`.")
        .description("Print the help of a command.")
        .addHelpText("after", "\nExamples:\n  $ clk115 help projects delete\n")
        .action((words: string[]) => {
            let shown = program;
            for (const word of words) shown = shown.commands.find((command) => command.name() === word) ?? unknownCommand(shown, word);
            shown.outputHelp();
        });
};

/** For `projects help nope` commander prints the help of the group as an error and does not name the word. */
export function refuseUnknownHelp(command: Command): void {
    command.addHelpText("before", ({ error }) => {
        const [first, word] = command.args;
        if (error && first === "help" && word) unknownCommand(command, word);
        return "";
    });
}
