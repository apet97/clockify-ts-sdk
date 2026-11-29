#!/usr/bin/env node
/**
 * @apet97/clockify-cli-115 entrypoint. Wires every command, parses global
 * flags, and routes errors through a single exit handler so the
 * process exit code reflects success or failure consistently.
 * Unknown commands (commander.unknownCommand) and unknown options
 * return exit code 2 to match the documented usage-error contract.
 */
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { Argument, Command } from "commander";

import { buildClient } from "./client.js";
import { isClosedPipeError } from "./closed-pipe.js";
import { registerApiCommand } from "./commands/api.js";
import { registerApprovalsCommand } from "./commands/approvals.js";
import { registerAuditLogCommand } from "./commands/auditlog.js";
import { registerClientsCommand } from "./commands/clients.js";
import { registerDoctorCommand } from "./commands/doctor.js";
import { registerEntriesCommand } from "./commands/entries.js";
import { registerExpensesCommand } from "./commands/expenses.js";
import { registerInvoicesCommand } from "./commands/invoices.js";
import { leafCommand } from "./commands/leaf-command.js";
import { registerLogCommand } from "./commands/log.js";
import { registerProjectsCommand } from "./commands/projects.js";
import { registerReportsCommand } from "./commands/reports.js";
import { registerSchedulingCommand } from "./commands/scheduling.js";
import { registerSharedReportsCommand } from "./commands/sharedReports.js";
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
import { loadConfig } from "./config.js";
import { reportFailure } from "./failure.js";
import { parseOutputMode, resolveFlags, resolveFlagsSafe } from "./flags.js";
import { PACKAGE_VERSION } from "./generated/version.js";
import { printJson } from "./output.js";

export { globalFlags, resolveFlags } from "./flags.js";

const defaultServices: Services = {
    loadConfig,
    buildClient,
};

/**
 * Build the commander program. Exposed for tests; the real binary
 * just calls `main(process.argv)`.
 */
export function buildProgram(services: Services = defaultServices): Command {
    const program = new Command();
    program
        .name("clockify115")
        .description("Clockify CLI from @apet97/clockify-cli-115, built on clockify-sdk-ts-115.")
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
        .option("--json", "Emit machine-readable JSON instead of human-friendly tables.", false)
        .option("--output <mode>", "Output mode: table, json, or ndjson.", parseOutputMode)
        .option("--compact", "Print compact JSON without indentation (implies --output json).", false)
        .option(
            "--select <path>",
            "Select a dot-path before printing JSON or NDJSON (implies --output json).",
        )
        .option("--no-color", "Disable ANSI color output (NO_COLOR and FORCE_COLOR are also honored).");

    registerApiCommand(program, services);
    registerStatusCommand(program, services);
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
                "  $ clk115 completion zsh >> ~/.zshrc\n" +
                "  $ clk115 completion bash\n",
        )
        .action((shell: string) => {
            const output = resolveFlags(program);
            const script = renderCompletion(parseCompletionShell(shell), program);
            if (output.mode === "table") console.log(script);
            else printJson(script, output);
        });

    return program;
}

/**
 * Run one CLI invocation and return its exit code (see failure.ts for the
 * 0 / 1 / 2 contract). Never throws and never calls `process.exit`.
 */
export async function main(argv: string[], services: Services = defaultServices): Promise<number> {
    const program = buildProgram(services);
    // The command that was parsing or running when the invocation failed; it
    // names the `--help` to run in the usage hint.
    let active: Command | undefined;
    // Both settings are copied into children at `.command()` time, so they must
    // be applied to every node of the already-built tree. Without exitOverride
    // a usage error in a child calls process.exit() raw; without the output
    // override commander writes its own prose error to stderr, which would
    // precede (and in --json mode corrupt) the single report from reportFailure.
    const prepare = (cmd: Command): void => {
        cmd.exitOverride();
        cmd.configureOutput({
            outputError: () => {
                active = cmd;
            },
        });
        for (const sub of cmd.commands) prepare(sub);
    };
    prepare(program);
    program.hook("preAction", (_root, actionCommand) => {
        active = actionCommand;
    });
    try {
        await program.parseAsync(argv);
        return 0;
    } catch (err) {
        return reportFailure(err, resolveFlagsSafe(program), active);
    }
}

function isDirectInvocation(argv1: string | undefined): boolean {
    if (argv1 === undefined) return false;
    try {
        // npm bins are symlinks to dist/index.js, so compare their real target
        // instead of treating every consumer file named index.js as this CLI.
        return pathToFileURL(realpathSync(argv1)).href === import.meta.url;
    } catch {
        return false;
    }
}

// Run only when this exact module is the resolved process entrypoint.
if (isDirectInvocation(process.argv[1])) {
    // `clk115 … | head -1` closes the pipe while output is still being written.
    // console.log already ignores that; this covers direct stream writes
    // (commander's help, config warnings) so a closed reader is never a crash.
    for (const stream of [process.stdout, process.stderr]) {
        stream.on("error", (err: NodeJS.ErrnoException) => {
            if (!isClosedPipeError(err)) throw err;
        });
    }
    main(process.argv).then(
        (code) => {
            process.exitCode = code;
        },
        (err: unknown) => {
            console.error(`fatal: ${err instanceof Error ? err.message : String(err)}`);
            process.exitCode = 1;
        },
    );
}
