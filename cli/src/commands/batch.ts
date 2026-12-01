import type { Operation, OperationInput } from "clockify-sdk-ts-115/operations";
import { Option, type Command } from "commander";

import type { ClockifyClient } from "../client.js";
import { requireWorkspaceId } from "../config.js";
import { UsageError } from "../failure.js";
import { globalFlags, resolveFlags } from "../flags.js";
import { AlreadyReportedError, printData, printNdjson, printWarning } from "../output.js";

import { parseIntArg, readTextInput, rootProgram } from "./helpers.js";
import { declareMutation, leafCommand } from "./leaf-command.js";
import { requireOperation, resolvedRequest } from "./operations.js";
import type { Registrar } from "./types.js";

interface Row {
    readonly index: number;
    readonly id?: string;
    readonly operation: Operation;
    readonly input: OperationInput;
}

type Outcome = "ok" | "rejected" | "unknown" | "failed" | "skipped";

const ROW_KEYS = new Set(["operation", "path", "query", "body", "id"]);
const SHOWN_PROBLEMS = 20;

async function parseRows(text: string, workspaceId: () => string): Promise<Row[]> {
    const { operationInputProblems } = await import("clockify-sdk-ts-115/operations");
    const rows: Row[] = [];
    const problems: string[] = [];
    for (const [number, line] of text.split("\n").entries()) {
        if (line.trim() === "") continue;
        const at = `line ${number + 1}`;
        let value: Record<string, unknown>;
        try {
            const parsed: unknown = JSON.parse(line);
            if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not a JSON object");
            value = parsed as Record<string, unknown>;
            const unknown = Object.keys(value).filter((key) => !ROW_KEYS.has(key));
            if (unknown.length > 0) throw new Error(`unknown key ${unknown.join(", ")}; use ${[...ROW_KEYS].join(", ")}`);
            if (typeof value.operation !== "string") throw new Error("operation is missing");
            if (value.id !== undefined && typeof value.id !== "string") throw new Error("id is not a string");
        } catch (err) {
            problems.push(`${at}: ${(err as Error).message}`);
            continue;
        }
        try {
            const operation = await requireOperation(value.operation);
            const input = {
                ...(operation.path.includes("{workspaceId}") && { workspaceId: workspaceId() }),
                ...(value.path !== undefined && { path: value.path as Record<string, unknown> }),
                ...(value.query !== undefined && { query: value.query as Record<string, unknown> }),
                ...(value.body !== undefined && { body: value.body }),
            };
            problems.push(...operationInputProblems(operation, input).map((problem) => `${at}: ${problem}`));
            rows.push({ index: rows.length, ...(value.id !== undefined && { id: value.id }), operation, input });
        } catch (err) {
            if (!(err instanceof UsageError)) throw err;
            problems.push(`${at}: ${err.message}`);
        }
    }
    if (problems.length > 0) {
        const more = problems.length > SHOWN_PROBLEMS ? ` (and ${problems.length - SHOWN_PROBLEMS} more)` : "";
        throw new UsageError(`Nothing was sent. ${problems.slice(0, SHOWN_PROBLEMS).join("; ")}${more}.`);
    }
    if (rows.length === 0) throw new UsageError("The batch has no rows; provide one JSON object per line.");
    return rows;
}

function described({ index, id, operation }: Row) {
    return { index, ...(id !== undefined && { id }), operation: operation.name };
}

async function attempt(client: ClockifyClient, row: Row) {
    const { callOperation } = await import("clockify-sdk-ts-115/operations");
    const { classifyClockifyError, classifyWriteOutcome, clockifyErrorDetail } = await import("clockify-sdk-ts-115/errors");
    try {
        const data = (await callOperation(client, row.operation.name, row.input));
        return { ...described(row), outcome: "ok" as Outcome, data: data ?? null };
    } catch (err) {
        const outcome: Outcome =
            row.operation.effect === "read"
                ? "failed"
                : classifyWriteOutcome(err) === "definitely-failed" ? "rejected" : "unknown";
        const classified = classifyClockifyError(err);
        return {
            ...described(row),
            outcome,
            error: clockifyErrorDetail(err),
            code: classified?.code ?? "error",
            ...(outcome === "unknown"
                ? { recovery: "Read the record back before sending this row again. The write may have applied." }
                : classified && { recovery: classified.recovery }),
        };
    }
}

