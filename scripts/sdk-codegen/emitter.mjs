import { ERROR_CLASSES, GENERATED_BANNER } from "./constants.mjs";
import { write, writeReceipt } from "./fs-utils.mjs";
import { indent, propertyAccess, toPascal } from "./naming.mjs";
import { bodyFields, fieldLine, requestFields, requestNonBodyFields, schemaToDeclaration, typeFromSchema } from "./schema.mjs";

let activeModel;

const PRUNED_SCHEMA_NAMES = new Set([
    "OpenapiAttendanceFilter",
    "OpenapiDetailedFilter",
    "OpenapiSummaryFilter",
    "OpenapiWeeklyFilter",
]);

const DISTINCT_OPENAPI_SCHEMA_NAMES = new Set(["OpenapiRateDto", "OpenapiRateDto2"]);

function assertNoUnclassifiedShadowSchemas(schemaNames) {
    const names = new Set(schemaNames);
    const unclassified = [...names].filter((name) => {
        const match = /^Openapi([A-Z].*)$/.exec(name);
        if (!match || !names.has(match[1])) return false;
        return !PRUNED_SCHEMA_NAMES.has(name) && !DISTINCT_OPENAPI_SCHEMA_NAMES.has(name);
    });
    if (unclassified.length > 0) {
        throw new Error(
            `sdk-codegen: unclassified Openapi* twin schema(s) in the spec: ${unclassified.join(", ")}. ` +
                "Classify each deliberately: PRUNED_SCHEMA_NAMES if it shadows the bare-named type, DISTINCT_OPENAPI_SCHEMA_NAMES if it is a real referenced type — do not let a loose twin join the public surface silently.",
        );
    }
}

export async function generate(model, outDir, options = {}) {
    activeModel = model;
    await write(outDir, "environments.ts", `${GENERATED_BANNER}export const ClockifyApiEnvironment = {\n    Default: "https://api.clockify.me/api/v1",\n} as const;\n\nexport type ClockifyApiEnvironment = typeof ClockifyApiEnvironment.Default;\n`);
    await writeBaseClient(outDir);
    await writeCore(outDir);
    await writeAuth(outDir);
    await writeErrors(outDir);
    await writeTypes(model, outDir);
    await writeResources(model, outDir);
    await writeClient(model, outDir);
    await write(outDir, "exports.ts", `${GENERATED_BANNER}export * from "./core/exports.js";\n`);
    await write(outDir, "index.ts", `${GENERATED_BANNER}export * as ClockifyApi from "./api/index.js";\nexport type { BaseClientOptions, BaseRequestOptions } from "./BaseClient.js";\nexport { ClockifyApiClient } from "./Client.js";\nexport { ClockifyApiEnvironment } from "./environments.js";\nexport { ClockifyApiError, ClockifyApiTimeoutError } from "./errors/index.js";\nexport * from "./exports.js";\nexport * from "./errors/index.js";\n`);
    if (options.receiptPath && options.receipt) await writeReceipt(options.receiptPath, options.receipt);
}

async function writeBaseClient(outDir) {
    await write(
        outDir,
        "BaseClient.ts",
        `${GENERATED_BANNER}import { HeaderAuthProvider } from "./auth/HeaderAuthProvider.js";
import { mergeHeaders } from "./core/headers.js";
import * as core from "./core/index.js";
import type * as environments from "./environments.js";

export type AuthOption = false | core.AuthProvider["getAuthRequest"] | core.AuthProvider | HeaderAuthProvider.AuthOptions;

export type BaseClientCommonOptions = {
    environment?: core.Supplier<environments.ClockifyApiEnvironment | string>;
    baseUrl?: core.Supplier<string>;
    /** Per-service base URL overrides (ROUTE-002). Sparse: an operation
     *  whose service has no entry here keeps its own baseUrl/default host. */
    serviceBaseUrls?: Record<string, string>;
    allowNonClockifyHttpsHost?: boolean;
    headers?: Record<string, string | core.Supplier<string | null | undefined> | null | undefined>;
    timeoutInSeconds?: number;
    maxRetries?: number;
    /** Retry PUT/DELETE too (RETRY-001). Off by default: a network failure or
     *  5xx after a mutation is ambiguous -- the server may have already
     *  applied it. Never applies to POST/PATCH in 1.0. Per-request
     *  RequestOptionsShape.retryMutationMethods overrides this. */
    retryMutationMethods?: boolean;
    fetch?: typeof fetch;
    logging?: core.logging.LogConfig | core.logging.Logger;
    auth?: AuthOption;
};

export type BaseClientOptions = BaseClientCommonOptions & HeaderAuthProvider.AuthOptions;

export interface BaseRequestOptions {
    /** "strict" resolves a JSON operation with parsed JSON or rejects with the HTTP
     *  context, whatever the media type, when the success body is empty, unreadable
     *  or malformed. A 204 has no body to decode. Defaults to "tolerant". */
    jsonDecoding?: "strict" | "tolerant";
    timeoutInSeconds?: number;
    maxRetries?: number;
    /** Retry PUT/DELETE too (RETRY-001). Off by default: a network failure or
     *  5xx after a mutation is ambiguous -- the server may have already
     *  applied it. Never applies to POST/PATCH in 1.0. */
    retryMutationMethods?: boolean;
    abortSignal?: AbortSignal;
    addonToken?: string;
    queryParams?: Record<string, unknown>;
    headers?: Record<string, string | core.Supplier<string | null | undefined> | null | undefined>;
}

export type NormalizedClientOptions<T extends BaseClientOptions = BaseClientOptions> = T & {
    logging: core.logging.Logger;
    authProvider?: core.AuthProvider;
};

export type NormalizedClientOptionsWithAuth<T extends BaseClientOptions = BaseClientOptions> = NormalizedClientOptions<T> & {
    authProvider: core.AuthProvider;
};

export function normalizeClientOptions<T extends BaseClientOptions = BaseClientOptions>(options: T): NormalizedClientOptions<T> {
    return { ...options, logging: core.logging.createLogger(options?.logging), headers: mergeHeaders(options?.headers) } as NormalizedClientOptions<T>;
}

export function normalizeClientOptionsWithAuth<T extends BaseClientOptions = BaseClientOptions>(options: T): NormalizedClientOptionsWithAuth<T> {
    const normalized = normalizeClientOptions(options) as NormalizedClientOptionsWithAuth<T>;
    if (options.auth === false) { normalized.authProvider = new core.NoOpAuthProvider(); return normalized; }
    if (options.auth != null) {
        if (typeof options.auth === "function") { normalized.authProvider = { getAuthRequest: options.auth }; return normalized; }
        if (core.isAuthProvider(options.auth)) { normalized.authProvider = options.auth; return normalized; }
        Object.assign(normalized, options.auth);
    }
    normalized.authProvider ??= new HeaderAuthProvider(normalized);
    return normalized;
}
`,
    );
}

