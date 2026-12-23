import { closeSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { Operation, OperationEffect, OperationInput, OperationSchema } from "@apet97/clockify115-sdk/operations";
import { Option, type Command } from "commander";

import { requireWorkspaceId } from "../config.js";
import { UsageError } from "../failure.js";
import { globalFlags, resolveFlags } from "../flags.js";
import { fixedColumns, printData, printObject, printRecords, printWarning, type OutputRecord } from "../output.js";
import { printReceipt } from "../receipt.js";
import { generalWrite } from "../write-outcome.js";

import { collect, LEFT_OUT_HELP, parseIntArg, parseJson, parsePair, readTextInput, rootProgram, type QueryPair } from "./helpers.js";
import { declareMutation, leafCommand } from "./leaf-command.js";
import type { Registrar } from "./types.js";

const MAX_NEAR_MATCHES = 3;
const DEFAULT_OPERATION_LIMIT = 25;
const EFFECTS = [
    "read",
    "business_write",
    "external_side_effect",
    "privileged",
    "destructive",
] as const satisfies readonly OperationEffect[];

const LIST_KEYS = ["name", "effect", "method", "path", "command", "tool", "summary"];
const REQUEST_KEYS = ["ok", "dryRun", "operation", "effect", "method", "path", "query", "body"];
const WRITTEN_KEYS = ["written", "bytes"];
const OPERATION_KEYS = Object.keys({
    name: true, operationId: true, method: true, path: true, service: true, server: true, tags: true, summary: true, description: true,
    deprecated: true, effect: true, destructiveHint: true, openWorldHint: true, replacedBy: true, actsOnCurrent: true, mcp: true, cli: true,
    media: true, responseMedia: true, returnsSigningToken: true, expectsId: true, addonScope: true, input: true,
} satisfies Record<keyof Operation, true>);

export async function requireOperation(reference: string): Promise<Operation> {
    const { findOperation, searchOperations } = await import("@apet97/clockify115-sdk/operations");
    const operation = findOperation(reference);
    if (operation !== undefined) return operation;
    const near = searchOperations(reference.replace(/[._-]/g, " ")).slice(0, MAX_NEAR_MATCHES).map(({ name }) => name);
    throw new UsageError(
        `Unknown operation "${reference}". ` +
            (near.length > 0 ? `Provide one of: ${near.join(", ")}.` : "Run `clk115 operations list`."),
    );
}

export function resolvedRequest(operation: Operation, { workspaceId, path: params = {}, query, body }: OperationInput) {
    const values: Record<string, unknown> = { ...params, workspaceId };
    return {
        operation: operation.name,
        effect: operation.effect,
        method: operation.method,
        path: operation.path.replace(/\{(\w+)\}/g, (_, name: string) => encodeURIComponent(String(values[name]))),
        ...(query && Object.keys(query).length > 0 && { query }),
        ...(body !== undefined && { body: describeBody(body) }),
    };
}

function describeBody(body: unknown): unknown {
    if (body instanceof Blob) return `<${body.size} bytes>`;
    if (Array.isArray(body)) return body.map(describeBody);
    if (body === null || typeof body !== "object") return body;
    return Object.fromEntries(Object.entries(body).map(([key, value]) => [key, describeBody(value)]));
}

function coerce(schema: OperationSchema | undefined, values: readonly string[]): unknown {
    if (schema?.type === "array") return values.map((value) => coerce(schema.items, [value]));
    if (values.length > 1) return values;
    const value = values[0]!;
    if ((schema?.type === "integer" || schema?.type === "number") && value.trim() !== "" && Number.isFinite(Number(value))) {
        return Number(value);
    }
    if (schema?.type === "boolean" && (value === "true" || value === "false")) return value === "true";
    return value;
}

function parameters(schema: OperationSchema | undefined, pairs: readonly QueryPair[]): Record<string, unknown> {
    const values = new Map<string, string[]>();
    for (const [key, value] of pairs) values.set(key, [...(values.get(key) ?? []), value]);
    return Object.fromEntries([...values].map(([key, value]) => [key, coerce(schema?.properties?.[key], value)]));
}

function withFile(operation: Operation, body: unknown, file: string | undefined): unknown {
    if (file === undefined) return body;
    const fields = operation.input.properties?.body?.properties ?? {};
    const field = Object.keys(fields).find((name) => fields[name]!.format === "binary");
    if (field === undefined) throw new UsageError(`--file does not apply: ${operation.name} takes no file.`);
    let bytes: Buffer<ArrayBuffer>;
    try {
        bytes = readFileSync(file);
    } catch (err) {
        throw new UsageError(`--file ${JSON.stringify(file)} could not be read: ${(err as Error).message}; provide a readable file`);
    }
    return { ...(body as object | undefined), [field]: new File([bytes], path.basename(file)) };
}

interface CallOptions {
    path: string[];
    query: string[];
    body?: string;
    file?: string;
    outputFile?: string;
    dryRun: boolean;
}

export const registerOperationsCommand: Registrar = (program, services) => {
    const operations = program
        .command("operations")
        .description("Find, inspect and call any of the API's operations.");

    leafCommand(operations, "list", "read")
        .description("List operations, or search them by what you want to do.")
        .argument("[words...]", "What you want to do, for example: archive a client.")
        .addOption(new Option("--effect <effect>", "Only operations with this effect.").choices(EFFECTS))
        .option("--tag <tag>", "Only operations with this tag.")
        .option("--limit <n>", "Maximum operations to print.", parseIntArg, DEFAULT_OPERATION_LIMIT)
        .option("--all", "Print every match.", false)
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 operations list archive a client\n" +
                "  $ clk115 operations list --tag Invoices --effect read\n" +
                "  $ clk115 operations list --all --json\n",
        )
        .action(async function (this: Command, words: string[], opts: { effect?: string; tag?: string; limit: number; all: boolean }) {
            const output = fixedColumns(LIST_KEYS, resolveFlags(rootProgram(this)));
            const catalog = await import("@apet97/clockify115-sdk/operations");
            const found = words.length > 0 ? catalog.searchOperations(words.join(" ")) : [...catalog.operations().values()];
            const matches = found
                .filter(({ effect }) => opts.effect === undefined || effect === opts.effect)
                .filter(({ tags }) => opts.tag === undefined || tags.some((tag) => tag.toLowerCase() === opts.tag!.toLowerCase()));
            const rows = matches
                .slice(0, opts.all ? undefined : opts.limit)
                .map(({ name, effect, method, path: route, cli, mcp, summary, deprecated }) => ({
                    name,
                    effect,
                    method,
                    path: route,
                    command: cli ?? null,
                    tool: mcp.curated ?? mcp.exact,
                    summary: (deprecated ? "Deprecated. " : "") + (summary ?? ""),
                }));
            const brief = output.mode === "table" && output.fields === undefined;
            printRecords(brief ? rows.map(({ name, effect, command, summary }) => ({ name, effect, command, summary })) : rows, output);
            if (rows.length < matches.length && this.getOptionValueSource("limit") === "default") {
                printWarning(`${rows.length} of ${matches.length} operations. Print every match with --all.`, output);
            }
        });

    leafCommand(operations, "show", "read")
        .description("Show one operation: route, effect, input schema and the command or tool that covers it.")
        .argument("<operation>", "Name (tags.create), operationId or exact MCP tool name.")
        .addHelpText("after", "\nExamples:\n" + "  $ clk115 operations show tags.create --json\n")
        .action(async function (this: Command, reference: string) {
            const output = fixedColumns(OPERATION_KEYS, resolveFlags(rootProgram(this)));
            const operation = await requireOperation(reference);
            if (output.mode === "table" && output.fields === undefined) {
                const { input, ...rest } = operation;
                printObject(rest, output);
                console.log(JSON.stringify(input, null, 2));
                return;
            }
            printObject(operation, output);
        });

    leafCommand(operations, "call", "destructive")
        .description("Call one operation. Input is checked against its schema before anything is sent.")
        .argument("<operation>", "Name (tags.create), operationId or exact MCP tool name.")
        .option("-p, --path <name=value>", "Path parameter (repeatable); workspaceId comes from the configuration.", collect, [])
        .option("-q, --query <name=value>", "Query parameter (repeatable).", collect, [])
        .option("--body <json|@file|->", "JSON body: inline, @file, or - for stdin.")
        .option("--file <path>", "File to upload, for the operations that take one.")
        .option("--output-file <path>", "Write the response to this new file instead of stdout.")
        .option("--dry-run", "Print the request without sending it. Needs no credentials.", false)
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 operations call tags.list -q archived=false\n" +
                "  $ clk115 operations call tags.create --body '{\"name\":\"focus\"}' --dry-run\n" +
                "  $ clk115 operations call expenses.create --body @expense.json --file receipt.pdf\n" +
                LEFT_OUT_HELP,
        )
        .action(async function (this: Command, reference: string, opts: CallOptions) {
            const operation = await requireOperation(reference);
            const reads = operation.effect === "read";
            declareMutation(this, !reads);
            const { callOperation, currentRecord, operationInputProblems } = await import("@apet97/clockify115-sdk/operations");
            const root = rootProgram(this);
            const output = resolveFlags(root);
            const schema = operation.input.properties;
            const text = await readTextInput(opts.body, "--body");
            const body = withFile(operation, text === undefined ? undefined : parseJson(text, "--body"), opts.file);
            const config = services.loadConfig(globalFlags(root));
            const workspaceId = operation.path.includes("{workspaceId}") ? requireWorkspaceId(config) : undefined;
            const input: OperationInput = {
                workspaceId,
                path: parameters(schema?.path, opts.path.map((pair) => parsePair(pair, "--path"))),
                query: parameters(schema?.query, opts.query.map((pair) => parsePair(pair, "--query"))),
                ...(body !== undefined && { body }),
            };
            const problems = operationInputProblems(operation, input);
            if (problems.length > 0) {
                throw new UsageError(`${operation.name}: ${problems.join("; ")}. Run \`clk115 operations show ${operation.name}\` for its input.`);
            }
            if (opts.dryRun) {
                printObject({ ok: true, dryRun: true, ...resolvedRequest(operation, input) }, fixedColumns(REQUEST_KEYS, output));
                return;
            }
            const { outputFile } = opts;
            const shape = outputFile !== undefined && reads ? fixedColumns(WRITTEN_KEYS, output) : output;
            const fileFitsStdout = !process.stdout.isTTY && output.mode === "table";
            if (outputFile !== undefined) requireNewFile(outputFile);
            else if (answersWithFile(operation) && !fileFitsStdout) throw new UsageError(IS_A_FILE);
            const client = await services.buildClient(config, this);
            const call = (): PromiseLike<unknown> => callOperation(client, operation.name, input);
            const answer = reads ? await call() : await generalWrite(this, currentRecord(operation, input), call);
            const data = outputFile === undefined ? await responseData(operation, answer) : await written(outputFile, operation, answer);
            if (Buffer.isBuffer(data)) {
                if (!fileFitsStdout) throw new Error(IS_A_FILE);
                process.stdout.write(data);
            } else if (reads) printData(data, shape);
            else printReceipt(operationReceipt(operation, input, data), output);
        });
};

