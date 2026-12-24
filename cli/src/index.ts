#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { Argument, Command } from "commander";

import { buildClient } from "./client.js";
import { isClosedPipeError } from "./closed-pipe.js";
import { registerApiCommand } from "./commands/api.js";
import { registerApprovalsCommand } from "./commands/approvals.js";
import { registerAuditLogCommand } from "./commands/auditlog.js";
import { registerAuthCommand } from "./commands/auth.js";
import { registerBatchCommand } from "./commands/batch.js";
import { registerChangesCommands } from "./commands/changes.js";
import { registerClientsCommand } from "./commands/clients.js";
import { registerDoctorCommand } from "./commands/doctor.js";
import { registerEntriesCommand } from "./commands/entries.js";
import { registerExpensesCommand } from "./commands/expenses.js";
import { registerInvoicesCommand } from "./commands/invoices.js";
import { leafCommand } from "./commands/leaf-command.js";
import { registerLogCommand } from "./commands/log.js";
import { registerCommandsCommand } from "./commands/manifest.js";
import { registerOperationsCommand } from "./commands/operations.js";
import { registerProjectsCommand } from "./commands/projects.js";
import { registerReportsCommand } from "./commands/reports.js";
import { registerSchedulingCommand } from "./commands/scheduling.js";
import { registerSharedReportsCommand } from "./commands/sharedReports.js";
import { registerSkillCommand } from "./commands/skill.js";
import { registerStartCommand } from "./commands/start.js";
import { registerStatusCommand } from "./commands/status.js";
import { registerStopCommand } from "./commands/stop.js";
import { registerTagsCommand } from "./commands/tags.js";
import { registerTasksCommand } from "./commands/tasks.js";
import { registerTimeOffCommand } from "./commands/timeoff.js";
import type { Services } from "./commands/types.js";
import { registerUsersCommand } from "./commands/users.js";
import { registerWebhooksCommand } from "./commands/webhooks.js";
import { COMPLETION_SHELLS, parseCompletionShell, renderCompletion } from "./completions.js";
import { loadConfig, requireProfileName } from "./config.js";
import { reportFailure } from "./failure.js";
import { askedOutput, parseFields, parseOutputMode, refuseEmptyValues, resolveFlags, resolveFlagsSafe } from "./flags.js";
import { PACKAGE_VERSION } from "./generated/version.js";
import { printData } from "./output.js";
import { outputWasAbandoned, writeFilesInFull } from "./stdout.js";

const STDERR_FLUSH_TIMEOUT_MS = 3_000;

const defaultServices: Services = {
    loadConfig,
    buildClient,
};

