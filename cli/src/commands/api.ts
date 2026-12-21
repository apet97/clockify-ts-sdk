import { policy } from "@apet97/clockify115-sdk/behavior";
import type { Operation } from "@apet97/clockify115-sdk/operations";
import type { Command } from "commander";

import type { ClockifyClient } from "../client.js";
import { UsageError } from "../failure.js";
import { resolveFlags } from "../flags.js";
import { AlreadyReportedError, printData } from "../output.js";
import { dispatchedWrite, writeFailure, type GuardedWrite } from "../write-outcome.js";

import { collect, parseIntArg, parseJson, parsePair, printScan, readTextInput, resolveBaseContext, rootProgram, type QueryPair } from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import type { Registrar } from "./types.js";

const MAX_RESPONSE_BYTES = policy.deadlines.body;
const MAX_REFUSAL_BYTES = policy.deadlines.refusal;
const BODY_DEADLINE_MS = policy.deadlines.cliBody;
const DEFAULT_ALL_PAGE_SIZE = policy.paging.cliRawSize;
const DEFAULT_ALL_MAX_PAGES = policy.paging.cliRawPages;
const BODY_READ_FAILED = Symbol.for("@apet97/clockify115-sdk.bodyReadFailed");
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

const CREDENTIAL_HEADERS = new Set(["x-api-key", "x-addon-token"]);
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

interface ApiOptions {
    query: string[];
    header: string[];
    body?: string;
    all: boolean;
    pageSize: number;
    maxPages: number;
    requireComplete: boolean;
    includeHeaders: boolean;
}

export const registerApiCommand: Registrar = (program, services) => {
    leafCommand(program, "api", "destructive")
        .description("Call a Clockify API path directly through the SDK client.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 api GET /workspaces/{workspaceId}/tags\n" +
                "  $ clk115 api POST /workspaces/{workspaceId}/tags --body '{\"name\":\"focus\"}'\n" +
                "  $ clk115 api GET /workspaces/{workspaceId}/projects --all --page-size 100\n" +
                "\nPaths resolve against the regular API base (https://api.clockify.me/api/v1).\n" +
                "Reports-host endpoints need --base-url https://reports.api.clockify.me/v1,\n" +
                "or use the curated `clk115 reports` and `clk115 audit-log` commands.\n",
        )
        .argument("<method>", "HTTP method: GET, POST, PUT, PATCH, or DELETE.")
        .argument("<path>", "API path, e.g. /workspaces/{workspaceId}/tags.")
        .option("-q, --query <key=value>", "Query parameter (repeatable).", collect, [])
        .option(
            "-H, --header <key=value>",
            "Request header as key=value or 'Key: value' (repeatable).",
            collect,
            [],
        )
        .option("--body <json|@file|->", "JSON body: inline, @file, or - for stdin.")
        .option("--all", "Read every page of a list, honoring Last-Page when present.", false)
        .option("--page-size <n>", "Page size for --all.", parseIntArg, DEFAULT_ALL_PAGE_SIZE)
        .option("--max-pages <n>", "Maximum pages for --all.", parseIntArg, DEFAULT_ALL_MAX_PAGES)
        .option("--require-complete", "Print the rows, then exit 1 unless --all is known to have read every page.", false)
        .option("--include-headers", "Include status and response headers in output.", false)
        .action(async function (this: Command, methodArg: string, pathArg: string, options: ApiOptions) {
            const method = methodArg.toUpperCase();
            if (!METHODS.has(method)) {
                throw new UsageError(
                    `Unsupported method "${methodArg}". Provide one of: GET, POST, PUT, PATCH, DELETE.`,
                );
            }
            requireRelativePath(pathArg);
            const query = options.query.map((value) => parsePair(value, "--query"));
            const headers = parseHeaders(options.header);
            validatePagingFlags(this, method, options);
            const body = await readTextInput(options.body, "--body");
            if (body !== undefined && method === "GET") {
                throw new UsageError("--body cannot be sent with GET; use POST, PUT, PATCH, or DELETE.");
            }
            if (body !== undefined && !hasHeader(headers, "content-type")) {
                parseJson(body, "--body", "set a Content-Type header to send another format");
            }

            const output = resolveFlags(rootProgram(this));
            const binaryConflict = process.stdout.isTTY || output.mode !== "table" || options.includeHeaders || options.all;
            const accept = new Headers(headers).get("accept");
            if (binaryConflict && accept && accept.split(",").every(type => !type.includes("*") && isBinaryMediaType(type))) {
                throw new UsageError("Binary Accept header: redirect or pipe stdout without JSON, NDJSON, --all, or --include-headers.");
            }
            const { client, config } = await resolveBaseContext(this, services, output);
            const path = resolvePath(pathArg, config.workspaceId);

            if (options.all) {
                const { items, stop } = await fetchAllPages(
                    client,
                    path,
                    query,
                    headers,
                    options.pageSize,
                    options.maxPages,
                );
                const gap = {
                    complete: undefined,
                    repeated: "The endpoint ignores pagination (repeated page); returning the preceding pages.",
                    truncated: `--all stopped at the --max-pages limit (${options.maxPages}); the results are incomplete. Re-run with a larger --max-pages.`,
                }[stop];
                printScan(() => { printData(items, output); }, gap, options.requireComplete, output);
                return;
            }

            const send = () => client.fetch(path, requestInit(method, headers, body), queryParams(query));
            const response = method === "GET" ? await send() : await dispatchedWrite(this, send, await rawWriteGuard(client, config.workspaceId, method, path, body));
            if (response.ok && isBinaryResponse(response)) {
                if (binaryConflict) {
                    void response.body?.cancel().catch(() => undefined);
                    throw Object.assign(new Error("Binary response: redirect or pipe stdout without JSON, NDJSON, or --include-headers."), { statusCode: response.status });
                }
                process.stdout.write(await readBytes(response));
                return;
            }
            if (response.ok) {
                const data = await readResponseData(response);
                printData(responsePayload(response, data, options.includeHeaders), output);
                return;
            }
            const { data, readError } = await readErrorData(response);
            const cause = await rawApiError(response, data, undefined, readError);
            if (!options.includeHeaders) throw cause;
            const payload = {
                status: response.status,
                headers: Object.fromEntries(response.headers),
                data,
                ...(readError && { bodyError: readError.message }),
            };
            const write = await writeFailure(this, cause);
            if (write) {
                const { classifyClockifyError } = await import("@apet97/clockify115-sdk/errors");
                const classified = classifyClockifyError(cause);
                Object.assign(payload, { retryable: classified?.retryable, recovery: classified?.recovery }, write);
            }
            printData(payload, output);
            throw new AlreadyReportedError();
        });
};

