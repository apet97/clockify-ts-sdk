/**
 * `clk115 api <method> <path>` — a scriptable raw API tier for endpoints
 * without a curated command. Calls go through the generated SDK client's
 * `fetch`, so auth, base URL, retries, and timeouts are already applied, and
 * the SDK refuses any target outside the configured origin.
 *
 * Every argv check runs before credentials are resolved, so a malformed
 * invocation is a usage error (exit 2) whether or not a key is configured.
 */
import { readFileSync } from "node:fs";

import type { Command } from "commander";

import type { ClockifyClient } from "../client.js";
import { UsageError } from "../failure.js";
import { resolveFlags } from "../flags.js";
import {
    AlreadyReportedError,
    printJson,
    printNdjson,
    printWarning,
    type OutputOptions,
} from "../output.js";
import { dispatchedWrite, writeFailure } from "../write-outcome.js";

import { parseIntArg, resolveBaseContext, rootProgram } from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import type { Registrar } from "./types.js";

const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

/**
 * The SDK sets these from the configured credential and silently overwrites
 * or deletes a caller's copy, so accepting them would only hide a no-op.
 * Credentials come from CLOCKIFY_API_KEY / CLOCKIFY_ADDON_TOKEN, never argv.
 */
const CREDENTIAL_HEADERS = new Set(["x-api-key", "x-addon-token"]);
/** RFC 9110 `token`: the characters a header field name may contain. */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

interface ApiOptions {
    query: string[];
    header: string[];
    body?: string;
    all: boolean;
    pageSize: number;
    maxPages: number;
    includeHeaders: boolean;
}

type QueryPair = readonly [key: string, value: string];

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
        .option("--all", "Walk page/page-size pagination, honoring Last-Page when present.", false)
        .option("--page-size <n>", "Page size for --all.", parseIntArg, 50)
        .option("--max-pages <n>", "Maximum pages for --all.", parseIntArg, 20)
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
            const body = readBody(options.body);
            if (body !== undefined && method === "GET") {
                throw new UsageError("--body cannot be sent with GET; use POST, PUT, PATCH, or DELETE.");
            }
            if (body !== undefined && !hasHeader(headers, "content-type")) {
                requireJson(body);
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
                // A truncated walk is indistinguishable from a complete one on
                // stdout, so a script would treat a cut-off collection as the
                // whole set. Warn on stderr and leave stdout byte-identical, so
                // piping into jq keeps working.
                if (stop === "repeated") {
                    printWarning("The endpoint ignores pagination (repeated page); returning the preceding pages.", output);
                } else if (stop === "truncated") {
                    printWarning(
                        `--all stopped at the --max-pages limit (${options.maxPages}); the results are incomplete. Re-run with a larger --max-pages.`,
                        output,
                    );
                }
                printApiOutput(items, output);
                return;
            }

            const request = client.fetch(buildPath(path, query), requestInit(method, headers, body));
            const response = method === "GET" ? await request : await dispatchedWrite(this, request);
            if (isBinaryResponse(response)) {
                if (!response.ok || binaryConflict) {
                    await response.body?.cancel().catch(() => undefined);
                    if (!response.ok) throw await rawApiError(response, undefined);
                    throw Object.assign(new Error("Binary response: redirect or pipe stdout without JSON, NDJSON, or --include-headers."), { statusCode: response.status });
                }
                process.stdout.write(Buffer.from(await response.arrayBuffer()));
                return;
            }
            if (response.ok) {
                const data = await readResponseData(response);
                printApiOutput(responsePayload(response, data, options.includeHeaders), output);
                return;
            }
            const { data, readError } = await readErrorData(response);
            const cause = await rawApiError(response, data, undefined, readError);
            if (!options.includeHeaders) throw cause;
            const payload = {
                status: response.status,
                headers: Object.fromEntries(response.headers),
                data,
                // `data: null` alone would read as an empty body.
                ...(readError && { bodyError: readError.message }),
            };
            const write = await writeFailure(this, cause);
            if (write) {
                const { classifyClockifyError } = await import("clockify-sdk-ts-115/errors");
                const classified = classifyClockifyError(cause);
                Object.assign(payload, { retryable: classified?.retryable, recovery: classified?.recovery }, write);
            }
            printApiOutput(payload, output);
            throw new AlreadyReportedError();
        });
};

function collect(value: string, previous: string[]): string[] {
    previous.push(value);
    return previous;
}

function parsePair(value: string, flag: string): QueryPair {
    const index = value.indexOf("=");
    if (index <= 0) {
        throw new UsageError(`${flag} expected key=value, received "${value}".`);
    }
    const key = value.slice(0, index).trim();
    if (!key) {
        throw new UsageError(`${flag} expected a non-empty key in "${value}".`);
    }
    return [key, value.slice(index + 1)];
}

