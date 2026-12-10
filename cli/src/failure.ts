import { recoveryForCode } from "@apet97/clockify115-sdk/error-codes";
import type { Command } from "commander";

import {
    AlreadyReportedError,
    printError,
    UsageError,
    type ErrorClassification,
    type OutputOptions,
} from "./output.js";
import { failureStatus, writeFailure } from "./write-outcome.js";

export { UsageError } from "./output.js";

export class LookupError extends Error {
    constructor(readonly lookupState: "not_found" | "ambiguous" | "capped", message: string) {
        super(message);
    }
}

export class PartialDeleteError extends Error {
    constructor(
        cause: unknown,
        readonly completedStage: "marked_done" | "archived",
        readonly next: string,
        readonly archiveAction?: "archived_by_call" | "already_archived",
    ) {
        super(cause instanceof Error ? cause.message : String(cause), { cause });
    }
}

/** The SDK wraps the delete's error to say the archive succeeded; the CLI's own PartialDeleteError already says so. */
export function ownPartialDelete(err: unknown): never {
    throw err instanceof Error && err.cause instanceof PartialDeleteError ? err.cause : err;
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

function helpInvocation(command: Command | undefined): string {
    const names: string[] = [];
    for (let current = command; current?.parent != null; current = current.parent) {
        names.unshift(current.name());
    }
    return ["clk115", ...names, "--help"].join(" ");
}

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

export async function reportFailure(
    err: unknown,
    output: OutputOptions,
    failedCommand?: Command,
): Promise<number> {
    const write = await writeFailure(failedCommand, err instanceof PartialDeleteError ? err.cause : err);
    if (isCommanderFailure(err)) {
        if (COMMANDER_EXIT_ZERO_CODES.has(err.code)) return err.exitCode ?? 0;
        const message = redactInlineOptionValues(err.message.replace(/^error: /, ""));
        printError(message, output, undefined, usage(failedCommand), undefined, write);
        return 2;
    }
    if (err instanceof AlreadyReportedError) return err.exitCode;
    if (err instanceof UsageError && (!write || write.stage === "before_dispatch")) {
        printError(err.message, output, undefined, usage(failedCommand), undefined, write);
        return 2;
    }

    const { classifyClockifyError, clockifyErrorDetail } = await import(
        "@apet97/clockify115-sdk/errors"
    );
    const partial = err instanceof PartialDeleteError ? err : undefined;
    if (partial) err = partial.cause;
    const message = clockifyErrorDetail(err);
    const classified = err instanceof LookupError
        ? {
              code: err.lookupState === "not_found" ? "not_found" : "invalid_request",
              recovery: err.lookupState === "not_found" ? recoveryForCode("not_found") : "Provide the 24-character id instead.",
              retryable: false,
          }
        : classifyClockifyError(err);
    const statusCode = failureStatus(err);
    const details = { ...write, ...(err instanceof LookupError && { lookupState: err.lookupState }) };
    printError(message, output, statusCode, classified, partial, details);
    return 1;
}