function parseHeaders(values: readonly string[]): Record<string, string> {
    const headers: Record<string, string> = {};
    for (const value of values) {
        const colon = value.indexOf(":");
        const equals = value.indexOf("=");
        const [rawKey, rawValue] =
            colon > 0 && (equals === -1 || colon < equals)
                ? [value.slice(0, colon).trim(), value.slice(colon + 1).trim()]
                : parsePair(value, "--header");
        if (!HEADER_NAME.test(rawKey)) {
            throw new UsageError(`--header name ${JSON.stringify(rawKey)} is not a valid HTTP header name.`);
        }
        if (/[\r\n\0]/.test(rawValue)) {
            throw new UsageError(`--header ${rawKey} value must not contain CR, LF, or NUL characters.`);
        }
        if (CREDENTIAL_HEADERS.has(rawKey.toLowerCase())) {
            throw new UsageError(
                `--header ${rawKey} is not accepted: the SDK sets credentials itself. Provide them through CLOCKIFY_API_KEY or CLOCKIFY_ADDON_TOKEN.`,
            );
        }
        headers[rawKey] = rawValue;
    }
    return headers;
}

function hasHeader(headers: Record<string, string>, name: string): boolean {
    return Object.keys(headers).some((key) => key.toLowerCase() === name);
}

function requireRelativePath(path: string): void {
    if (!path.startsWith("/") || path.startsWith("//")) {
        throw new UsageError(
            "API path must start with a single /, relative to the API base URL (e.g. /workspaces/{workspaceId}/tags).",
        );
    }
}

function validatePagingFlags(command: Command, method: string, options: ApiOptions): void {
    if (!options.all) {
        for (const [option, flag] of [
            ["pageSize", "--page-size"],
            ["maxPages", "--max-pages"],
            ["requireComplete", "--require-complete"],
        ] as const) {
            if (command.getOptionValueSource(option) === "cli") {
                throw new UsageError(
                    `${flag} only applies with --all; for a single page pass -q page-size=N instead.`,
                );
            }
        }
        return;
    }
    if (method !== "GET") {
        throw new UsageError("--all is only supported for GET requests.");
    }
    if (options.includeHeaders) {
        throw new UsageError(
            "--include-headers is not supported with --all; each page's status and headers are consumed by the pagination walk.",
        );
    }
}