async function writeCore(outDir) {
    await write(outDir, "core/fetcher/Headers.ts", `${GENERATED_BANNER}let HeadersCtor: typeof globalThis.Headers;\n\nif (typeof globalThis.Headers !== "undefined") {\n    HeadersCtor = globalThis.Headers;\n} else {\n    HeadersCtor = class Headers implements globalThis.Headers {\n        private readonly headers = new Map<string, string[]>();\n        constructor(init?: HeadersInit) {\n            if (init instanceof HeadersCtor) init.forEach((value, key) => this.append(key, value));\n            else if (Array.isArray(init)) for (const [key, value] of init) this.append(String(key), String(value));\n            else if (init) for (const [key, value] of Object.entries(init)) this.append(key, String(value));\n        }\n        append(name: string, value: string): void { const key = name.toLowerCase(); this.headers.set(key, [...(this.headers.get(key) ?? []), value]); }\n        delete(name: string): void { this.headers.delete(name.toLowerCase()); }\n        get(name: string): string | null { const values = this.headers.get(name.toLowerCase()); return values ? values.join(", ") : null; }\n        has(name: string): boolean { return this.headers.has(name.toLowerCase()); }\n        set(name: string, value: string): void { this.headers.set(name.toLowerCase(), [value]); }\n        forEach(callbackfn: (value: string, key: string, parent: Headers) => void, thisArg?: unknown): void { for (const [key, values] of this.headers) callbackfn.call(thisArg, values.join(", "), key, this as unknown as Headers); }\n        getSetCookie(): string[] { return this.headers.get("set-cookie") ?? []; }\n        *entries(): HeadersIterator<[string, string]> { for (const [key, values] of this.headers) yield [key, values.join(", ")]; }\n        *keys(): HeadersIterator<string> { yield* this.headers.keys(); }\n        *values(): HeadersIterator<string> { for (const values of this.headers.values()) yield values.join(", "); }\n        [Symbol.iterator](): HeadersIterator<[string, string]> { return this.entries(); }\n    } as typeof globalThis.Headers;\n}\n\nexport { HeadersCtor as Headers };\n`);
    await write(outDir, "core/fetcher/RawResponse.ts", `${GENERATED_BANNER}import { Headers } from "./Headers.js";\n\nexport type RawResponse = Omit<{\n    [K in keyof Response as Response[K] extends Function ? never : K]: Response[K];\n}, "ok" | "body" | "bodyUsed">;\n\nexport const abortRawResponse: RawResponse = { headers: new Headers(), redirected: false, status: 499, statusText: "Client Closed Request", type: "error", url: "" } as const;\nexport const unknownRawResponse: RawResponse = { headers: new Headers(), redirected: false, status: 0, statusText: "Unknown Error", type: "error", url: "" } as const;\n\nexport function toRawResponse(response: Response): RawResponse {\n    return { headers: response.headers, redirected: response.redirected, status: response.status, statusText: response.statusText, type: response.type, url: response.url };\n}\n\nexport interface WithRawResponse<T> {\n    readonly data: T;\n    readonly rawResponse: RawResponse;\n}\n`);
    await write(outDir, "core/fetcher/HttpResponsePromise.ts", `${GENERATED_BANNER}import type { WithRawResponse } from "./RawResponse.js";\n\nexport class HttpResponsePromise<T> extends Promise<T> {\n    private unwrappedPromise: Promise<T> | undefined;\n    private constructor(private readonly innerPromise: Promise<WithRawResponse<T>>) { super((resolve) => resolve(undefined as T)); }\n    public static fromPromise<T>(promise: Promise<WithRawResponse<T>>): HttpResponsePromise<T> { return new HttpResponsePromise<T>(promise); }\n    public static fromResult<T>(result: WithRawResponse<T>): HttpResponsePromise<T> { return new HttpResponsePromise<T>(Promise.resolve(result)); }\n    private unwrap(): Promise<T> { return (this.unwrappedPromise ??= this.innerPromise.then(({ data }) => data)); }\n    public override then<TResult1 = T, TResult2 = never>(onfulfilled?: ((value: T) => TResult1 | PromiseLike<TResult1>) | null, onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null): Promise<TResult1 | TResult2> { return this.unwrap().then(onfulfilled, onrejected); }\n    public override catch<TResult = never>(onrejected?: ((reason: unknown) => TResult | PromiseLike<TResult>) | null): Promise<T | TResult> { return this.unwrap().catch(onrejected); }\n    public override finally(onfinally?: (() => void) | null): Promise<T> { return this.unwrap().finally(onfinally); }\n    public async withRawResponse(): Promise<WithRawResponse<T>> { return await this.innerPromise; }\n}\n`);
    await write(outDir, "core/fetcher/BinaryResponse.ts", `${GENERATED_BANNER}export type BinaryResponse<TJson = unknown> = {\n    bodyUsed: Response["bodyUsed"];\n    stream: () => Response["body"];\n    arrayBuffer: () => ReturnType<Response["arrayBuffer"]>;\n    blob: () => ReturnType<Response["blob"]>;\n    text: () => ReturnType<Response["text"]>;\n    json<T = TJson>(): Promise<T>;\n    bytes?(): Promise<Uint8Array>;\n};\n\nexport function getBinaryResponse<TJson = unknown>(response: Response): BinaryResponse<TJson> {\n    const binaryResponse: BinaryResponse<TJson> = {\n        get bodyUsed() { return response.bodyUsed; },\n        stream: () => response.body,\n        arrayBuffer: response.arrayBuffer.bind(response),\n        blob: response.blob.bind(response),\n        text: response.text.bind(response),\n        json: response.json.bind(response),\n    };\n    if ("bytes" in response && typeof response.bytes === "function") binaryResponse.bytes = response.bytes.bind(response);\n    return binaryResponse;\n}\n`);
    await write(outDir, "core/fetcher/Supplier.ts", `${GENERATED_BANNER}export type Supplier<T> = T | Promise<T> | (() => T | Promise<T>);\nexport const Supplier = { get: async <T>(supplier: Supplier<T> | undefined): Promise<T | undefined> => typeof supplier === "function" ? await (supplier as () => T | Promise<T>)() : await supplier };\n`);
    await write(outDir, "core/headers.ts", `${GENERATED_BANNER}import { Supplier } from "./fetcher/Supplier.js";\n\nexport function mergeHeaders(...headersArray: (Record<string, unknown> | null | undefined)[]): Record<string, unknown> {\n    const result: Record<string, unknown> = {};\n    for (const [key, value] of headersArray.filter((headers) => headers != null).flatMap((headers) => Object.entries(headers!))) {\n        const insensitiveKey = key.toLowerCase();\n        if (value != null) result[insensitiveKey] = value;\n        else if (insensitiveKey in result) delete result[insensitiveKey];\n    }\n    return result;\n}\n\nexport function mergeOnlyDefinedHeaders(...headersArray: (Record<string, unknown> | null | undefined)[]): Record<string, unknown> {\n    const result: Record<string, unknown> = {};\n    for (const [key, value] of headersArray.filter((headers) => headers != null).flatMap((headers) => Object.entries(headers!))) {\n        if (value != null) result[key.toLowerCase()] = value;\n    }\n    return result;\n}\n
/** X-RateLimit-Reset is an absolute time: epoch seconds (a fraction is dropped) or a date. */
export function rateLimitResetAtMs(value: string): number | undefined {
    const token = value.trim();
    const ms = /^[+-]?[0-9]+(?:[.][0-9]+)?$/.test(token) ? Math.trunc(Number(token)) * 1000 : Date.parse(token);
    return Number.isFinite(ms) ? ms : undefined;
}

/** Retry-After accepts delay seconds or an absolute date. */
export function retryAfterDelayMs(value: string): number | undefined {
    const token = value.trim();
    if (/^-?[0-9]+(?:[.][0-9]+)?$/.test(token)) {
        const seconds = Number(token);
        return Number.isFinite(seconds) && seconds >= 0 ? Math.ceil(seconds * 1000) : undefined;
    }
    const delay = Date.parse(token) - Date.now();
    return delay > 0 ? delay : undefined;
}
\nexport async function resolveHeaders(headers: Record<string, unknown> | undefined): Promise<Record<string, string>> {\n    const resolved: Record<string, string> = {};\n    for (const [key, value] of Object.entries(headers ?? {})) {\n        const actual = await Supplier.get(value as never);\n        if (actual != null) resolved[key] = String(actual);\n    }\n    return resolved;\n}\n`);
    await write(outDir, "core/logging/index.ts", `${GENERATED_BANNER}export interface Logger { debug(message: string, ...args: unknown[]): void; info(message: string, ...args: unknown[]): void; warn(message: string, ...args: unknown[]): void; error(message: string, ...args: unknown[]): void; }\nexport type LogConfig = (Partial<Logger> & { level?: string; logger?: Partial<Logger> }) | boolean;\nconst noop = () => undefined;\nexport function createLogger(config?: LogConfig | Logger): Logger {\n    if (config && typeof config === "object") {\n        const source = "logger" in config && config.logger != null ? config.logger : config;\n        return { debug: source.debug ?? noop, info: source.info ?? noop, warn: source.warn ?? noop, error: source.error ?? noop };\n    }\n    return { debug: noop, info: noop, warn: noop, error: noop };\n}\n`);
    await write(outDir, "core/url/index.ts", `${GENERATED_BANNER}export function encodePathParam(value: string): string { return encodeURIComponent(value); }\nexport function join(base: string, pathname: string): string {\n    return base.replace(/\\/+$/, "") + "/" + pathname.replace(/^\\/+/, "");\n}\nexport function queryBuilder(): QueryBuilder { return new QueryBuilder(); }\nclass QueryBuilder {\n    private readonly params = new URLSearchParams();\n    addMany(values: Record<string, unknown>): this { for (const [key, value] of Object.entries(values)) this.add(key, value); return this; }\n    mergeAdditional(values?: Record<string, unknown>): this { if (values) this.addMany(values); return this; }\n    add(key: string, value: unknown): this {\n        if (value == null) return this;\n        if (Array.isArray(value)) {\n            for (const item of value) if (item != null) this.params.append(key, String(item));\n        } else {\n            this.params.set(key, String(value));\n        }\n        return this;\n    }\n    build(): string { return this.params.toString(); }\n}\n`);
    await write(outDir, "core/json.ts", `${GENERATED_BANNER}export function toJson(value: unknown, replacer?: Parameters<typeof JSON.stringify>[1], space?: Parameters<typeof JSON.stringify>[2]): string { return JSON.stringify(value, replacer, space); }\n`);
    await write(outDir, "core/index.ts", `${GENERATED_BANNER}export * from "./fetcher/Headers.js";\nexport * from "./fetcher/RawResponse.js";\nexport * from "./fetcher/HttpResponsePromise.js";\nexport * from "./fetcher/BinaryResponse.js";\nexport * from "./fetcher/Supplier.js";\nexport { mergeHeaders, mergeOnlyDefinedHeaders, resolveHeaders } from "./headers.js";\nexport * as logging from "./logging/index.js";\nexport * as url from "./url/index.js";\nexport * from "./request.js";\nexport type AuthRequest = { headers: Record<string, string> };\nexport interface AuthProvider { getAuthRequest(options?: { endpointMetadata?: EndpointMetadata }): Promise<AuthRequest>; }\nexport function isAuthProvider(value: unknown): value is AuthProvider { return value != null && typeof value === "object" && typeof (value as AuthProvider).getAuthRequest === "function"; }\nexport class NoOpAuthProvider implements AuthProvider { async getAuthRequest(): Promise<AuthRequest> { return { headers: {} }; } }\nexport interface EndpointMetadata { readonly method?: string; readonly path?: string; }\nexport const RUNTIME = { type: "node", version: process.versions.node } as const;\n`);
    await write(outDir, "core/exports.ts", `${GENERATED_BANNER}export * from "./index.js";\n`);
    await write(outDir, "core/request.ts", requestRuntimeSourceWithTimeoutAndRetry());
    await write(outDir, "core/fetcher/index.ts", `${GENERATED_BANNER}export * from "./Headers.js";\nexport * from "./RawResponse.js";\nexport * from "./HttpResponsePromise.js";\nexport * from "./BinaryResponse.js";\nexport * from "./Supplier.js";\n`);
    await write(outDir, "core/auth/index.ts", `${GENERATED_BANNER}export { NoOpAuthProvider } from "../index.js";\nexport type { AuthProvider, AuthRequest } from "../index.js";\n`);
    await write(outDir, "core/file/index.ts", `${GENERATED_BANNER}export type Uploadable = Blob | File | Buffer | Uint8Array | string;\n`);
    await write(outDir, "core/file/exports.ts", `${GENERATED_BANNER}export * from "./index.js";\n`);
}