const IS_A_FILE = "The response is a file: pass --output-file, or redirect stdout without an output flag.";

export function answersWithFile({ responseMedia = [] }: Operation): boolean {
    return responseMedia.includes("application/octet-stream");
}

function isFileResponse(value: unknown): value is { arrayBuffer: () => Promise<ArrayBuffer> } {
    return value !== null && typeof value === "object" && "arrayBuffer" in value && typeof value.arrayBuffer === "function";
}

function withoutSigningToken({ returnsSigningToken }: Operation, data: unknown): unknown {
    if (!returnsSigningToken || data === undefined) return data;
    return JSON.parse(JSON.stringify(data, (key, value: unknown) => (key === "authToken" ? undefined : value)));
}

async function responseBytes(answer: unknown): Promise<unknown> {
    return isFileResponse(answer) ? Buffer.from(await answer.arrayBuffer()) : answer;
}

export async function responseData(operation: Operation, answer: unknown): Promise<unknown> {
    const { returnsSigningToken } = operation;
    const raw = await responseBytes(answer);
    const encoded = Buffer.isBuffer(raw) ? !answersWithFile(operation) : typeof raw === "string" && returnsSigningToken;
    if (!encoded) return withoutSigningToken(operation, raw);
    try {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(raw as string | Buffer));
        return withoutSigningToken(operation, JSON.parse(text));
    } catch {
        if (returnsSigningToken) throw new Error("The response is not JSON and may contain a signing token, so it is not shown.");
        return raw;
    }
}

