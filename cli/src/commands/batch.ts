import { setTimeout as delay } from "node:timers/promises";

import { policy } from "@apet97/clockify115-sdk/behavior";
import type { Operation, OperationInput } from "@apet97/clockify115-sdk/operations";
import { Option, type Command } from "commander";

import type { ClockifyClient } from "../client.js";
import { requireWorkspaceId } from "../config.js";
import { UsageError } from "../failure.js";
import { globalFlags, resolveFlags } from "../flags.js";
import { watchInterrupts } from "../interrupts.js";
import { AlreadyReportedError, dataLines, fixedColumns, printWarning, rowLine, warnUnknownPaths, type OutputRecord } from "../output.js";
import { writeLine } from "../stdout.js";
import { hasOwnAdvice, readAgain } from "../write-outcome.js";

import { LEFT_OUT_HELP, parseIntArg, readTextInput, rootProgram } from "./helpers.js";
import { declareMutation, leafCommand } from "./leaf-command.js";
import { answersWithFile, requireOperation, resolvedRequest, responseData } from "./operations.js";
import type { Registrar } from "./types.js";

interface Row {
    readonly index: number;
    readonly id?: string;
    readonly operation: Operation;
    readonly input: OperationInput;
}

type Outcome = "ok" | "rejected" | "unknown" | "failed" | "skipped";

const ROW_KEYS = new Set(["operation", "path", "query", "body", "id"]);
const RESULT_KEYS = ["index", "id", "operation", "outcome", "data", "error", "code", "retryAfterSeconds", "recovery"];
const DRY_RUN_KEYS = ["index", "id", "operation", "effect", "method", "path", "query", "body", "dryRun"];
const SHOWN_PROBLEMS = 20;
const RATE_LIMIT_WAITS = policy.retry.batchWaits;
const FIRST_WAIT_MS = policy.retry.batchBase;
const LONGEST_WAIT_MS = policy.retry.batchCap;
const MAX_CONCURRENCY = policy.batch.cap;
const DEFAULT_MAX_REQUESTS = policy.batch.rows;
const IS_A_FILE = "The response is a file; use `clk115 operations call --output-file`.";
const READ_BACK = "Read the record back. The write may have applied. Do not send this row again.";
const LINES_CHANGED = {
    outcome: "rejected" as Outcome,
    error: "An earlier delete of a line of this invoice was not applied or has an unknown outcome, so this line number can name another line.",
    code: "conflict",
    recovery: "Read the invoice, then delete the line by the number that it has now.",
};