/**
 * Parse `-H` values. `Key: value` (curl's spelling) is accepted when the colon
 * comes before any `=`, so `-H 'Prefer: a=b'` keeps its `=`. A header line
 * cannot carry CR, LF, or NUL, and the credential headers are refused.
 */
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

/**
 * Only a path relative to the configured base is accepted. `//host/x` is a
 * scheme-relative URL that would name another host; the SDK refuses it too,
 * but as an opaque runtime error rather than a usage error.
 */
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

function requireJson(body: string): void {
    try {
        JSON.parse(body);
    } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new UsageError(
            `--body is not valid JSON (${detail}); provide valid JSON, or set a Content-Type header to send another format.`,
        );
    }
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

// makePassthroughRequest ignores requestOptions.queryParams, so the query
// string must be folded into the path before it reaches client.fetch. If the
// caller already put a query on the path, merge both sides into one search
// string (the -q params win on a key clash) instead of emitting a malformed
// double-`?`.
function buildPath(path: string, query: readonly QueryPair[]): string {
    const qIndex = path.indexOf("?");
    const base = qIndex === -1 ? path : path.slice(0, qIndex);
    const params = new URLSearchParams(qIndex === -1 ? "" : path.slice(qIndex + 1));
    for (const key of new Set(query.map(([name]) => name))) params.delete(key);
    for (const [key, value] of query) params.append(key, value);
    const search = params.toString();
    return search ? `${base}?${search}` : base;
}

function requestInit(method: string, headers: Record<string, string>, body?: string): RequestInit {
    const merged: Record<string, string> = { ...headers };
    const init: RequestInit = { method, headers: merged };
    if (body !== undefined) {
        init.body = body;
        if (!Object.keys(merged).some((key) => key.toLowerCase() === "content-type")) {
            merged["Content-Type"] = "application/json";
        }
    }
    return init;
}

function readBody(body?: string): string | undefined {
    if (body === undefined) {
        return undefined;
    }
    if (body === "-" || body.startsWith("@")) {
        const source = body === "-" ? 0 : body.slice(1);
        try {
            return readFileSync(source, "utf8");
        } catch (err) {
            // A bare ENOENT matches no errorCodeForMessage token, so an
            // ordinary local typo landed in the catch-all `error` code with a
            // maintainer-facing recovery. Name the flag and end on "provide" so
            // it classifies invalid_request with an actionable hint.
            const detail = err instanceof Error ? err.message : String(err);
            throw new UsageError(
                `--body ${JSON.stringify(body)} could not be read: ${detail}; provide a readable JSON file path or pipe the body on stdin`,
            );
        }
    }
    return body;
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
    const callerQuery = query.filter(([key]) => key !== "page" && key !== "page-size");
    // Walks until a page proves completion or `maxPages` caps the walk.
    // `parseIntArg` keeps maxPages >= 1, so the loop always runs at least once.
    let state: ApiPageWalkState = { kind: "walking", page: 1 };
    let previousPage: string | undefined;
    while (state.kind === "walking") {
        const page: number = state.page;
        const pagePath = buildPath(path, [
            ...callerQuery,
            ["page", String(page)],
            ["page-size", String(pageSize)],
        ]);
        const response = await client.fetch(pagePath, requestInit("GET", headers));
        if (isBinaryResponse(response)) {
            await response.body?.cancel().catch(() => undefined);
            if (!response.ok) throw await rawApiError(response, undefined, page);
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
            (lastPage === undefined && data.length < pageSize)
        ) {
            state = { kind: "complete" };
        } else if (page >= maxPages) {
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
    const { ClockifyApiError } = await import("clockify-sdk-ts-115");
    return new ClockifyApiError({
        message: `HTTP ${response.status}${page === undefined ? "" : ` on page ${page}`}`,
        statusCode: response.status,
        rawResponse: response,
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

async function readResponseData(response: Response): Promise<unknown> {
    const text = await response.text();
    if (!text) {
        return null;
    }
    try {
        return JSON.parse(text);
    } catch {
        return text;
    }
}

/** A failed response already carries its status, so an unreadable body must not hide it. */
async function readErrorData(response: Response): Promise<{ data: unknown; readError?: Error }> {
    try {
        return { data: await readResponseData(response) };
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

function printApiOutput(value: unknown, output: OutputOptions): void {
    if (output.mode === "ndjson") {
        printNdjson(value, output);
        return;
    }
    printJson(value, output);
}
