import { closeSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { Operation, OperationEffect, OperationInput, OperationSchema } from "clockify-sdk-ts-115/operations";
import { Option, type Command } from "commander";

import { requireWorkspaceId } from "../config.js";
import { UsageError } from "../failure.js";
import { globalFlags, resolveFlags } from "../flags.js";
import { printData, printObject, printRecords, type OutputRecord } from "../output.js";
import { printReceipt } from "../receipt.js";
import { dispatchedWrite } from "../write-outcome.js";

import { collect, parseIntArg, parseJson, parsePair, readTextInput, rootProgram, type QueryPair } from "./helpers.js";
import { declareMutation, leafCommand } from "./leaf-command.js";
import type { Registrar } from "./types.js";

const EFFECTS = [
    "read",
    "business_write",
    "external_side_effect",
    "privileged",
    "destructive",
] as const satisfies readonly OperationEffect[];

export async function requireOperation(reference: string): Promise<Operation> {
    const { findOperation, searchOperations } = await import("clockify-sdk-ts-115/operations");
    const operation = findOperation(reference);
    if (operation !== undefined) return operation;
    const near = searchOperations(reference.replace(/[._-]/g, " ")).slice(0, 3).map(({ name }) => name);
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
        .option("--limit <n>", "Maximum operations to print.", parseIntArg, 25)
        .option("--all", "Print every match.", false)
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 operations list archive a client\n" +
                "  $ clk115 operations list --tag Invoices --effect read\n" +
                "  $ clk115 operations list --all --json\n",
        )
        .action(async function (this: Command, words: string[], opts: { effect?: string; tag?: string; limit: number; all: boolean }) {
            const output = resolveFlags(rootProgram(this));
            const catalog = await import("clockify-sdk-ts-115/operations");
            const found = words.length > 0 ? catalog.searchOperations(words.join(" ")) : [...catalog.operations().values()];
            const rows = found
                .filter(({ effect }) => opts.effect === undefined || effect === opts.effect)
                .filter(({ tags }) => opts.tag === undefined || tags.some((tag) => tag.toLowerCase() === opts.tag!.toLowerCase()))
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
            printRecords(
                output.mode === "table" ? rows.map(({ name, effect, command, summary }) => ({ name, effect, command, summary })) : rows,
                output,
            );
        });

    leafCommand(operations, "show", "read")
        .description("Show one operation: route, effect, input schema and the command or tool that covers it.")
        .argument("<operation>", "Name (tags.create), operationId or exact MCP tool name.")
        .addHelpText("after", "\nExamples:\n" + "  $ clk115 operations show tags.create --json\n")
        .action(async function (this: Command, reference: string) {
            const output = resolveFlags(rootProgram(this));
            const operation = await requireOperation(reference);
            if (output.mode === "table") {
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
                "\nAn operation that replaces a record resets the fields you leave out; `operations show` names the safe update.\n",
        )
        .action(async function (this: Command, reference: string, opts: CallOptions) {
            const operation = await requireOperation(reference);
            const reads = operation.effect === "read";
            declareMutation(this, !reads);
            const { callOperation, operationInputProblems } = await import("clockify-sdk-ts-115/operations");
            const root = rootProgram(this);
            const output = resolveFlags(root);
            const schema = operation.input.properties;
            const text = readTextInput(opts.body, "--body");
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
                printObject({ ok: true, dryRun: true, ...resolvedRequest(operation, input) }, output);
                return;
            }
            const fileFitsStdout = !process.stdout.isTTY && output.mode === "table";
            if (opts.outputFile === undefined && answersWithFile(operation) && !fileFitsStdout) throw new UsageError(IS_A_FILE);
            const client = await services.buildClient(config, this);
            const answer = async () => {
                const call = callOperation(client, operation.name, input) as PromiseLike<unknown>;
                return await responseData(operation, reads ? await call : await dispatchedWrite(this, call));
            };
            const data = opts.outputFile === undefined ? await answer() : await written(opts.outputFile, answer);
            if (Buffer.isBuffer(data)) {
                if (!fileFitsStdout) throw new Error(IS_A_FILE);
                process.stdout.write(data);
            } else if (reads) printData(data, output);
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
    return JSON.parse(JSON.stringify(data, (key, value: unknown) => (key === "authToken" ? undefined : value))) as unknown;
}

export async function responseData(operation: Operation, answer: unknown): Promise<unknown> {
    if (!isFileResponse(answer)) return withoutSigningToken(operation, answer);
    const bytes = Buffer.from(await answer.arrayBuffer());
    try {
        return withoutSigningToken(operation, JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
    } catch {
        return bytes;
    }
}

async function written(file: string, answer: () => Promise<unknown>): Promise<{ written: string; bytes: number }> {
    let descriptor: number;
    try {
        descriptor = openSync(file, "wx");
    } catch (err) {
        throw new UsageError(
            `--output-file ${JSON.stringify(file)} could not be created: ${(err as Error).message}; provide a path that does not exist yet`,
        );
    }
    try {
        const data = await answer();
        const bytes = Buffer.isBuffer(data) ? data : Buffer.from(`${JSON.stringify(data ?? null, null, 2)}\n`);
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