/** The SDK write guard for a raw write whose method and path match one regular API operation; none when no single one matches. */
async function rawWriteGuard(client: ClockifyClient, workspaceId: string | undefined, method: string, path: string, text: string | undefined): Promise<GuardedWrite | undefined> {
    const { operations } = await import("@apet97/clockify115-sdk/operations");
    const bare = path.split("?")[0]!.replace(/\/$/, "");
    const matches: { operation: Operation; values: Record<string, string> }[] = [];
    for (const operation of operations().values()) {
        if (operation.service !== "regular" || operation.method !== method) continue;
        const names: string[] = [];
        const pattern = operation.path.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\\?\{(\w+)\\?\}/g, (_, name: string) => {
            names.push(name);
            return "([^/]+)";
        });
        const match = new RegExp(`^${pattern}$`).exec(bare);
        if (match) matches.push({ operation, values: Object.fromEntries(names.map((name, i) => [name, decodeURIComponent(match[i + 1]!)])) });
    }
    if (matches.length !== 1) return undefined;
    const [{ operation, values }] = matches as [(typeof matches)[number]];
    if (workspaceId !== undefined && values.workspaceId !== undefined && values.workspaceId !== workspaceId) return undefined;
    const { workspaceId: pathWorkspace, ...pathIds } = values;
    let body: unknown;
    try {
        body = text === undefined ? undefined : JSON.parse(text) as unknown;
    } catch {
        body = undefined;
    }
    return { client, workspaceId: pathWorkspace ?? workspaceId, operation: operation.name, input: { path: pathIds, body } };
}

function resolvePath(path: string, workspaceId?: string): string {
    if (path.includes("{workspaceId}")) {
        if (!workspaceId) {
            throw new Error("Path uses {workspaceId}; provide --workspace or CLOCKIFY_WORKSPACE_ID.");
        }
        return path.replaceAll("{workspaceId}", workspaceId);
    }
    return path;
}

function queryParams(query: readonly QueryPair[]): { queryParams: Record<string, string[]> } {
    const params: Record<string, string[]> = {};
    for (const [key, value] of query) (params[key] ??= []).push(value);
    return { queryParams: params };
}

function requestInit(method: string, headers: Record<string, string>, body?: string): RequestInit {
    const merged: Record<string, string> = { ...headers };
    const init: RequestInit = { method, headers: merged };
    if (body !== undefined) {
        init.body = body;
        if (!hasHeader(merged, "content-type")) {
            merged["Content-Type"] = "application/json";
        }
    }
    return init;
}

const PAGE_SIZE_NAMES = ["page-size", "pageSize", "size", "limit"];
const LARGEST_PAGE = policy.paging.cliShortPage;

async function pagingOf(path: string): Promise<{ first: number; sizeName: string }> {
    const { operations } = await import("@apet97/clockify115-sdk/operations");
    const segments = path.split("?", 1)[0]?.split("/") ?? [];
    for (const operation of operations().values()) {
        const { page, ...query } = operation.input.properties?.query?.properties ?? {};
        const sizeName = PAGE_SIZE_NAMES.find((name) => name in query);
        const template = operation.path.split("/");
        if (
            operation.method === "GET" &&
            page &&
            sizeName &&
            template.length === segments.length &&
            template.every((part, index) => part.startsWith("{") || part === segments[index])
        ) {
            return { first: Number(page.default ?? policy.paging.cliStart), sizeName };
        }
    }
    return { first: policy.paging.cliStart, sizeName: "page-size" };
}

type ApiPageWalkState =
    | { readonly kind: "walking"; readonly page: number }
    | { readonly kind: "complete" | "repeated" | "truncated" };