function requestRuntimeSourceWithTimeoutAndRetry() {
    return `${GENERATED_BANNER}${String.raw`import * as apiErrors from "../api/errors/index.js";
import { ClockifyResponseDecodeError } from "../errors/ClockifyApiError.js";
import { ClockifyApiError, ClockifyApiTimeoutError } from "../errors/index.js";
import { ClockifyApiEnvironment } from "../environments.js";
import { getBinaryResponse, type BinaryResponse } from "./fetcher/BinaryResponse.js";
import { toRawResponse, type RawResponse, type WithRawResponse } from "./fetcher/RawResponse.js";
import { Supplier } from "./fetcher/Supplier.js";
import { rateLimitResetAtMs, resolveHeaders, retryAfterDelayMs } from "./headers.js";
import * as url from "./url/index.js";

export interface OperationSpec {
    method: string;
    path: string;
    baseUrl?: string;
    /** Approved Clockify service family this operation belongs to (P02-06,
     *  ROUTE-002). Source evidence only here -- routing selection consuming
     *  it is a follow-up packet; baseUrl remains the fallback host. */
    service?: "regular" | "reports" | "audit";
    pathParams?: Record<string, unknown>;
    queryParams?: Record<string, unknown>;
    body?: unknown;
    contentType?: string;
    multipart?: boolean;
    responseType?: "json" | "binary" | "mixed" | "void";
}

export namespace PassthroughRequest { export type RequestOptions = RequestOptionsShape; }
export interface RequestOptionsShape {
    /** "strict" resolves a JSON operation with parsed JSON or rejects with the HTTP
     *  context, whatever the media type, when the success body is empty, unreadable
     *  or malformed. A 204 has no body to decode. Defaults to "tolerant". */
    jsonDecoding?: "strict" | "tolerant";
    timeoutInSeconds?: number;
    maxRetries?: number;
    /** Retry PUT/DELETE too (RETRY-001). Off by default: a network failure or
     *  5xx after a mutation is ambiguous -- the server may have already
     *  applied it. Never applies to POST/PATCH in 1.0. */
    retryMutationMethods?: boolean;
    abortSignal?: AbortSignal;
    queryParams?: Record<string, unknown>;
    headers?: Record<string, unknown>;
    addonToken?: string;
}

export async function request<T>(clientOptions: any, operation: OperationSpec, requestOptions?: RequestOptionsShape): Promise<WithRawResponse<T>> {
    const maxRetries = validateMaxRetries(requestOptions?.maxRetries ?? clientOptions.maxRetries ?? 2);
    const timeoutInSeconds = validateTimeout(requestOptions?.timeoutInSeconds ?? clientOptions.timeoutInSeconds);
    const retryMutationMethods = requestOptions?.retryMutationMethods ?? clientOptions.retryMutationMethods ?? false;
    assertNotAborted(requestOptions?.abortSignal);
    const baseUrl = await resolveBaseUrl(clientOptions, operation.baseUrl, operation.service, requestOptions?.abortSignal);
    assertNotAborted(requestOptions?.abortSignal);
    let pathname = operation.path.replace(/^\/+/, "");
    for (const [key, value] of Object.entries(operation.pathParams ?? {})) {
        // A replacer function, never a replacement string: "$&"-style
        // patterns in a value must not be interpreted.
        const segment = pathSegment(key, value);
        pathname = pathname.replace(new RegExp("\\{" + key + "\\}", "g"), () => segment);
    }
    const requestUrl = new URL(url.join(String(baseUrl), pathname));
    for (const [key, value] of Object.entries({ ...(operation.queryParams ?? {}), ...(requestOptions?.queryParams ?? {}) })) {
        if (value == null) continue;
        if (Array.isArray(value)) {
            for (const item of value) if (item != null) requestUrl.searchParams.append(key, queryValue(key, item));
        } else {
            requestUrl.searchParams.set(key, queryValue(key, value));
        }
    }

    const optionHeaders = await abortable(requestOptions?.abortSignal, () => resolveHeaders(clientOptions.headers));
    const requestHeaders = await abortable(requestOptions?.abortSignal, () => resolveHeaders(requestOptions?.headers));
    assertNotAborted(requestOptions?.abortSignal);
    // set(), in order, so a per-request header REPLACES the client default
    // whatever its casing. Client headers are stored lower-cased, so spreading
    // both into one object kept "x-foo" and "X-Foo" as two keys and the
    // Headers constructor then combined them into "default, override".
    const headers = new Headers();
    for (const source of [optionHeaders, requestHeaders]) {
        for (const [key, value] of Object.entries(source)) setHeader(headers, key, value);
    }
    const auth = await abortable(requestOptions?.abortSignal, () => clientOptions.authProvider.getAuthRequest({ endpointMetadata: { method: operation.method, path: operation.path } }));
    assertNotAborted(requestOptions?.abortSignal);
    await abortable(requestOptions?.abortSignal, () => applyAuthenticationHeaders(headers, auth.headers,
        () => requestOptions?.addonToken ?? Supplier.get(clientOptions.addonToken)));

    const init: RequestInit = { method: operation.method, headers, redirect: "manual", signal: requestOptions?.abortSignal ?? null };
    if (operation.body !== undefined) {
        if (operation.multipart) {
            const form = new FormData();
            for (const [key, value] of Object.entries(operation.body as Record<string, unknown>)) {
                appendFormValue(form, key, value);
            }
            headers.delete("Content-Type");
            init.body = form;
        } else {
            headers.set("Content-Type", operation.contentType ?? "application/json");
            init.body = JSON.stringify(operation.body);
        }
    }

    const template = new Request(requestUrl, init);
    assertNotAborted(requestOptions?.abortSignal);
    // A binary body is handed over as a stream and a void one is discarded;
    // every other success body is read to its end before the call returns.
    const readsWholeBody = operation.responseType !== "binary" && operation.responseType !== "mixed" && operation.responseType !== "void";
    try {
        return await executeRequest(
            clientOptions.fetch ?? fetch,
            template,
            { maxRetries, timeoutInSeconds, retryMutationMethods, readsWholeBody },
            async (response) => {
                const rawResponse = toRawResponse(response);
                // Error responses use their own media type. A binary success
                // declaration must not hide a JSON error envelope inside a
                // BinaryResponse wrapper.
                if (!response.ok) {
                    let body: unknown;
                    try {
                        body = await parseBody(response, "json");
                    } catch (cause) {
                        const error = errorForResponse(response.status, undefined, rawResponse);
                        Object.defineProperty(error, "cause", { value: cause, writable: true, configurable: true });
                        throw error;
                    }
                    throw errorForResponse(response.status, body, rawResponse);
                }
                let data: unknown;
                try {
                    data = await parseBody(response, operation.responseType, requestOptions?.jsonDecoding);
                } catch (cause) {
                    throw bodyReadFailure(response, rawResponse, cause);
                }
                return { data: data as T, rawResponse };
            },
        );
    } catch (cause) {
        if (cause instanceof FinalResponseError) throw cause.cause;
        if (cause instanceof ClockifyApiTimeoutError) throw cause;
        if (cause instanceof ClockifyApiError) throw cause;
        // A blocked redirect is a deliberate security stop, not a transport
        // failure: surface the RedirectNotAllowedError itself, never a
        // status-less ClockifyApiError that reads as a retryable network error.
        if (isBlockedRedirectError(cause)) throw cause;
        if (requestOptions?.abortSignal?.aborted) throw abortReason(requestOptions.abortSignal);
        const error = new ClockifyApiError({ message: cause instanceof Error ? cause.message : "Request failed", cause });
        // An earlier ambiguous attempt must survive this wrapping, or a write
        // re-sent after a 5xx would read as never sent when its last attempt
        // failed to connect. It is read from the template, not from the
        // transport error, which a hook may have frozen.
        if (isAmbiguous(template)) markAmbiguous(error);
        throw error;
    }
}

async function parseBody(response: Response, responseType: OperationSpec["responseType"], jsonDecoding: "strict" | "tolerant" = "tolerant"): Promise<unknown> {
    if (responseType === "binary" || responseType === "mixed") {
        return getBinaryResponse(response) satisfies BinaryResponse;
    }
    if (responseType === "void" || response.status === 204) {
        // Nothing reads this body. Release it now rather than leaving the
        // stream, and the connection behind it, open until garbage collection.
        void discardBody(response);
        return undefined;
    }
    // A failed read rejects here, before any decoding: a body that never
    // arrived is a transport failure (bodyReadFailure), not malformed JSON.
    const text = await response.text();
    if (jsonDecoding === "strict") {
        try {
            return JSON.parse(text);
        } catch (cause) {
            throw new ClockifyResponseDecodeError({ message: "Invalid JSON response", statusCode: response.status, rawResponse: toRawResponse(response), cause });
        }
    }
    if (text === "") return undefined;
    const mediaType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
    if (mediaType === "application/json" || mediaType?.endsWith("+json")) {
        try {
            return JSON.parse(text);
        } catch {
            return text;
        }
    }
    return text;
}

/**
 * The status line arrived but the body did not: the connection failed while it
 * was read. That is a transport failure, not an answer, so it is marked for the
 * retry loop and for errors.ts, which promotes it to a ClockifyConnectionError
 * that keeps the status. A decode error, a timeout and an abort pass through.
 */
function bodyReadFailure(response: Response, rawResponse: RawResponse, cause: unknown): unknown {
    if (cause instanceof ClockifyApiError || cause instanceof ClockifyApiTimeoutError || isAbortError(cause)) return cause;
    const detail = cause instanceof Error ? ": " + cause.message : "";
    const error = new ClockifyApiError({ message: "The response body could not be read" + detail, statusCode: response.status, rawResponse, cause });
    latch(error, BODY_READ_FAILED, true);
    return error;
}

/**
 * Encode one path parameter as exactly one URL path segment.
 *
 * Missing, empty and dot-segment values are refused instead of sent. The URL
 * parser resolves "." and ".." and an empty segment collapses onto the parent
 * collection, so "tasks/{taskId}" with ".." would address the parent project
 * -- a DELETE meant for one task would land on something else entirely.
 */
function pathSegment(name: string, value: unknown): string {
    if (value == null) {
        throw new TypeError("ClockifyApiClient: path parameter " + JSON.stringify(name) + " is required");
    }
    const text = String(value);
    if (text === "" || text === "." || text === "..") {
        throw new TypeError("ClockifyApiClient: path parameter " + JSON.stringify(name) + " must be a non-empty identifier, not " + JSON.stringify(text));
    }
    return url.encodePathParam(text);
}

/** Serialize one query value. A Date is sent as ISO-8601 (String() would send
 *  the locale form) and a value with no string form is refused instead of
 *  being sent as the literal "[object Object]". */
function queryValue(name: string, value: unknown): string {
    if (value instanceof Date) {
        if (Number.isNaN(value.getTime())) {
            throw new TypeError("ClockifyApiClient: query parameter " + JSON.stringify(name) + " is an invalid Date");
        }
        return value.toISOString();
    }
    const text = String(value);
    if (typeof value === "object" && text === "[object Object]") {
        throw new TypeError("ClockifyApiClient: query parameter " + JSON.stringify(name) + " must be a string, number, boolean, Date, or an array of those");
    }
    return text;
}

/** headers.set() that never echoes the value. The platform's own TypeError
 *  quotes the rejected value, and a header value is routinely a credential. */
function setHeader(headers: Headers, name: string, value: string): void {
    try {
        headers.set(name, value);
    } catch {
        throw new TypeError("ClockifyApiClient: header " + JSON.stringify(name) + " has a name or value that is not valid in an HTTP header");
    }
}

async function applyAuthenticationHeaders(
    headers: Headers,
    authHeaders: Record<string, unknown>,
    getFallbackToken: () => unknown,
): Promise<void> {
    const configuredSchemes = new Set(
        Object.entries(authHeaders)
            .filter(([, value]) => value != null)
            .map(([key]) => key.toLowerCase())
            .filter((key) => key === "x-api-key" || key === "x-addon-token"),
    );
    if (configuredSchemes.size === 1) {
        headers.delete("X-Api-Key");
        headers.delete("X-Addon-Token");
    } else if (configuredSchemes.size === 0) {
        const addonToken = await getFallbackToken();
        if (addonToken != null && addonToken !== "") {
            headers.delete("X-Api-Key");
            headers.delete("X-Addon-Token");
            setHeader(headers, "X-Addon-Token", String(addonToken));
        }
    }
    for (const [key, value] of Object.entries(authHeaders)) {
        if (value != null) setHeader(headers, key, String(value));
    }
    if (headers.has("X-Api-Key") && headers.has("X-Addon-Token")) {
        throw new TypeError("ClockifyApiClient: authentication must resolve to exactly one of X-Api-Key or X-Addon-Token");
    }
}

function errorForResponse(statusCode: number, body: unknown, rawResponse: RawResponse): ClockifyApiError {
    switch (statusCode) {
        case 400:
            return new apiErrors.BadRequestError(body, rawResponse);
        case 401:
            return new apiErrors.UnauthorizedError(body, rawResponse);
        case 403:
            return new apiErrors.ForbiddenError(body, rawResponse);
        case 404:
            return new apiErrors.NotFoundError(body, rawResponse);
        case 405:
            return new apiErrors.MethodNotAllowedError(body, rawResponse);
        default:
            return new ClockifyApiError({ statusCode, body, rawResponse });
    }
}

function appendFormValue(form: FormData, key: string, value: unknown): void {
    if (value == null) return;
    if (Array.isArray(value)) {
        for (const item of value) appendFormValue(form, key, item);
        return;
    }
    if (value instanceof Blob || typeof value === "string") {
        form.append(key, value);
        return;
    }
    if (value instanceof Uint8Array) {
        const bytes = new Uint8Array(value);
        form.append(key, new Blob([bytes.buffer as ArrayBuffer]));
        return;
    }
    form.append(key, String(value));
}

const RETRYABLE_STATUS_CODES = new Set([408, 429, 500, 502, 503, 504]);
// Read-only by default (RETRY-001, P02-09): a network failure or 5xx after a
// mutation is ambiguous -- the server may have already applied it -- so PUT
// and DELETE are only retried with the explicit retryMutationMethods opt-in.
// POST/PATCH are never auto-retried in 1.0 regardless of that flag.
const RETRYABLE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const RETRYABLE_MUTATION_METHODS = new Set(["PUT", "DELETE"]);

interface ExecuteRequestOptions {
    maxRetries: number;
    timeoutInSeconds: number | undefined;
    retryMutationMethods: boolean;
    /** consume reads a 2xx body to its end before it returns. */
    readsWholeBody: boolean;
}

type ExecuteOutcome<T> =
    | { kind: "complete"; value: T }
    | { kind: "error"; error: unknown }
    | { kind: "retry"; response: Response };

class FinalResponseError {
    constructor(readonly cause: unknown) {}
}

// Cross-module latches shared with wrapper/composed-fetch.ts and
// wrapper/errors.ts through the global symbol registry (this generated module
// cannot import the hand-written wrapper, and ESM and CJS builds load
// separate copies of each module). All are non-enumerable properties.
//   BLOCKED_REDIRECT on the attempt Request: composed-fetch blocked a redirect
//                    for it; the value is the RedirectNotAllowedError.
//   BODY_READ_FAILED on an error: the connection failed while a response body
//                    was read; errors.ts promotes it to a connection error.
//   READS_WHOLE_BODY on the attempt Request: consume reads a 2xx body to its
//                    end, so composed-fetch may read it ahead to retry a cut.
//   NOT_SENT         on the attempt Request: true when a request pacer held it
//                    and never sent it; on a timeout error: that, with no
//                    earlier ambiguous attempt, so it is definitely failed.
//   ANSWERED_2XX     on the attempt Request: the 2xx status composed-fetch
//                    received for it, set before any hook runs.
const BLOCKED_REDIRECT = Symbol.for("@apet97/clockify115-sdk.blockedRedirect");
const BODY_READ_FAILED = Symbol.for("@apet97/clockify115-sdk.bodyReadFailed");
const READS_WHOLE_BODY = Symbol.for("@apet97/clockify115-sdk.readsWholeBody");
const NOT_SENT = Symbol.for("@apet97/clockify115-sdk.notSent");
const ANSWERED_2XX = Symbol.for("@apet97/clockify115-sdk.answered2xx");

// The objects of a write whose earlier attempt had an ambiguous outcome (5xx,
// timeout or transport failure after dispatch), so classifyWriteOutcome must
// never call its final failure "definitely-failed": the template, which only
// the SDK holds, an attempt Request composed-fetch latched, and the final
// Response or error. A WeakSet rather than a property, because a hook can
// freeze the Response or error it is handed. composed-fetch and errors.ts, and
// the ESM and CJS builds, share it through the global symbol registry.
const ambiguousWrites = ((globalThis as Record<symbol, unknown>)[Symbol.for("@apet97/clockify115-sdk.ambiguousWrites")] ??=
    new WeakSet<object>()) as WeakSet<object>;

function markAmbiguous(target: unknown): void {
    if (typeof target === "object" && target !== null) ambiguousWrites.add(target);
}

function isAmbiguous(target: unknown): boolean {
    return typeof target === "object" && target !== null && ambiguousWrites.has(target);
}

function latch(target: unknown, key: symbol, value: unknown): void {
    if (typeof target !== "object" || target === null) return;
    try {
        Object.defineProperty(target, key, { value, configurable: true });
    } catch {
        // A frozen or exotic object cannot carry the latch.
    }
}

function latched(target: unknown, key: symbol): unknown {
    return typeof target === "object" && target !== null ? (target as Record<symbol, unknown>)[key] : undefined;
}

function isBlockedRedirectError(cause: unknown): boolean {
    // Matched by name: the class lives in the hand-written wrapper.
    return (
        typeof cause === "object" &&
        cause !== null &&
        (cause as { name?: unknown }).name === "RedirectNotAllowedError"
    );
}

async function executeRequest<T>(
    fetchFn: typeof fetch,
    template: Request,
    options: ExecuteRequestOptions,
    consume: (response: Response) => T | PromiseLike<T>,
): Promise<T> {
    const method = template.method.toUpperCase();
    const methodRetryable = RETRYABLE_METHODS.has(method) || (options.retryMutationMethods && RETRYABLE_MUTATION_METHODS.has(method));
    const mayRetry = options.maxRetries > 0 && methodRetryable;
    const isWrite = !RETRYABLE_METHODS.has(method);
    // Marked on the template once a write is re-sent, here or by the composed
    // loop: the attempt before it may have applied.
    const resent = (): void => {
        if (isWrite) markAmbiguous(template);
    };
    const ambiguous = (): boolean => isAmbiguous(template);
    const remember = <E>(error: E, response?: Response): E => {
        if (ambiguous() || isAmbiguous(response)) markAmbiguous(error);
        return error;
    };
    // A write that received a 2xx status applied, or may have: it is never
    // sent again, whatever ends its attempt after the status -- a cut body
    // (consume below), or a timeout that wins while an afterResponse hook or
    // the body read still runs. composed-fetch marks the attempt with the
    // status before its hooks run, and consume records it; a timeout error
    // keeps it.
    let current: Request | undefined;
    let answeredStatus: number | undefined;
    const writeAnswer = (): number | undefined => {
        if (!isWrite) return undefined;
        const marked = latched(current, ANSWERED_2XX);
        return answeredStatus ?? (typeof marked === "number" ? marked : undefined);
    };
    const send = async (attempt: Request): Promise<Response> => {
        current = attempt;
        answeredStatus = undefined;
        if (options.readsWholeBody) latch(attempt, READS_WHOLE_BODY, true);
        try {
            return await fetchFn(attempt);
        } finally {
            if (isAmbiguous(attempt)) resent();
        }
    };
    assertNotAborted(template.signal);
    if (mayRetry) cloneOf(template);

    for (let attempt = 0; ; attempt++) {
        assertNotAborted(template.signal);
        let outcome: ExecuteOutcome<T>;
        try {
            outcome = await dispatchTemplate(
                send,
                template,
                options.timeoutInSeconds,
                async (response): Promise<ExecuteOutcome<T>> => {
                    if (response.ok) answeredStatus = response.status;
                    if (
                        mayRetry &&
                        attempt < options.maxRetries &&
                        RETRYABLE_STATUS_CODES.has(response.status)
                    ) {
                        void discardBody(response);
                        return { kind: "retry", response };
                    }
                    try {
                        if (ambiguous()) markAmbiguous(response);
                        return { kind: "complete", value: await consume(response) };
                    } catch (error) {
                        // A body that stopped arriving is a transport failure:
                        // a read enters the replay-safe retry branch below like
                        // one that came before the headers. A write was answered
                        // 2xx, so it applied: it ends here, never sent again.
                        // HTTP and parser errors were never retryable, so they
                        // return as data.
                        if (latched(error, BODY_READ_FAILED) === true && !isWrite) throw remember(error, response);
                        return { kind: "error", error: remember(error, response) };
                    }
                },
            );
        } catch (caught) {
            const answer = writeAnswer();
            const cause =
                answer !== undefined && caught instanceof ClockifyApiTimeoutError && caught.statusCode === undefined
                    ? new ClockifyApiTimeoutError(caught.message, { cause: caught.cause, statusCode: answer })
                    : caught;
            // F1: a blocked redirect is terminal -- never slept on, never re-sent.
            if (isBlockedRedirectError(cause)) throw remember(cause);
            if (cause instanceof ClockifyApiTimeoutError && template.signal.aborted) throw cause;
            if (isAbortError(cause)) throw cause;
            assertNotAborted(template.signal);
            if (!mayRetry || attempt >= options.maxRetries || answer !== undefined) throw remember(cause);
            resent();
            await abortableDelay(retryDelayMs(undefined, attempt), template.signal);
            continue;
        }
        if (outcome.kind === "complete") {
            releaseReplay(template);
            return outcome.value;
        }
        if (outcome.kind === "error") throw new FinalResponseError(outcome.error);
        resent();
        assertNotAborted(template.signal);
        await abortableDelay(retryDelayMs(outcome.response, attempt), template.signal);
    }
}

type DispatchWinner =
    | { kind: "caller"; reason: unknown }
    | { kind: "timeout"; error: ClockifyApiTimeoutError };

// A derived Request follows its source's signal weakly, so the links between the
// caller's signal and the transport must outlive this call for as long as the
// body can still be read. Keyed by the stream, which the transport itself holds.
const bodyRequests = new WeakMap<object, readonly Request[]>();

function keepAbortable(response: Response, ...requests: Request[]): Response {
    const body: unknown = response.body;
    if (typeof body === "object" && body !== null) bodyRequests.set(body, [...(bodyRequests.get(body) ?? []), ...requests]);
    return response;
}

// undici 6 (Node 22) cancels the source's body when its clone is collected, so a
// template keeps its clones until no attempt can follow.
const clones = new WeakMap<Request, Request[]>();

function cloneOf(template: Request): Request {
    const copy = template.clone();
    clones.set(template, [...(clones.get(template) ?? []), copy]);
    return copy;
}

/** No attempt follows: free the copies of a streamed body kept for replay. */
function releaseReplay(template: Request): void {
    for (const { body } of [template, ...(clones.get(template) ?? [])]) void body?.cancel().catch(() => undefined);
}

/** One attempt at the template. A clone alone can be collected without following its signal. */
function attemptOf(template: Request, signal: AbortSignal): Request {
    const copy = cloneOf(template);
    return new Request(copy, { ...preservedRequestInit(copy), headers: copy.headers, signal });
}

async function dispatchTemplate<T>(
    fetchFn: (attempt: Request) => Promise<Response>,
    template: Request,
    timeoutInSeconds: number | undefined,
    consume: (response: Response) => T | PromiseLike<T>,
): Promise<T> {
    assertNotAborted(template.signal);
    if (timeoutInSeconds === undefined) {
        const attempt = attemptOf(template, template.signal);
        const response = await abortable(template.signal, () => fetchFn(attempt), discardBody);
        assertNotAborted(template.signal);
        const value = await abortable(template.signal, () => consume(keepAbortable(response, template, attempt)));
        assertNotAborted(template.signal);
        return value;
    }
    const controller = new AbortController();
    let winner: DispatchWinner | undefined;
    const win = (candidate: DispatchWinner): void => {
        if (winner !== undefined) return;
        winner = candidate;
        controller.abort(candidate.kind === "caller" ? candidate.reason : candidate.error);
    };
    const throwWinner = (): void => {
        const current = winner;
        if (current?.kind === "caller") throw current.reason;
        if (current?.kind === "timeout") throw current.error;
    };
    const onAbort = (): void => win({ kind: "caller", reason: abortReason(template.signal) });
    template.signal.addEventListener("abort", onAbort, { once: true });
    if (template.signal.aborted) onAbort();
    let timedAttempt: Request | undefined;
    const timeout = setTimeout(() => {
        const error = new ClockifyApiTimeoutError("Request timed out");
        win({ kind: "timeout", error });
        // The abort has reached the transport by now, before any hook ran: a
        // request pacer that held this attempt unsent has latched it. With no
        // earlier ambiguous attempt, nothing of this call was sent.
        if (latched(timedAttempt, NOT_SENT) === true && !isAmbiguous(template)) latch(error, NOT_SENT, true);
    }, Math.min(timeoutInSeconds * 1000, MAX_TIMER_MS));
    try {
        throwWinner();
        // The timer and caller listener end with this attempt, but a
        // client.fetch() caller reads the body later: tie the request to the
        // caller signal directly so it still cancels that read.
        timedAttempt = attemptOf(template, AbortSignal.any([template.signal, controller.signal]));
        const sent = timedAttempt;
        const response = await abortable(controller.signal, () => fetchFn(sent), discardBody);
        throwWinner();
        const value = await abortable(controller.signal, () => consume(keepAbortable(response, template, sent)));
        throwWinner();
        return value;
    } catch (cause) {
        // fix-F1-residual: the timeout can win while composed-fetch is still
        // awaiting a hook for a 3xx it already blocked. The attempt is a
        // blocked redirect, not a timed-out transport attempt, so surface the
        // RedirectNotAllowedError (which the retry loop never re-sends). A
        // caller abort still wins: its reason is the caller's contract.
        const blocked = latched(timedAttempt, BLOCKED_REDIRECT);
        if (blocked !== undefined && winner?.kind !== "caller") throw blocked;
        throwWinner();
        throw cause;
    } finally {
        clearTimeout(timeout);
        template.signal.removeEventListener("abort", onAbort);
    }
}

function validateMaxRetries(value: unknown): number {
    if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value) || value < 0) {
        throw new TypeError("ClockifyApiClient: maxRetries must be a finite integer greater than or equal to zero");
    }
    return value;
}