function requireNewFile(file: string): void {
    try {
        closeSync(openSync(file, "wx"));
        rmSync(file);
    } catch (err) {
        throw new UsageError(
            `--output-file ${JSON.stringify(file)} could not be created: ${(err as Error).message}; provide a path that does not exist yet`,
        );
    }
}

async function written(file: string, operation: Operation, answer: unknown): Promise<{ written: string; bytes: number }> {
    const data = isFileResponse(answer) && !operation.returnsSigningToken ? await responseBytes(answer) : await responseData(operation, answer);
    const bytes = Buffer.isBuffer(data) ? data : Buffer.from(`${JSON.stringify(data ?? null, null, 2)}\n`);
    const descriptor = openSync(file, "wx");
    try {
        writeFileSync(descriptor, bytes);
        return { written: file, bytes: bytes.length };
    } catch (err) {
        rmSync(file, { force: true });
        throw err;
    } finally {
        closeSync(descriptor);
    }
}

export function operationReceipt(operation: Operation, { path: params = {} }: OperationInput, data: unknown) {
    const ids = Object.fromEntries(Object.entries(params).map(([name, value]) => [name, String(value)]));
    const record: OutputRecord = data !== null && typeof data === "object" && !Array.isArray(data)
        ? (data as OutputRecord)
        : data === undefined || data === null ? {} : { result: data };
    return {
        ok: true as const,
        action: operation.name,
        entity: operation.name.split(".")[0]!,
        ids: { ...ids, ...(typeof record.id === "string" && { id: record.id }) },
        data: record,
    };
}