export function buildProgram(services: Services = defaultServices): Command {
    const program = new Command();
    program
        .name("clockify115")
        .description("Clockify CLI from @apet97/clockify115-cli, built on @apet97/clockify115-sdk.")
        .version(PACKAGE_VERSION)
        .option("--workspace <id>", "Clockify workspace ID (or CLOCKIFY_WORKSPACE_ID env var).")
        .option(
            "--base-url <url>",
            "Override Clockify API base URL (or CLOCKIFY_BASE_URL env var). Only a Clockify host or a loopback host is accepted; arbitrary hosts are rejected.",
        )
        .option(
            "--region <name>",
            "Clockify routing region: global, eu, us, uk, au, or developer (or CLOCKIFY_REGION env var). Mutually exclusive with --base-url.",
        )
        .option(
            "--subdomain <label>",
            "Workspace subdomain for reports routing; requires --region eu/us/uk/au (or CLOCKIFY_SUBDOMAIN env var).",
        )
        .option("--profile <name>", "Profile from `clk115 auth login` (or CLOCKIFY_PROFILE env var).", requireProfileName)
        .option("--json", "Emit machine-readable JSON instead of human-friendly tables.", false)
        .option("--output <mode>", "Output mode: table, json, ndjson, or csv.", parseOutputMode)
        .option("--fields <list>", "Comma-separated fields to print, in that order; dots reach nested fields.", parseFields)
        .option("--compact", "Print compact JSON without indentation (implies --output json).", false)
        .option(
            "--select <path>",
            "Select a dot-path before printing JSON or NDJSON (implies --output json).",
        )
        .option("--no-color", "Disable ANSI color output (NO_COLOR and FORCE_COLOR are also honored).");

    registerApiCommand(program, services);
    registerOperationsCommand(program, services);
    registerBatchCommand(program, services);
    registerChangesCommands(program, services);
    registerStatusCommand(program, services);
    registerAuthCommand(program, services);
    registerDoctorCommand(program, services);
    registerStartCommand(program, services);
    registerStopCommand(program, services);
    registerLogCommand(program, services);
    registerEntriesCommand(program, services);
    registerProjectsCommand(program, services);
    registerClientsCommand(program, services);
    registerTasksCommand(program, services);
    registerTagsCommand(program, services);
    registerWebhooksCommand(program, services);
    registerInvoicesCommand(program, services);
    registerExpensesCommand(program, services);
    registerTimeOffCommand(program, services);
    registerSchedulingCommand(program, services);
    registerAuditLogCommand(program, services);
    registerReportsCommand(program, services);
    registerSharedReportsCommand(program, services);
    registerUsersCommand(program, services);
    registerApprovalsCommand(program, services);

    registerCommandsCommand(program, services);
    registerSkillCommand(program, services);

    leafCommand(program, "completion", "read")
        .addArgument(
            new Argument("[shell]", "Shell to generate completion for: zsh, bash, or fish.")
                .choices(COMPLETION_SHELLS)
                .argParser(parseCompletionShell)
                .default("zsh"),
        )
        .description("Print shell completion script for zsh, bash, or fish.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 completion zsh > ~/.zfunc/_clk115\n" +
                "  $ clk115 completion bash\n" +
                "\nFor zsh, the directory must exist and be in `fpath` before `compinit` runs in ~/.zshrc.\n",
        )
        .action((shell: string) => {
            const output = resolveFlags(program);
            const script = renderCompletion(parseCompletionShell(shell), program);
            if (output.mode === "json" || output.mode === "ndjson") printData(script, output);
            else console.log(script);
        });

    // The help command that commander adds reads one word, so it printed the help of the group for `help projects delete`.
    leafCommand(program, "help", "read")
        .argument("[command...]", "The command, such as `projects delete`.")
        .description("Print the help of a command.")
        .addHelpText("after", "\nExamples:\n" + "  $ clk115 help projects delete\n")
        .action((words: string[]) => {
            let shown: Command = program;
            for (const word of words) {
                const next = shown.commands.find((command) => command.name() === word);
                if (next === undefined) shown.error(`error: unknown command '${word}'`, { code: "commander.unknownCommand" });
                shown = next;
            }
            shown.outputHelp();
        });

    return program;
}

export async function main(argv: string[], services: Services = defaultServices): Promise<number> {
    const program = buildProgram(services);
    let active: Command | undefined;
    let output = () => askedOutput(argv);
    const prepare = (cmd: Command): void => {
        cmd.exitOverride();
        cmd.configureOutput({
            outputError: () => {
                active = cmd;
            },
        });
        // For `projects help nope` commander prints the help of the group as an error and does not name the word.
        cmd.addHelpText("before", ({ error }) => {
            const [first, word] = cmd.args;
            if (error && first === "help" && word) cmd.error(`error: unknown command '${word}'`, { code: "commander.unknownCommand" });
            return "";
        });
        for (const sub of cmd.commands) prepare(sub);
    };
    prepare(program);
    program.hook("preAction", (_root, actionCommand) => {
        active = actionCommand;
        output = () => resolveFlagsSafe(program);
        refuseEmptyValues(program);
        refuseEmptyValues(actionCommand);
    });
    try {
        await program.parseAsync(argv);
        return 0;
    } catch (err) {
        return reportFailure(err, output(), active);
    }
}

function isDirectInvocation(argv1: string | undefined): boolean {
    if (argv1 === undefined) return false;
    try {
        return pathToFileURL(realpathSync(argv1)).href === import.meta.url;
    } catch {
        return false;
    }
}

function leaveAfterStderr(): void {
    const leave = () => {
        process.exit();
    };
    process.stderr.write("", leave);
    setTimeout(leave, STDERR_FLUSH_TIMEOUT_MS);
}

if (isDirectInvocation(process.argv[1])) {
    writeFilesInFull();
    process.stderr.on("error", () => undefined);
    process.stdout.on("error", (err: NodeJS.ErrnoException) => {
        if (isClosedPipeError(err) || process.exitCode === 1) return;
        console.error(`fatal: the output could not be written: ${err.message}`);
        process.exitCode = 1;
    });
    main(process.argv).then(
        (code) => {
            process.exitCode ||= code;
            if (outputWasAbandoned()) leaveAfterStderr();
        },
        (err: unknown) => {
            console.error(`fatal: ${err instanceof Error ? err.message : String(err)}`);
            process.exitCode = 1;
        },
    );
}