async function parseRows(text: string, workspaceId: () => string): Promise<Row[]> {
    const { operationInputProblems } = await import("@apet97/clockify115-sdk/operations");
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
            if (answersWithFile(operation)) throw new UsageError(IS_A_FILE);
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

async function loadSdk() {
    const operations = await import("@apet97/clockify115-sdk/operations");
    const { entityId } = await import("@apet97/clockify115-sdk/operation-receipt");
    const { resendRefusedWrite } = await import("@apet97/clockify115-sdk/write-outcome");
    return { ...operations, entityId, resendRefusedWrite, ...(await import("@apet97/clockify115-sdk/errors")) };
}

interface Control {
    readonly stop: AbortController;
    readonly quit: AbortController;
    cut: number;
}

const INTERRUPTED = "interrupted";
const interrupted = ({ stop }: Control) => stop.signal.reason === INTERRUPTED;

async function attempt(sdk: Awaited<ReturnType<typeof loadSdk>>, client: ClockifyClient, row: Row, control: Control) {
    const { stop, quit } = control;
    const record = sdk.currentRecord(row.operation, row.input);
    for (let waits = 0; ; waits += 1) {
        try {
            const options = { maxRetries: policy.retry.batchInner, abortSignal: quit.signal };
            const call = () => sdk.callOperation(client, row.operation.name, row.input, options);
            // A write Clockify refused for its own rate limit was not applied, so it is sent again after a pause. One that
            // changes a record without naming it is sent once: after the pause it can hit another record.
            const once = row.operation.effect === "read" || record !== undefined;
            const answer = once ? await call() : await sdk.resendRefusedWrite(call, { signal: stop.signal });
            const data = await responseData(row.operation, answer);
            if (row.operation.expectsId && !sdk.entityId(data)) throw new Error("The created record has no ID.");
            if (Buffer.isBuffer(data)) return { ...described(row), outcome: "failed" as Outcome, error: IS_A_FILE, code: "error" };
            return { ...described(row), outcome: "ok" as Outcome, data: data ?? null };
        } catch (err) {
            const promoted = sdk.promoteApiError(err);
            // AM-4: a read waits and repeats here. A write was resent above only while Clockify's own rate limit refused
            // it; refused every time it was not applied, and any other 429 leaves its outcome unknown.
            const refused = row.operation.effect !== "read" && sdk.isClockifyRateLimitRefusal(err);
            // Refused after its last resend, a write shows that the limit outlasts the waits, so the batch ends. The one
            // refusal of a write that is sent once does not show that, so the other rows can go on.
            if (refused && record === undefined) stop.abort();
            if (promoted instanceof sdk.RateLimitError && (row.operation.effect === "read" || policy.retry.batchWrite429)) {
                const wait = promoted.retryAfterMs ?? FIRST_WAIT_MS * 2 ** waits;
                if (waits < RATE_LIMIT_WAITS && wait <= LONGEST_WAIT_MS) {
                    await delay(wait, undefined, { signal: stop.signal }).catch(() => undefined);
                    if (!stop.signal.aborted) continue;
                    if (interrupted(control)) control.cut += 1;
                }
                stop.abort();
            }
            if (quit.signal.aborted) control.cut += 1;
            const outcome: Outcome =
                row.operation.effect === "read"
                    ? "failed"
                    : refused || sdk.classifyWriteOutcome(err) === "definitely-failed" ? "rejected" : "unknown";
            const classified = sdk.classifyClockifyError(err);
            return {
                ...described(row),
                outcome,
                error: sdk.clockifyErrorDetail(err),
                code: classified?.code ?? "error",
                ...(promoted instanceof sdk.RateLimitError &&
                    promoted.retryAfterMs !== undefined && { retryAfterSeconds: Math.ceil(promoted.retryAfterMs / 1000) }),
                ...(outcome === "unknown"
                    ? { recovery: [READ_BACK, hasOwnAdvice(err) && classified?.recovery].filter(Boolean).join(" ") }
                    : refused && record !== undefined
                      ? { recovery: readAgain(record) }
                      : classified && { recovery: classified.recovery }),
            };
        }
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
        .addOption(new Option("--concurrency <n>", `Requests in flight, 1 to ${MAX_CONCURRENCY}.`).argParser(parseIntArg).default(policy.batch.concurrency))
        .option("--max-requests <n>", "Refuse a batch with more rows.", parseIntArg, DEFAULT_MAX_REQUESTS)
        .option("--dry-run", "Check the rows and print the requests without sending them. Needs no credentials.", false)
        .addHelpText(
            "after",
            "\nExamples:\n" +
                '  $ echo \'{"operation":"tags.create","body":{"name":"focus"}}\' | clk115 batch --dry-run\n' +
                "  $ clk115 batch @rows.ndjson --on-error continue > results.ndjson\n" +
                "\nA row is {operation, path?, query?, body?, id?}. A result is {index, id?, operation, outcome, data | error}.\n" +
                "Outcomes: ok, rejected (not applied), unknown (read back first), failed (a read), skipped (not sent).\n" +
                "A read answered with 429 is retried; it waits up to a minute each time, at most three times. A write\n" +
                "Clockify refused for its own rate limit (\"Too many requests\") was not applied: it is sent again after\n" +
                "1 s doubling to 10 s, or the asked wait, at most 10 times, and is rejected if refused every time. A start\n" +
                "or a stop of a timer and the delete of an invoice line are rejected at the first refusal, because after a\n" +
                "wait they can change another record. A write answered with any other 429 has an unknown outcome, so it is\n" +
                "never sent again and the batch stops.\n" +
                "Use --on-error continue only for rows that do not depend on each other. Deletes of lines of one invoice\n" +
                "do, because each delete renumbers the lines after it. So they are sent one by one. After one that was not\n" +
                "applied or has an unknown outcome, the later ones for that invoice are rejected without a request.\n" +
                "Interrupting the batch lets the requests in flight finish; interrupting it again gives them up. Every row\n" +
                "is reported either way. Exit code 1 means that at least one row is not ok, 2 that nothing was sent, and\n" +
                "128 plus the signal number that an interrupt cut the batch short.\n" +
                LEFT_OUT_HELP,
        )
        .action(async function (this: Command, source: string, opts: BatchOptions) {
            declareMutation(this, false);
            const root = rootProgram(this);
            const output = fixedColumns(opts.dryRun ? DRY_RUN_KEYS : RESULT_KEYS, resolveFlags(root));
            if (opts.concurrency > MAX_CONCURRENCY) throw new UsageError(`--concurrency must be at most ${MAX_CONCURRENCY}.`);
            if (source !== "-" && !source.startsWith("@")) throw new UsageError("Provide the rows as @file or - for stdin.");
            const config = services.loadConfig(globalFlags(root));
            const rows = await parseRows((await readTextInput(source, "batch")) ?? "", () => requireWorkspaceId(config));
            if (rows.length > opts.maxRequests) {
                throw new UsageError(`Nothing was sent. The batch has ${rows.length} rows; pass --max-requests ${rows.length} to allow it.`);
            }
            const streams = output.mode === "table" || output.mode === "ndjson";
            if (opts.dryRun) {
                const requests = rows.map((row) => ({ ...described(row), ...resolvedRequest(row.operation, row.input), dryRun: true }));
                for (const line of streams ? requests.map((request) => rowLine(request, output)) : dataLines(requests, output)) {
                    await writeLine(line);
                }
                if (streams) warnUnknownPaths(requests, output);
                return;
            }

            const client = await services.buildClient(config, this);
            const sdk = await loadSdk();
            const counts: Record<Outcome, number> = { ok: 0, rejected: 0, unknown: 0, failed: 0, skipped: 0 };
            const results: OutputRecord[] = [];
            let unwritten = 0;
            const control: Control = { stop: new AbortController(), quit: new AbortController(), cut: 0 };
            const { stop, quit } = control;
            const interrupts = watchInterrupts(
                () => {
                    printWarning("Waiting for the requests in flight. Interrupt again to give them up.", output);
                    stop.abort(INTERRUPTED);
                },
                () => {
                    quit.abort();
                },
            );
            const report = async (lines: readonly string[]) => {
                try {
                    for (const line of lines) await writeLine(line, interrupts.abandoned);
                } catch {
                    unwritten += 1;
                    stop.abort();
                }
            };
            let next = 0;
            const send = (row: Row) =>
                stop.signal.aborted ? { ...described(row), outcome: "skipped" as Outcome } : attempt(sdk, client, row, control);
            // Each delete of an invoice line renumbers the lines after it. So the deletes of one invoice go one by one, and
            // none is sent after one that was not applied or has an unknown outcome.
            const lineDeletes = new Map<unknown, Promise<{ outcome: Outcome }>>();
            const deleteLine = (row: Row) => {
                const invoiceId = row.input.path?.invoiceId;
                const earlier = lineDeletes.get(invoiceId);
                const result = (async () => {
                    const before = (await earlier)?.outcome;
                    return before === "rejected" || before === "unknown" ? { ...described(row), ...LINES_CHANGED } : send(row);
                })();
                lineDeletes.set(invoiceId, result);
                return result;
            };
            const worker = async (): Promise<void> => {
                while (next < rows.length) {
                    const row = rows[next++]!;
                    const result = await (row.operation.name === "invoiceItems.delete" ? deleteLine(row) : send(row));
                    if (result.outcome === "skipped" && interrupted(control)) control.cut += 1;
                    counts[result.outcome] += 1;
                    if (result.outcome === "unknown" || (result.outcome !== "ok" && opts.onError === "stop")) stop.abort();
                    results.push(result);
                    if (streams) await report([rowLine(result, output)]);
                }
            };
            try {
                await Promise.all(Array.from({ length: Math.min(opts.concurrency, rows.length) }, worker));
                if (!streams) await report(dataLines(results, output));
            } finally {
                interrupts.release();
            }
            if (unwritten > 0) {
                printWarning("The output could not be written. Every result:", output);
                for (const result of results) console.error(JSON.stringify(result));
            } else if (streams) warnUnknownPaths(results, output);
            if (counts.ok === rows.length && unwritten === 0) return;
            printWarning(
                Object.entries(counts).filter(([, count]) => count > 0).map(([outcome, count]) => `${count} ${outcome}`).join(", "),
                output,
            );
            throw new AlreadyReportedError(control.cut > 0 || interrupts.abandoned.aborted ? interrupts.exitCode() : 1);
        });
};