// A longer delay overflows the timer, which then fires after 1 ms.
const MAX_TIMER_MS = 2 ** 31 - 1;

function validateTimeout(value: unknown): number | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
        throw new TypeError("ClockifyApiClient: timeoutInSeconds must be finite and greater than zero");
    }
    return value;
}

function abortReason(signal: AbortSignal): unknown {
    return signal.reason;
}

function isAbortError(cause: unknown): boolean {
    // Constructor identity is not stable across realms or fetch polyfills.
    return (
        typeof cause === "object" &&
        cause !== null &&
        (cause as { name?: unknown }).name === "AbortError"
    );
}

function assertNotAborted(signal: AbortSignal | null | undefined): void {
    if (signal?.aborted) throw abortReason(signal);
}

// A response that arrives after its attempt was abandoned has no consumer, so
// nothing else releases its stream. Runs detached and never throws: a body may be
// locked, already errored, or a polyfill without cancel.
async function discardBody(response: Response): Promise<void> {
    try {
        await response.body?.cancel();
    } catch {
        // Best-effort cleanup.
    }
}

function abortable<T>(
    signal: AbortSignal | null | undefined,
    start: () => T | PromiseLike<T>,
    onAbandoned?: (value: T) => Promise<void>,
): Promise<T> {
    if (signal == null) return Promise.resolve().then(start);
    if (signal.aborted) return Promise.reject(abortReason(signal));
    return new Promise<T>((resolve, reject) => {
        let settled = false;
        const finish = (complete: () => void): void => {
            if (settled) return;
            settled = true;
            signal.removeEventListener("abort", onAbort);
            complete();
        };
        const onAbort = (): void => finish(() => reject(abortReason(signal)));
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) {
            onAbort();
            return;
        }
        let started: T | PromiseLike<T>;
        try {
            started = start();
        } catch (cause) {
            finish(() => reject(cause));
            return;
        }
        Promise.resolve(started).then(
            (value) => {
                if (settled) {
                    void onAbandoned?.(value);
                    return;
                }
                finish(() => resolve(value));
            },
            (cause: unknown) => finish(() => reject(cause)),
        );
    });
}

