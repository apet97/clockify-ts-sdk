import type { Argument, Command, Option } from "commander";

import { resolveFlags } from "../flags.js";
import { PACKAGE_VERSION } from "../generated/version.js";
import { fixedColumns, printObject, printRecords } from "../output.js";

import { collectClassifiedLeaves, leafCommand } from "./leaf-command.js";
import type { Registrar } from "./types.js";

function describeOption({ flags, long, description, mandatory, defaultValue, argChoices, variadic, required, optional }: Option) {
    const parameter = required ? "required" : optional ? "optional" : "none";
    return {
        name: long ?? flags,
        flags,
        description,
        required: mandatory,
        value: parameter,
        ...(variadic && { variadic }),
        ...(argChoices && { choices: argChoices }),
        ...(defaultValue !== undefined && { default: defaultValue as unknown }),
    };
}

function describeArgument(argument: Argument) {
    return {
        name: argument.name(),
        description: argument.description,
        required: argument.required,
        ...(argument.variadic && { variadic: true }),
        ...(argument.argChoices && { choices: argument.argChoices }),
        ...(argument.defaultValue !== undefined && { default: argument.defaultValue as unknown }),
    };
}

export function commandManifest(program: Command) {
    return {
        name: program.name(),
        version: PACKAGE_VERSION,
        exitCodes: {
            0: "success",
            1: "runtime or API error",
            2: "usage error; nothing was changed",
            129: "interrupted (SIGHUP)",
            130: "interrupted (SIGINT)",
            143: "interrupted (SIGTERM)",
        },
        globalOptions: program.options.map(describeOption),
        commands: collectClassifiedLeaves(program).map(({ path, risk, command }) => ({
            command: path.join(" "),
            risk,
            description: command.description(),
            arguments: command.registeredArguments.map(describeArgument),
            options: command.options.map(describeOption),
        })),
    };
}

export const registerCommandsCommand: Registrar = (program) => {
    leafCommand(program, "commands", "read")
        .description("List every command with its arguments, options and risk, for scripts and agents.")
        .addHelpText("after", "\nExamples:\n" + "  $ clk115 commands\n" + "  $ clk115 commands --json --select commands.command\n")
        .action(function (this: Command) {
            const output = resolveFlags(program);
            const manifest = commandManifest(program);
            const rows = manifest.commands.map(({ command, risk, description }) => ({ command, risk, description }));
            if (output.mode === "json" || output.mode === "ndjson") printObject(manifest, fixedColumns(Object.keys(manifest), output));
            else printRecords(rows, fixedColumns(["command", "risk", "description"], output));
        });
};
