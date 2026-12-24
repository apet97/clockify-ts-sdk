import { recoveryForCode } from "@apet97/clockify115-sdk/error-codes";
import type { Command } from "commander";

import {
    AlreadyReportedError,
    printError,
    UsageError,
    type ErrorClassification,
    type OutputOptions,
} from "./output.js";
import { followUpCommand, followUpText, rememberedFollowUp } from "./receipt.js";
import { failureStatus, guardRefusal, hasOwnAdvice, isSuccess, writeFailure } from "./write-outcome.js";

export { UsageError } from "./output.js";

export class LookupError extends Error {
    constructor(
        readonly lookupState: "not_found" | "ambiguous" | "capped" | "incomplete",
        message: string,
        readonly candidates?: { ids: readonly string[]; lookup?: string; names?: readonly string[] },
    ) {
        super(message);
    }
}

/** A failure whose recovery is a step the user can take as printed; `cause` is the error Clockify answered with. */
export class GuidedFailure extends Error {
    constructor(message: string, readonly recovery: string, options: ErrorOptions & { cause: unknown }) {
        super(message, options);
    }
}

function lookupRecovery(err: LookupError): string {
    if (err.lookupState === "not_found") {
        const { ids, names } = err.candidates ?? { ids: [] };
        return names === undefined ? recoveryForCode("not_found")
            : `Did you mean ${ids.map((id, index) => `${JSON.stringify(names[index])} (${id})`).join(", ")}?`;
    }
    if (err.candidates === undefined) return "Provide the 24-character id instead.";
    const { ids, lookup } = err.candidates;
    const listed = lookup === undefined ? "" : ` To list every match: \`${lookup}\`.`;
    return `Provide the 24-character id of the one you mean: ${ids.join(", ")}.${listed}`;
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

const GUIDED_AFTER_WRITE = "The fields this command set before the refusal are already on the entry.";

function rootOf(command: Command | undefined): Command | undefined {
    let current = command;
    while (current?.parent != null) current = current.parent;
    return current;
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
    const write = await writeFailure(failedCommand, err instanceof PartialDeleteError || err instanceof GuidedFailure ? err.cause : err);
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
    const guided = err instanceof GuidedFailure ? err : undefined;
    if (guided) err = guided.cause;
    const detail = clockifyErrorDetail(err);
    // A walk of `api --all` names the page that failed; Clockify's sentence does not.
    const { page, statusCode: pageStatus, message: own } = (err ?? {}) as { page?: unknown; statusCode?: unknown; message?: unknown };
    // A 2xx status and an unknown outcome: the command found no record in the answer, and its own error says only which field it missed.
    const noRecord = err instanceof TypeError && write?.stage === "dispatched_unknown" && write.status !== undefined && isSuccess(write.status);
    const message = noRecord ? `The write was answered with status ${write.status}, but without a record.` : guided?.message ?? (typeof page === "number" && detail !== own ? `HTTP ${String(pageStatus)} on page ${page}: ${detail}` : detail);
    const selectors = rememberedFollowUp(rootOf(failedCommand));
    const followUp = selectors === undefined ? {} : { followUp: selectors };
    const classified = guided
        ? { ...classifyClockifyError(err), code: "invalid_request", recovery: followUpText(guided.recovery, followUp), retryable: false }
        : err instanceof LookupError
          ? {
                code: err.lookupState === "not_found" ? "not_found" : "invalid_request",
                recovery: followUpText(lookupRecovery(err), followUp),
                retryable: false,
            }
          : guardRefusal(err) ?? classifyClockifyError(err);
    const statusCode = failureStatus(err);
    const details = { ...write, ...(err instanceof LookupError && { lookupState: err.lookupState }) };
    if (guided && details.recovery !== undefined) {
        details.recovery = `${guided.recovery} ${GUIDED_AFTER_WRITE}`;
    } else if ((write?.stage === "dispatched_unknown" || write?.stage === "partially_applied") && hasOwnAdvice(err)) {
        details.recovery = [write.recovery, classified?.recovery].filter(Boolean).join(" ");
    }
    if (details.recovery !== undefined) details.recovery = followUpText(details.recovery, followUp);
    const partialNext = partial && {
        completedStage: partial.completedStage,
        next: followUpCommand(partial.next, followUp),
        archiveAction: partial.archiveAction,
    };
    printError(message, output, statusCode, classified, partialNext, details);
    return 1;
}