const RETRY_MAX_DELAY_MS = 60_000;

function jitter(ms: number): number {
    const spread = ms * (1 + (Math.random() - 0.5) * 0.4);
    return Math.min(RETRY_MAX_DELAY_MS, Math.max(0, spread));
}

function retryDelayMs(response: Response | undefined, attempt: number): number {
    // A header only decides the delay when it names a usable wait. A negative
    // Retry-After, a Retry-After date in the past, or an X-RateLimit-Reset
    // epoch that is not in the future (a skewed clock, or a server sending
    // delta-seconds) falls through to exponential backoff -- clamping those to
    // 0ms retried a rate-limited request immediately, with no backoff at all.
    // "Retry-After: 0" is the one explicit "retry now".
    const retryAfter = response?.headers.get("Retry-After");
    if (retryAfter != null) {
        const delay = retryAfterDelayMs(retryAfter);
        if (delay !== undefined) return Math.min(RETRY_MAX_DELAY_MS, delay);
    }
    const reset = response?.headers.get("X-RateLimit-Reset");
    if (reset != null) {
        const resetAt = rateLimitResetAtMs(reset);
        if (resetAt !== undefined) {
            const delay = resetAt - Date.now();
            if (delay > 0) return Math.min(RETRY_MAX_DELAY_MS, delay);
        }
    }
    return jitter(Math.min(RETRY_MAX_DELAY_MS, 1000 * 2 ** attempt));
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
    assertNotAborted(signal);
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            signal.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            clearTimeout(timer);
            signal.removeEventListener("abort", onAbort);
            reject(abortReason(signal));
        };
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
    });
}