interface BatchOptions {
    onError: "stop" | "continue";
    concurrency: number;
    maxRequests: number;
    dryRun: boolean;
}

export const registerBatchCommand: Registrar = (program, services) => {
    leafCommand(program, "batch", "destructive")
        .description("Run many operations from NDJSON rows. Every row is checked before the first request.")
        .argument("[source]", "@file, or - for stdin.", "-")
        .addOption(
            new Option("--on-error <action>", "What to do after a failed row. A write with an unknown outcome always stops the batch.")
                .choices(["stop", "continue"])
                .default("stop"),
        )
        .addOption(new Option("--concurrency <n>", "Requests in flight, 1 to 8.").argParser(parseIntArg).default(1))
        .option("--max-requests <n>", "Refuse a batch with more rows.", parseIntArg, 1000)
        .option("--dry-run", "Check the rows and print the requests without sending them. Needs no credentials.", false)
        .addHelpText(
            "after",
            "\nExamples:\n" +
                '  $ echo \'{"operation":"tags.create","body":{"name":"focus"}}\' | clk115 batch --dry-run\n' +
                "  $ clk115 batch @rows.ndjson --on-error continue > results.ndjson\n" +
                "\nA row is {operation, path?, query?, body?, id?}. A result is {index, id?, operation, outcome, data | error}.\n" +
                "Outcomes: ok, rejected (nothing changed), unknown (read back first), failed (a read), skipped (not sent).\n" +
                "Rows are never retried. Exit code 1 means that at least one row is not ok; 2 means that nothing was sent.\n",
        )
        .action(async function (this: Command, source: string, opts: BatchOptions) {
            declareMutation(this, false);
            const root = rootProgram(this);
            const output = resolveFlags(root);
            if (opts.concurrency > 8) throw new UsageError("--concurrency must be at most 8.");
            if (source !== "-" && !source.startsWith("@")) throw new UsageError("Provide the rows as @file or - for stdin.");
            const config = services.loadConfig(globalFlags(root));
            const rows = await parseRows(readTextInput(source, "batch") ?? "", () => requireWorkspaceId(config));
            if (rows.length > opts.maxRequests) {
                throw new UsageError(`Nothing was sent. The batch has ${rows.length} rows; pass --max-requests ${rows.length} to allow it.`);
            }
            const lines = output.mode === "table" || output.mode === "ndjson";
            const results: object[] = [];
            const emit = (result: object) => {
                if (lines) printNdjson(result, output);
                else results.push(result);
            };
            if (opts.dryRun) {
                for (const row of rows) emit({ ...described(row), ...resolvedRequest(row.operation, row.input), dryRun: true });
                if (!lines) printData(results, output);
                return;
            }

            const client = await services.buildClient(config, this);
            const counts: Record<Outcome, number> = { ok: 0, rejected: 0, unknown: 0, failed: 0, skipped: 0 };
            let next = 0;
            let stopped = false;
            const worker = async (): Promise<void> => {
                while (next < rows.length) {
                    const row = rows[next++]!;
                    if (stopped) {
                        counts.skipped += 1;
                        emit({ ...described(row), outcome: "skipped" });
                        continue;
                    }
                    const result = await attempt(client, row);
                    counts[result.outcome] += 1;
                    if (result.outcome === "unknown" || (result.outcome !== "ok" && opts.onError === "stop")) stopped = true;
                    emit(result);
                }
            };
            await Promise.all(Array.from({ length: Math.min(opts.concurrency, rows.length) }, worker));
            if (!lines) printData(results, output);
            if (counts.ok === rows.length) return;
            printWarning(
                Object.entries(counts).filter(([, count]) => count > 0).map(([outcome, count]) => `${count} ${outcome}`).join(", "),
                output,
            );
            throw new AlreadyReportedError();
        });
};
