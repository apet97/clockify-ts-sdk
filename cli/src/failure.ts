/**
 * The single place a failed command becomes stderr output and an exit code.
 *
 * Exit codes (docs/cli-contract.json `exitCodes`):
 *   0  success, including `--help` / `--version`
 *   1  runtime or API failure: missing credentials, HTTP errors, network
 *   2  usage error: input rejected locally before any request was sent
 */
import type { Command } from "commander";

import {
    AlreadyReportedError,
    printError,
    type ErrorClassification,
    type OutputOptions,
} from "./output.js";

/**
 * Input the CLI rejected locally, before any request was sent: an unknown
 * enum value, an unparseable date, mutually exclusive flags. Exits 2, the
 * same code commander's own argument errors use, so a script can tell "fix
 * the invocation" apart from "the call failed".
 */
export class UsageError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "UsageError";
    }
}

export class PartialDeleteError extends Error {
    constructor(
        cause: unknown,
        readonly completedStage: "marked_done" | "archived",
        readonly next: string,
    ) {
        super(cause instanceof Error ? cause.message : String(cause), { cause });
    }
}

interface CommanderFailure {
    code: string;
    message: string;
    exitCode?: number;
}

const COMMANDER_EXIT_ZERO_CODES = new Set([
    "commander.helpDisplayed",
    "commander.help",
    "commander.version",
]);

function isCommanderFailure(err: unknown): err is CommanderFailure {
    return (
        typeof err === "object" &&
        err !== null &&
        typeof (err as { code?: unknown }).code === "string" &&
        (err as { code: string }).code.startsWith("commander.")
    );
}

/** `clk115 entries list --help` for the command that rejected the argv. */
function helpInvocation(command: Command | undefined): string {
    const names: string[] = [];
    for (let current = command; current?.parent != null; current = current.parent) {
        names.unshift(current.name());
    }
    return ["clk115", ...names, "--help"].join(" ");
}

/**
 * Commander quotes the offending token verbatim, so a mistyped
 * `--api-key=sk_…` would print the secret to stderr (and into CI logs or the
 * JSON envelope). Keep the flag name, which is what the operator needs, and
 * drop any inline value.
 */
function redactInlineOptionValues(message: string): string {
    return message.replace(/'(--?[^\s'=]+)=[^']*'/g, "'$1=<redacted>'");
}

function usage(failedCommand: Command | undefined): ErrorClassification {
    return {
        code: "invalid_request",
        recovery: `Run \`${helpInvocation(failedCommand)}\` for usage.`,
        retryable: false,
    };
}

/**
 * Print one failure and return the process exit code.
 *
 * `failedCommand` is the command commander was parsing when it rejected the
 * argv (captured by `main`); it only shapes the "run … --help" hint.
 */
export async function reportFailure(
    err: unknown,
    output: OutputOptions,
    failedCommand?: Command,
): Promise<number> {
    if (isCommanderFailure(err)) {
        if (COMMANDER_EXIT_ZERO_CODES.has(err.code)) return err.exitCode ?? 0;
        // Commander prefixes its messages with "error: "; the reporter adds its
        // own "ERR" marker, so the prefix would read "ERR error: …".
        const message = redactInlineOptionValues(err.message.replace(/^error: /, ""));
        printError(message, output, undefined, usage(failedCommand));
        return 2;
    }
    if (err instanceof AlreadyReportedError) return 1;
    if (err instanceof UsageError) {
        printError(err.message, output, undefined, usage(failedCommand));
        return 2;
    }

    // Runtime failure. The SDK error module is loaded only here so the success
    // path and `--help` never pay for it.
    const { classifyClockifyError, clockifyErrorDetail } = await import(
        "clockify-sdk-ts-115/errors"
    );
    // The operator reading this is the caller that submitted the values
    // Clockify echoes back, so this is the full detail string rather than the
    // body-free message.
    const partial = err instanceof PartialDeleteError ? err : undefined;
    if (partial) err = partial.cause;
    const message = clockifyErrorDetail(err);
    // An SDK error carries its status, headers, and body, so the SDK's own
    // classifier is authoritative for it (Retry-After, connection failures,
    // active-delete blocks). Anything else falls back to the status/message
    // heuristics inside printError.
    const classified = classifyClockifyError(err);
    const statusCode = (err as { statusCode?: number } | null)?.statusCode;
    printError(message, output, statusCode, classified, partial);
    return 1;
}