const CLOCKIFY_API_HOSTS = new Set(["api.clockify.me", "reports.api.clockify.me", "auditlog-api.api.clockify.me", "developer.clockify.me", "euc1.clockify.me", "use2.clockify.me", "euw2.clockify.me", "apse2.clockify.me"]);
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const SUBDOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

// Trust decision, not a DNS lookup: any single-label <label>.clockify.me
// host is Clockify-controlled first-party infrastructure (a documented
// workspace-subdomain). Mirrors wrapper/internal/authenticated-boundary-fetch.ts's
// isApprovedWorkspaceSubdomainHost + wrapper/internal/subdomain-label.ts's
// isValidSubdomainLabel -- wrapper/tests/authenticated-host-equality.test.ts
// keeps the two copies equal.
function isApprovedWorkspaceSubdomainHost(hostname: string): boolean {
    const suffix = ".clockify.me";
    if (!hostname.endsWith(suffix)) return false;
    const label = hostname.slice(0, -suffix.length);
    if (label.length === 0 || label !== label.toLowerCase() || label.includes(".")) return false;
    if (label.startsWith("xn--") || label.startsWith("-") || label.endsWith("-")) return false;
    return SUBDOMAIN_LABEL_RE.test(label);
}

function validatedBaseUrl(value: unknown, allowNonClockifyHttpsHost: boolean): URL {
    let parsed: URL;
    try { parsed = new URL(String(value)); }
    catch { throw new TypeError("ClockifyApiClient: base URL must be an absolute URL"); }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new TypeError("ClockifyApiClient: base URL must use the HTTP or HTTPS protocol");
    }
    if (parsed.username || parsed.password) {
        throw new TypeError("ClockifyApiClient: base URL must not contain embedded credentials");
    }
    if (/[?#]/.test(parsed.href)) throw new TypeError("ClockifyApiClient: base URL must not contain a query string or fragment");
    const loopback = LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
    if (!loopback && parsed.protocol !== "https:") throw new TypeError("ClockifyApiClient: base URL must use HTTPS for non-loopback hosts");
    const host = parsed.hostname.toLowerCase();
    if (!loopback && !CLOCKIFY_API_HOSTS.has(host) && !isApprovedWorkspaceSubdomainHost(host) && !allowNonClockifyHttpsHost) {
        throw new TypeError("ClockifyApiClient: base URL host " + JSON.stringify(parsed.hostname) + " is not an allowlisted Clockify host");
    }
    return parsed;
}

async function resolveBaseUrl(clientOptions: any, operationBaseUrl?: string, operationService?: string, signal?: AbortSignal): Promise<URL> {
    const suppliedBaseUrl = await abortable(signal, () => Supplier.get(clientOptions.baseUrl));
    const suppliedEnvironment = suppliedBaseUrl === undefined
        ? await abortable(signal, () => Supplier.get(clientOptions.environment))
        : undefined;
    const serviceBaseUrl = operationService ? clientOptions.serviceBaseUrls?.[operationService] : undefined;
    return validatedBaseUrl(
        suppliedBaseUrl ?? suppliedEnvironment ?? serviceBaseUrl ?? operationBaseUrl ?? ClockifyApiEnvironment.Default,
        clientOptions.allowNonClockifyHttpsHost === true,
    );
}

function passthroughInputUrl(input: Request | string | URL, baseUrl: URL): URL {
    const raw = input instanceof Request ? input.url : input instanceof URL ? input.toString() : input;
    if (/^[a-z][a-z\d+.-]*:/i.test(raw) || raw.startsWith("//")) return new URL(raw, baseUrl);
    return new URL(url.join(baseUrl.toString(), raw));
}

function appendPassthroughQuery(target: URL, query: Record<string, unknown> | undefined): void {
    for (const [key, value] of Object.entries(query ?? {})) {
        if (value == null) continue;
        target.searchParams.delete(key);
        for (const item of Array.isArray(value) ? value : [value]) {
            if (item != null) target.searchParams.append(key, queryValue(key, item));
        }
    }
}

function preservedRequestInit(request: Request): RequestInit {
    return {
        method: request.method,
        cache: request.cache,
        credentials: request.credentials,
        integrity: request.integrity,
        keepalive: request.keepalive,
        mode: request.mode,
        redirect: request.redirect,
        referrer: request.referrer,
        referrerPolicy: request.referrerPolicy,
        signal: request.signal,
    };
}

// source carries what a Request does not expose, such as a dispatcher. One set
// on the input Request itself cannot be read, so it does not survive a new URL.
async function retargetRequest(request: Request, target: URL, source: RequestInit): Promise<Request> {
    if (request.url === target.toString()) return request;
    const init: RequestInit = {
        ...source,
        ...preservedRequestInit(request),
        headers: request.headers,
    };
    if (request.body != null && request.method !== "GET" && request.method !== "HEAD") {
        init.body = await request.arrayBuffer();
    }
    return new Request(target, init);
}

export async function makePassthroughRequest(input: Request | string | URL, init: RequestInit = {}, clientOptions: any, requestOptions?: RequestOptionsShape): Promise<Response> {
    const maxRetries = validateMaxRetries(requestOptions?.maxRetries ?? clientOptions.maxRetries ?? 2);
    const timeoutInSeconds = validateTimeout(requestOptions?.timeoutInSeconds ?? clientOptions.timeoutInSeconds);
    const retryMutationMethods = requestOptions?.retryMutationMethods ?? clientOptions.retryMutationMethods ?? false;
    const effectiveSignal = requestOptions?.abortSignal ?? init.signal ?? (input instanceof Request ? input.signal : undefined);
    assertNotAborted(effectiveSignal);
    const baseUrl = await resolveBaseUrl(clientOptions, undefined, "regular", effectiveSignal);
    assertNotAborted(effectiveSignal);
    const target = passthroughInputUrl(input, baseUrl);
    if (target.username || target.password) throw new TypeError("ClockifyApiClient.fetch: URL must not contain embedded credentials");
    if (target.origin !== baseUrl.origin) throw new TypeError("ClockifyApiClient.fetch: refusing authenticated cross-origin request from " + baseUrl.origin + " to " + target.origin);
    appendPassthroughQuery(target, requestOptions?.queryParams);

    const effectiveRedirect = init.redirect ?? (input instanceof Request ? input.redirect : "manual");
    if (effectiveRedirect === "follow") {
        throw new TypeError("ClockifyApiClient.fetch: redirect follow is not allowed for authenticated requests");
    }

    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    const clientHeaders = await abortable(effectiveSignal, () => resolveHeaders(clientOptions.headers));
    assertNotAborted(effectiveSignal);
    for (const [key, value] of Object.entries(clientHeaders)) setHeader(headers, key, value);
    let initHeaders: Headers;
    try {
        initHeaders = new Headers(init.headers);
    } catch {
        throw new TypeError("ClockifyApiClient.fetch: init.headers has a name or value that is not valid in an HTTP header");
    }
    initHeaders.forEach((value, key) => headers.set(key, value));
    const optionHeaders = await abortable(effectiveSignal, () => resolveHeaders(requestOptions?.headers));
    assertNotAborted(effectiveSignal);
    for (const [key, value] of Object.entries(optionHeaders)) setHeader(headers, key, value);
    const addonToken = requestOptions?.addonToken;
    const authHeaders = clientOptions.getAuthHeaders
        ? await abortable(effectiveSignal, () => clientOptions.getAuthHeaders())
        : {};
    assertNotAborted(effectiveSignal);
    await applyAuthenticationHeaders(headers, authHeaders ?? {}, () => addonToken);

    const propertyInit: RequestInit = {
        ...(input instanceof Request ? preservedRequestInit(input) : {}),
        ...init,
        headers,
        redirect: effectiveRedirect,
        signal: effectiveSignal ?? null,
    };
    const propertyRequest = new Request(input instanceof Request ? input : target, propertyInit);
    const template = await abortable(effectiveSignal, () => retargetRequest(propertyRequest, target, init));
    assertNotAborted(effectiveSignal);
    return await executeRequest(
        clientOptions.fetch ?? fetch,
        template,
        { maxRetries, timeoutInSeconds, retryMutationMethods, readsWholeBody: false },
        (response) => keepAbortable(response, propertyRequest, ...(input instanceof Request ? [input] : [])),
    );
}

export function pickDefined(source: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const key of keys) if (source[key] !== undefined) out[key] = source[key];
    return out;
}

export function bodyFromRequest(source: Record<string, unknown>, keys: readonly string[]): unknown {
    if (!keys.includes("body") && Object.prototype.hasOwnProperty.call(source, "body")) {
        // Envelope arm. A body field that is ALSO set at the top level -- the
        // page cursor iterAll injects into a body-paginated request such as
        // the audit-log search -- is merged over the envelope instead of being
        // dropped (which silently ended the walk after the server's default
        // page). No body field shares a name with a path or query parameter,
        // so nothing else can be captured; with no such field the envelope
        // body is returned untouched.
        const overrides = pickDefined(source, keys);
        const envelope = source.body;
        if (Object.keys(overrides).length === 0 || envelope == null || typeof envelope !== "object" || Array.isArray(envelope)) {
            return envelope;
        }
        return { ...(envelope as Record<string, unknown>), ...overrides };
    }
    return pickDefined(source, keys);
}
`}`;
}