async function fetchAllPages(
    client: ClockifyClient,
    path: string,
    query: readonly QueryPair[],
    headers: Record<string, string>,
    pageSize: number,
    maxPages: number,
): Promise<{ items: unknown[]; stop: "complete" | "repeated" | "truncated" }> {
    const items: unknown[] = [];
    const { first, sizeName } = await pagingOf(path);
    const callerQuery = query.filter(([key]) => key !== "page" && key !== sizeName);
    let state: ApiPageWalkState = { kind: "walking", page: first };
    let previousPage: string | undefined;
    while (state.kind === "walking") {
        const page: number = state.page;
        const paged = queryParams([
            ...callerQuery,
            ["page", String(page)],
            [sizeName, String(pageSize)],
        ]);
        const response = await client.fetch(path, requestInit("GET", headers), paged);
        if (response.ok && isBinaryResponse(response)) {
            void response.body?.cancel().catch(() => undefined);
            throw Object.assign(new Error("--all expects JSON pages; pipe a binary response without --all."), { statusCode: response.status });
        }
        if (!response.ok) {
            const { data, readError } = await readErrorData(response);
            throw await rawApiError(response, data, page, readError);
        }
        const data = await readResponseData(response);
        if (!Array.isArray(data)) {
            throw new Error("--all expects each page to return a JSON array.");
        }
        const lastPage = parseLastPageHeader(response.headers.get("Last-Page"));
        const fingerprint = JSON.stringify(data);
        if (fingerprint === previousPage) {
            state = { kind: "repeated" };
            break;
        }
        previousPage = fingerprint;
        items.push(...data);
        if (
            data.length === 0 ||
            lastPage === true ||
            (lastPage === undefined && data.length < Math.min(pageSize, LARGEST_PAGE))
        ) {
            state = { kind: "complete" };
        } else if (page - first + 1 >= maxPages) {
            state = { kind: "truncated" };
        } else {
            state = { kind: "walking", page: page + 1 };
        }
    }
    return { items, stop: state.kind };
}

function parseLastPageHeader(value: string | null): boolean | undefined {
    if (value == null) return undefined;
    const normalized = value.trim().toLowerCase();
    if (normalized === "true") return true;
    if (normalized === "false") return false;
    return undefined;
}

async function rawApiError(response: Response, body: unknown, page?: number, cause?: Error) {
    const { ClockifyApiError } = await import("@apet97/clockify115-sdk");
    const { headers, redirected, status, statusText, type, url } = response;
    const rawResponse = { headers, redirected, status, statusText, type, url, [BODY_READ_FAILED]: cause !== undefined };
    return new ClockifyApiError({
        message: `HTTP ${response.status}${page === undefined ? "" : ` on page ${page}`}`,
        statusCode: response.status,
        rawResponse,
        body,
        ...(cause && { cause }),
    });
}

function isBinaryResponse(response: Response): boolean {
    return response.body !== null && isBinaryMediaType(response.headers.get("content-type") ?? "");
}

function isBinaryMediaType(value: string): boolean {
    const media = value.split(";", 1)[0]?.trim().toLowerCase();
    return Boolean(media && !media.startsWith("text/") &&
        !/(?:[+/](?:json|xml|javascript|x-www-form-urlencoded))$/.test(media));
}

async function readBytes(response: Response): Promise<Buffer> {
    const reader = response.body?.getReader();
    if (!reader) return Buffer.alloc(0);
    const limit = policy.errors.rateStatus.includes(response.status) ? MAX_REFUSAL_BYTES : MAX_RESPONSE_BYTES;
    const signal = AbortSignal.timeout(BODY_DEADLINE_MS);
    const cancel = () => { void reader.cancel(signal.reason).catch(() => undefined); };
    signal.addEventListener("abort", cancel, { once: true });
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
        for (let reads = 0; reads <= limit; reads++) {
            const chunk = await reader.read();
            signal.throwIfAborted();
            if (chunk.done) return Buffer.concat(chunks, size);
            const bytes: unknown = chunk.value;
            if (!(bytes instanceof Uint8Array)) {
                cancel();
                throw new TypeError("Expected a response in bytes.");
            }
            size += bytes.byteLength;
            if (size > limit) break;
            if (bytes.byteLength) chunks.push(bytes);
        }
        cancel();
        throw new RangeError(`The response exceeds ${limit} bytes.`);
    } finally {
        signal.removeEventListener("abort", cancel);
        reader.releaseLock();
    }
}

async function readResponseData(response: Response): Promise<unknown> {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(await readBytes(response));
    if (!text) {
        return null;
    }
    try {
        return JSON.parse(text);
    } catch {
        return text;
    }
}

async function readErrorData(response: Response): Promise<{ data: unknown; readError?: Error }> {
    try {
        if (!isBinaryResponse(response)) return { data: await readResponseData(response) };
        await readBytes(response);
        return { data: undefined };
    } catch (cause) {
        return { data: null, readError: cause instanceof Error ? cause : new Error(String(cause)) };
    }
}

function responsePayload(response: Response, data: unknown, includeHeaders: boolean): unknown {
    if (!includeHeaders) {
        return data;
    }
    return {
        status: response.status,
        headers: Object.fromEntries(response.headers.entries()),
        data,
    };
}