async function writeAuth(outDir) {
    await write(outDir, "auth/HeaderAuthProvider.ts", `${GENERATED_BANNER}import * as core from "../core/index.js";\nimport * as errors from "../errors/index.js";\n\nexport class HeaderAuthProvider implements core.AuthProvider {\n    constructor(private readonly options: HeaderAuthProvider.Options) {}\n    public static canCreate(options: Partial<HeaderAuthProvider.Options>): boolean { return options?.apiKey != null || options?.addonToken != null; }\n    public async getAuthRequest(): Promise<core.AuthRequest> {\n        const apiKey = await core.Supplier.get(this.options.apiKey);\n        if (apiKey != null && apiKey !== "") return { headers: { "X-Api-Key": String(apiKey) } };\n        const addonToken = await core.Supplier.get(this.options.addonToken);\n        if (addonToken != null && addonToken !== "") return { headers: { "X-Addon-Token": String(addonToken) } };\n        throw new errors.ClockifyApiError({ message: HeaderAuthProvider.AUTH_CONFIG_ERROR_MESSAGE });\n    }\n}\n\nexport namespace HeaderAuthProvider {\n    export const AUTH_SCHEME = "ApiKeyAuth" as const;\n    export const AUTH_CONFIG_ERROR_MESSAGE = "Please provide apiKey or addonToken when initializing the client" as const;\n    export type AuthOptions =\n        | { apiKey: core.Supplier<string>; addonToken?: never }\n        | { addonToken: core.Supplier<string>; apiKey?: never }\n        | { apiKey?: never; addonToken?: never };\n    export type Options = AuthOptions;\n    export function createInstance(options: Options): core.AuthProvider { return new HeaderAuthProvider(options); }\n}\n`);
    await write(outDir, "auth/index.ts", `${GENERATED_BANNER}export * from "./HeaderAuthProvider.js";\n`);
}

async function writeErrors(outDir) {
    await write(outDir, "errors/brand.ts", `${GENERATED_BANNER}
// Symbol.for shares the marker between ESM and CJS copies in the same agent.
export function brandErrorClass(type: abstract new (...args: never[]) => Error, name: string): void {
    const brand = Symbol.for("@apet97/clockify115-sdk.errors." + name);
    Object.defineProperty(type.prototype, brand, { value: true });
    Object.defineProperty(type, Symbol.hasInstance, {
        value(this: typeof type, value: unknown): boolean {
            // A consumer's subclass inherits this hook but has its own identity.
            return Function.prototype[Symbol.hasInstance].call(this, value) ||
                (this === type && typeof value === "object" && value !== null &&
                    (value as Record<symbol, unknown>)[brand] === true);
        },
    });
}
`);
    await write(outDir, "errors/ClockifyApiError.ts", `${GENERATED_BANNER}import { brandErrorClass } from "./brand.js";\nimport type * as core from "../core/index.js";\n\n/**\n * A non-2xx response from the Clockify API.\n *\n * \`message\` is deliberately body-free. Clockify echoes submitted values back\n * in its error text, so a message carrying the response body turns the routine\n * \`log(err.message)\` into a way to leak whatever the caller sent. The full body\n * stays on \`body\`, and \`clockifyErrorDetail\` (@apet97/clockify115-sdk/errors) is the\n * opt-in combined string for a surface whose reader is the submitter. Do not put\n * the body back here.\n */\nexport class ClockifyApiError extends Error {\n    public readonly statusCode?: number | undefined;\n    public readonly body?: unknown;\n    public readonly rawResponse?: core.RawResponse | undefined;\n    public override readonly cause?: unknown;\n    constructor({ message, statusCode, body, rawResponse, cause }: { message?: string | undefined; statusCode?: number | undefined; body?: unknown; rawResponse?: core.RawResponse | undefined; cause?: unknown }) {\n        super(buildMessage({ message, statusCode }));\n        Object.setPrototypeOf(this, new.target.prototype);\n        this.name = this.constructor.name;\n        this.statusCode = statusCode;\n        this.body = body;\n        this.rawResponse = rawResponse;\n        if (cause != null) this.cause = cause;\n    }\n}\nfunction buildMessage({ message, statusCode }: { message?: string | undefined; statusCode?: number | undefined }): string {\n    const lines: string[] = [];\n    if (message != null) lines.push(message);\n    if (statusCode != null) lines.push("Status code: " + statusCode);\n    return lines.join("\\n");\n}\nbrandErrorClass(ClockifyApiError, "ClockifyApiError");\n\n/** A successful JSON response could not be decoded in strict mode. */\nexport class ClockifyResponseDecodeError extends ClockifyApiError {}\nbrandErrorClass(ClockifyResponseDecodeError, "ClockifyResponseDecodeError");\n`);
    await write(outDir, "errors/ClockifyApiTimeoutError.ts", `${GENERATED_BANNER}import { brandErrorClass } from "./brand.js";\nexport class ClockifyApiTimeoutError extends Error {\n    public override readonly cause?: unknown;\n    /** The 2xx status of a write answered before its timeout fired; such a write is never sent again. */\n    public readonly statusCode?: number | undefined;\n    constructor(message: string, opts?: { cause?: unknown; statusCode?: number | undefined }) {\n        super(message);\n        Object.setPrototypeOf(this, new.target.prototype);\n        this.name = this.constructor.name;\n        if (opts?.cause != null) this.cause = opts.cause;\n        if (opts?.statusCode != null) this.statusCode = opts.statusCode;\n    }\n}\nbrandErrorClass(ClockifyApiTimeoutError, "ClockifyApiTimeoutError");\n`);
    await write(outDir, "errors/index.ts", `${GENERATED_BANNER}export { ClockifyApiError } from "./ClockifyApiError.js";\nexport { ClockifyApiTimeoutError } from "./ClockifyApiTimeoutError.js";\n`);
    await write(outDir, "errors/handleNonStatusCodeError.ts", `${GENERATED_BANNER}import * as errors from "./index.js";\nexport function handleNonStatusCodeError(error: unknown): never { throw new errors.ClockifyApiError({ message: error instanceof Error ? error.message : "Unknown error", cause: error }); }\n`);
    for (const [name, statusCode] of ERROR_CLASSES) {
        await write(outDir, `api/errors/${name}.ts`, `${GENERATED_BANNER}import { brandErrorClass } from "../../errors/brand.js";\nimport type * as core from "../../core/index.js";\nimport * as errors from "../../errors/index.js";\n\nexport class ${name} extends errors.ClockifyApiError {\n    constructor(body?: unknown, rawResponse?: core.RawResponse) {\n        super({ message: "${name}", statusCode: ${statusCode}, body, rawResponse });\n        Object.setPrototypeOf(this, new.target.prototype);\n        this.name = this.constructor.name;\n    }\n}\nbrandErrorClass(${name}, "${name}");\n`);
    }
    await write(outDir, "api/errors/index.ts", `${GENERATED_BANNER}${ERROR_CLASSES.map(([name]) => `export * from "./${name}.js";`).join("\n")}\n`);
}

async function writeTypes(model, outDir) {
    const typeNames = Object.keys(model.schemas).sort();
    assertNoUnclassifiedShadowSchemas(typeNames);
    const exported = [];
    for (const name of typeNames) {
        if (model.requestTypeNames.has(name) || PRUNED_SCHEMA_NAMES.has(name)) continue;
        const declaration = schemaToDeclaration(name, model.schemas[name], model);
        exported.push(typeBarrelLine(name, declaration));
        await write(outDir, `api/types/${name}.ts`, typeFileSource(declaration));
    }
    await write(outDir, "api/types/index.ts", `${GENERATED_BANNER}${exported.join("\n")}\n`);
}

export function typeBarrelLine(name, declaration) {
    if (/^export (?:declare )?(?:const|let|var|function|class|enum)\b/m.test(declaration)) {
        return `export * from "./${name}.js";`;
    }
    const names = [...declaration.matchAll(/^export (?:type|interface) ([A-Za-z_$][\w$]*)/gm)].map((match) => match[1]);
    if (names.length === 0) {
        throw new Error(`sdk-codegen: api/types/${name}.ts declares nothing the type barrel can re-export`);
    }
    return `export type { ${names.join(", ")} } from "./${name}.js";`;
}

async function writeResources(model, outDir) {
    const operationsByResource = new Map();
    for (const operation of model.operations) {
        const list = operationsByResource.get(operation.resource) ?? [];
        list.push(operation);
        operationsByResource.set(operation.resource, list);
    }

    const resourceIndex = [];
    for (const resource of model.resources) {
        const operations = operationsByResource.get(resource) ?? [];
        const requestNames = await writeResource(model, outDir, resource, operations);
        if (requestNames.length > 0) {
            resourceIndex.push(`export type { ${requestNames.join(", ")} } from "./${resource}/client/requests/index.js";`);
        }
        resourceIndex.push(`export * as ${resource} from "./${resource}/index.js";`);
    }
    await write(outDir, "api/resources/index.ts", `${GENERATED_BANNER}${resourceIndex.join("\n")}\n`);
    await write(outDir, "api/index.ts", `${GENERATED_BANNER}export * from "./errors/index.js";\nexport * from "./resources/index.js";\nexport * from "./types/index.js";\n`);
}

async function writeResource(model, outDir, resource, operations) {
    const className = `${toPascal(resource)}Client`;
    const clientDir = `api/resources/${resource}/client`;
    const requestNames = [];
    for (const operation of operations) {
        if (!operation.requestType) continue;
        requestNames.push(operation.requestType);
        await write(outDir, `${clientDir}/requests/${operation.requestType}.ts`, requestTypeSource(model, operation));
    }
    const exportedRequestNames = [...new Set(requestNames)].sort();
    await write(outDir, `${clientDir}/requests/index.ts`, `${GENERATED_BANNER}${exportedRequestNames.map((name) => `export type { ${name} } from "./${name}.js";`).join("\n")}\n`);
    await write(outDir, `${clientDir}/index.ts`, `${GENERATED_BANNER}export * from "./Client.js";\n`);
    await write(outDir, `api/resources/${resource}/index.ts`, `${GENERATED_BANNER}export * from "./client/index.js";\n`);
    await write(outDir, `api/resources/${resource}/exports.ts`, `${GENERATED_BANNER}export * from "./index.js";\n`);

    const methods = operations.map((operation) => methodSource(operation, className)).join("\n\n");
    await write(outDir, `${clientDir}/Client.ts`, `${GENERATED_BANNER}import type { BaseClientOptions, BaseRequestOptions } from "../../../../BaseClient.js";\nimport { type NormalizedClientOptionsWithAuth, normalizeClientOptionsWithAuth } from "../../../../BaseClient.js";\nimport * as core from "../../../../core/index.js";\nimport type * as ClockifyApi from "../../../index.js";\n\nexport declare namespace ${className} {\n    export type Options = BaseClientOptions;\n    export interface RequestOptions extends BaseRequestOptions {}\n}\n\nexport class ${className} {\n    protected readonly _options: NormalizedClientOptionsWithAuth<${className}.Options>;\n    constructor(options: ${className}.Options) { this._options = normalizeClientOptionsWithAuth(options); }\n\n${indent(methods, 4)}\n}\n`);
    return exportedRequestNames;
}

export function requestTypeSource(model, operation) {
    if (!operation.requestBody) {
        return requestFileSource(`export interface ${operation.requestType} {\n${interfaceBody(requestFields(model, operation))}\n}\n`);
    }

    const body = bodyFields(model, operation);
    const envelopeName = `${operation.requestType}BodyEnvelope`;
    const bodyName = `${operation.requestType}Body`;
    const bodyRequired = operation.requestBody.required === true || body.some((field) => field.required);
    const bodyType = body.length > 0 ? bodyName : typeFromSchema(operation.requestBody.schema, model);
    const envelopeFields = [
        ...requestNonBodyFields(model, operation).map(fieldLine),
        `    body${bodyRequired ? "" : "?"}: ${bodyType};`,
    ];
    const envelope = `export interface ${envelopeName} {\n${envelopeFields.join("\n")}\n}\n`;

    if (body.length === 0) {
        return requestFileSource(`export type ${operation.requestType} = ${envelopeName};\n\n${envelope}`);
    }

    const flattenedName = `${operation.requestType}Flattened`;
    const flattened = `export interface ${flattenedName} {\n${interfaceBody(requestFields(model, operation))}\n}\n`;
    const bodyInterface = `export interface ${bodyName} {\n${body.map(fieldLine).join("\n")}\n}\n`;
    return requestFileSource(
        `export type ${operation.requestType} = ${flattenedName} | ${envelopeName};\n\n${flattened}\n${envelope}\n${bodyInterface}`,
    );
}

function interfaceBody(fields) {
    return fields.map(fieldLine).join("\n") || "    [key: string]: unknown;";
}

function typeFileSource(declaration) {
    const imports = /\bClockifyApi\./.test(declaration)
        ? 'import type * as ClockifyApi from "../index.js";\n\n'
        : "";
    return `${GENERATED_BANNER}${imports}${declaration}\n`;
}

function requestFileSource(declarations) {
    const needsApiImport = /\bClockifyApi\./.test(declarations);
    const imports = needsApiImport
        ? 'import type * as ClockifyApi from "../../../../index.js";\n\n'
        : "";
    return `${GENERATED_BANNER}${imports}${declarations}`;
}

function methodSource(operation, className) {
    const responseType = responseTypeFromOperation(operation);
    const fields = operation.requestType ? requestFields(activeModel, operation) : [];
    const requestOptional = operation.requestType != null && fields.every((field) => !field.required);
    const requestParameter = operation.requestType
        ? `request${requestOptional ? "?" : ""}: ClockifyApi.${operation.requestType},\n        requestOptions?: ${className}.RequestOptions`
        : `requestOptions?: ${className}.RequestOptions`;
    const requestArg = operation.requestType ? (requestOptional ? "(request ?? {})" : "request") : "{}";
    return `/**\n * @param {${operation.requestType ? `ClockifyApi.${operation.requestType}` : `${className}.RequestOptions`}} ${operation.requestType ? "request" : "requestOptions"}\n */\npublic ${operation.methodName}(\n    ${requestParameter},\n): core.HttpResponsePromise<${responseType}> {\n    return core.HttpResponsePromise.fromPromise(\n        core.request<${responseType}>(this._options, ${operationSpecSource(operation, requestArg)}, ${operation.requestType ? "requestOptions" : "requestOptions"}),\n    );\n}`;
}

function operationSpecSource(operation, requestVar) {
    const pathParams = Object.fromEntries(operation.pathParams.map((parameter) => [parameter.name, propertyAccess(requestVar, parameter.name)]));
    const queryParams = Object.fromEntries(operation.queryParams.map((parameter) => [parameter.name, propertyAccess(requestVar, parameter.name)]));
    const bodyKeys = bodyFieldNames(operation);
    const lines = [
        "{",
        `    method: "${operation.httpMethod}",`,
        `    path: "${operation.path}",`,
    ];
    if (operation.baseUrl) lines.push(`    baseUrl: ${JSON.stringify(operation.baseUrl)},`);
    lines.push(`    service: ${JSON.stringify(operation.service)},`);
    if (Object.keys(pathParams).length > 0) lines.push(`    pathParams: ${objectExpression(pathParams)},`);
    if (Object.keys(queryParams).length > 0) lines.push(`    queryParams: ${objectExpression(queryParams)},`);
    if (operation.requestBody) {
        if (bodyKeys.length > 0) lines.push(`    body: core.bodyFromRequest(${requestVar} as unknown as Record<string, unknown>, ${JSON.stringify(bodyKeys)}),`);
        else lines.push(`    body: (${requestVar} as { body?: unknown }).body,`);
        lines.push(`    contentType: "${operation.requestBody.contentType}",`);
        if (operation.requestBody.multipart) lines.push("    multipart: true,");
    }
    lines.push(`    responseType: "${operation.response.type}",`);
    lines.push("}");
    return lines.join("\n");
}

function objectExpression(entries) {
    const lines = ["{"];
    for (const [key, value] of Object.entries(entries)) lines.push(`        ${JSON.stringify(key)}: ${value},`);
    lines.push("    }");
    return lines.join("\n");
}

async function writeClient(model, outDir) {
    const imports = model.resources
        .map((resource) => `import { ${toPascal(resource)}Client } from "./api/resources/${resource}/client/Client.js";`)
        .join("\n");
    const fields = model.resources.map((resource) => `protected _${resource}: ${toPascal(resource)}Client | undefined;`).join("\n    ");
    const getters = model.resources
        .map((resource) => `public get ${resource}(): ${toPascal(resource)}Client { return (this._${resource} ??= new ${toPascal(resource)}Client(this._options)); }`)
        .join("\n\n    ");
    await write(
        outDir,
        "Client.ts",
        `${GENERATED_BANNER}${imports}
import type { BaseClientOptions, BaseRequestOptions } from "./BaseClient.js";
import { type NormalizedClientOptionsWithAuth, normalizeClientOptionsWithAuth } from "./BaseClient.js";
import * as core from "./core/index.js";

export declare namespace ClockifyApiClient {
    export type Options = BaseClientOptions;
    export interface RequestOptions extends BaseRequestOptions {}
}

export class ClockifyApiClient {
    protected readonly _options: NormalizedClientOptionsWithAuth<ClockifyApiClient.Options>;
    ${fields}

    constructor(options: ClockifyApiClient.Options) { this._options = normalizeClientOptionsWithAuth(options); }

    ${getters}

    /**
     * Authenticated raw request against the configured Clockify base URL; resolves
     * with the raw \`Response\`. \`timeoutInSeconds\` bounds the wait for response
     * headers only, while the caller's abort signal (request options -> \`init\` ->
     * input Request) keeps cancelling body consumption after this resolves.
     */
    public async fetch(input: Request | string | URL, init?: RequestInit, requestOptions?: core.PassthroughRequest.RequestOptions): Promise<Response> {
        return core.makePassthroughRequest(input, init, {
            baseUrl: this._options.baseUrl,
            environment: this._options.environment,
            serviceBaseUrls: this._options.serviceBaseUrls,
            allowNonClockifyHttpsHost: this._options.allowNonClockifyHttpsHost,
            headers: this._options.headers,
            timeoutInSeconds: this._options.timeoutInSeconds,
            maxRetries: this._options.maxRetries,
            retryMutationMethods: this._options.retryMutationMethods,
            fetch: this._options.fetch,
            logging: this._options.logging,
            getAuthHeaders: async () => (await this._options.authProvider.getAuthRequest()).headers,
        }, requestOptions);
    }
}
`,
    );
}

function bodyFieldNames(operation) {
    return operation.requestBody ? bodyFields(activeModel, operation).map((field) => field.name) : [];
}

function responseTypeFromOperation(operation) {
    if (operation.response.type === "void") return "void";
    if (operation.response.type === "binary") return "core.BinaryResponse";
    const type = typeFromSchema(operation.response.schema, activeModel);
    const jsonType = operation.response.allowsEmptyBody ? `${type} | undefined` : type;
    return operation.response.type === "mixed" ? `core.BinaryResponse<${jsonType}>` : jsonType;
}
