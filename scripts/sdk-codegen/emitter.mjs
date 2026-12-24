import { ERROR_CLASSES, GENERATED_BANNER } from "./constants.mjs";
import { write, writeReceipt } from "./fs-utils.mjs";
import { indent, propertyAccess, toPascal } from "./naming.mjs";
import { bodyFields, fieldLine, requestFields, requestNonBodyFields, schemaToDeclaration, typeFromSchema } from "./schema.mjs";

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
    /** Permit repeating a PUT or DELETE only when the behaviour model has observed evidence,
     * for this operation and token type, that repeating it is harmless (AM-4).
     * Off by default. A per-request setting overrides the client setting.
     * A 429, its message, a timeout or a 5xx never proves that a write was not applied. */
    retryMutationMethods?: boolean;
    /** Runs once for each write call, before anything is sent. What it throws refuses the write. */
    writePolicy?: core.WritePolicy;
    fetch?: typeof fetch;
    logging?: core.logging.LogConfig | core.logging.Logger;
    auth?: AuthOption;
};

export type BaseClientOptions = BaseClientCommonOptions & HeaderAuthProvider.AuthOptions;

export interface BaseRequestOptions {
    /** Without it, a success body that is not JSON rejects with ClockifyResponseDecodeError,
     *  whatever its media type, and an empty one resolves with undefined. "strict" rejects an
     *  empty body too, except for a 204. "tolerant" gives such a body as text. A report asked
     *  for as a file (\`exportType: "CSV"\`) is given as text. */
    jsonDecoding?: "strict" | "tolerant";
    timeoutInSeconds?: number;
    maxRetries?: number;
    /** Permit repeating a PUT or DELETE only when the behaviour model has observed evidence,
     * for this operation and token type, that repeating it is harmless (AM-4).
     * Off by default. A per-request setting overrides the client setting.
     * A 429, its message, a timeout or a 5xx never proves that a write was not applied. */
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

/** A logged client shows its options, but not what a function returns. A property that is not enumerable would get lost in the copies. */
function hideCredentials<T extends object>(options: T): T {
    const hidden = { ...options } as Record<string, unknown>;
    for (const name of ["apiKey", "addonToken"]) {
        const credential = hidden[name];
        if (credential != null && typeof credential !== "function") hidden[name] = () => credential;
    }
    return hidden as T;
}

export function normalizeClientOptions<T extends BaseClientOptions = BaseClientOptions>(options: T): NormalizedClientOptions<T> {
    return { ...hideCredentials(options), logging: core.logging.createLogger(options.logging), headers: mergeHeaders(options.headers) } as NormalizedClientOptions<T>;
}

export function normalizeClientOptionsWithAuth<T extends BaseClientOptions = BaseClientOptions>(options: T): NormalizedClientOptionsWithAuth<T> {
    const normalized = normalizeClientOptions(options);
    const withProvider = (authProvider: core.AuthProvider) => Object.assign(normalized, { authProvider });
    const { auth } = options;
    if (auth === false) return withProvider(new core.NoOpAuthProvider());
    if (typeof auth === "function") return withProvider({ getAuthRequest: auth });
    if (core.isAuthProvider(auth)) return withProvider(auth);
    if (auth != null) {
        const hidden = hideCredentials(auth);
        Object.assign(normalized, hidden, { auth: hidden });
    }
    return withProvider(normalized.authProvider ?? new HeaderAuthProvider(normalized));
}
`,
    );
}

async function writeCore(outDir) {
    await write(outDir, "core/fetcher/Headers.ts", `${GENERATED_BANNER}let HeadersCtor: typeof globalThis.Headers;\n\nif (typeof globalThis.Headers !== "undefined") {\n    HeadersCtor = globalThis.Headers;\n} else {\n    HeadersCtor = class Headers implements globalThis.Headers {\n        private readonly headers = new Map<string, string[]>();\n        constructor(init?: HeadersInit) {\n            if (init instanceof HeadersCtor) init.forEach((value, key) => this.append(key, value));\n            else if (Array.isArray(init)) for (const [key, value] of init) this.append(String(key), String(value));\n            else if (init) for (const [key, value] of Object.entries(init)) this.append(key, String(value));\n        }\n        append(name: string, value: string): void { const key = name.toLowerCase(); this.headers.set(key, [...(this.headers.get(key) ?? []), value]); }\n        delete(name: string): void { this.headers.delete(name.toLowerCase()); }\n        get(name: string): string | null { const values = this.headers.get(name.toLowerCase()); return values ? values.join(", ") : null; }\n        has(name: string): boolean { return this.headers.has(name.toLowerCase()); }\n        set(name: string, value: string): void { this.headers.set(name.toLowerCase(), [value]); }\n        forEach(callbackfn: (value: string, key: string, parent: Headers) => void, thisArg?: unknown): void { for (const [key, values] of this.headers) callbackfn.call(thisArg, values.join(", "), key, this as unknown as Headers); }\n        getSetCookie(): string[] { return this.headers.get("set-cookie") ?? []; }\n        *entries(): HeadersIterator<[string, string]> { for (const [key, values] of this.headers) yield [key, values.join(", ")]; }\n        *keys(): HeadersIterator<string> { yield* this.headers.keys(); }\n        *values(): HeadersIterator<string> { for (const values of this.headers.values()) yield values.join(", "); }\n        [Symbol.iterator](): HeadersIterator<[string, string]> { return this.entries(); }\n    } as typeof globalThis.Headers;\n}\n\nexport { HeadersCtor as Headers };\n`);
    await write(outDir, "core/fetcher/RawResponse.ts", `${GENERATED_BANNER}import { Headers } from "./Headers.js";\n\nexport type RawResponse = Omit<{\n    [K in keyof Response as Response[K] extends Function ? never : K]: Response[K];\n}, "ok" | "body" | "bodyUsed"> & { readonly expectsId?: boolean };\n\nexport const abortRawResponse: RawResponse = { headers: new Headers(), redirected: false, status: 499, statusText: "Client Closed Request", type: "error", url: "" } as const;\nexport const unknownRawResponse: RawResponse = { headers: new Headers(), redirected: false, status: 0, statusText: "Unknown Error", type: "error", url: "" } as const;\n\nexport function toRawResponse(response: Response): RawResponse {\n    return { headers: response.headers, redirected: response.redirected, status: response.status, statusText: response.statusText, type: response.type, url: response.url };\n}\n\nexport interface WithRawResponse<T> {\n    readonly data: T;\n    readonly rawResponse: RawResponse;\n}\n`);
    await write(outDir, "core/fetcher/HttpResponsePromise.ts", `${GENERATED_BANNER}import type { WithRawResponse } from "./RawResponse.js";\n\nexport class HttpResponsePromise<T> extends Promise<T> {\n    private unwrappedPromise: Promise<T> | undefined;\n    private constructor(private readonly innerPromise: Promise<WithRawResponse<T>>) { super((resolve) => resolve(undefined as T)); }\n    public static fromPromise<T>(promise: Promise<WithRawResponse<T>>): HttpResponsePromise<T> { return new HttpResponsePromise<T>(promise); }\n    public static fromResult<T>(result: WithRawResponse<T>): HttpResponsePromise<T> { return new HttpResponsePromise<T>(Promise.resolve(result)); }\n    private unwrap(): Promise<T> { return (this.unwrappedPromise ??= this.innerPromise.then(({ data }) => data)); }\n    public override then<TResult1 = T, TResult2 = never>(onfulfilled?: ((value: T) => TResult1 | PromiseLike<TResult1>) | null, onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null): Promise<TResult1 | TResult2> { return this.unwrap().then(onfulfilled, onrejected); }\n    public override catch<TResult = never>(onrejected?: ((reason: unknown) => TResult | PromiseLike<TResult>) | null): Promise<T | TResult> { return this.unwrap().catch(onrejected); }\n    public override finally(onfinally?: (() => void) | null): Promise<T> { return this.unwrap().finally(onfinally); }\n    public async withRawResponse(): Promise<WithRawResponse<T>> { return await this.innerPromise; }\n}\n`);
    await write(outDir, "core/fetcher/BinaryResponse.ts", `${GENERATED_BANNER}export type BinaryResponse<TJson = unknown> = {\n    bodyUsed: Response["bodyUsed"];\n    stream: () => Response["body"];\n    arrayBuffer: () => ReturnType<Response["arrayBuffer"]>;\n    blob: () => ReturnType<Response["blob"]>;\n    text: () => ReturnType<Response["text"]>;\n    json<T = TJson>(): Promise<T>;\n    bytes?(): Promise<Uint8Array>;\n};\n\nexport function getBinaryResponse<TJson = unknown>(response: Response): BinaryResponse<TJson> {\n    const binaryResponse: BinaryResponse<TJson> = {\n        get bodyUsed() { return response.bodyUsed; },\n        stream: () => response.body,\n        arrayBuffer: response.arrayBuffer.bind(response),\n        blob: response.blob.bind(response),\n        text: response.text.bind(response),\n        json: response.json.bind(response),\n    };\n    if ("bytes" in response && typeof response.bytes === "function") binaryResponse.bytes = response.bytes.bind(response);\n    return binaryResponse;\n}\n`);
    await write(outDir, "core/fetcher/Supplier.ts", `${GENERATED_BANNER}export type Supplier<T> = T | Promise<T> | (() => T | Promise<T>);\nexport const Supplier = { get: async <T>(supplier: Supplier<T> | undefined): Promise<T | undefined> => typeof supplier === "function" ? await (supplier as () => T | Promise<T>)() : await supplier };\n`);
    await write(outDir, "core/headers.ts", `${GENERATED_BANNER}import { retry } from "../../generated/behavior-policy.js";\nimport { Supplier } from "./fetcher/Supplier.js";\n\nexport function mergeHeaders(...headersArray: (Record<string, unknown> | null | undefined)[]): Record<string, unknown> {\n    const result: Record<string, unknown> = {};\n    for (const [key, value] of headersArray.filter((headers) => headers != null).flatMap((headers) => Object.entries(headers!))) {\n        const insensitiveKey = key.toLowerCase();\n        if (value != null) result[insensitiveKey] = value;\n        else if (insensitiveKey in result) delete result[insensitiveKey];\n    }\n    return result;\n}\n\nexport function mergeOnlyDefinedHeaders(...headersArray: (Record<string, unknown> | null | undefined)[]): Record<string, unknown> {\n    const result: Record<string, unknown> = {};\n    for (const [key, value] of headersArray.filter((headers) => headers != null).flatMap((headers) => Object.entries(headers!))) {\n        if (value != null) result[key.toLowerCase()] = value;\n    }\n    return result;\n}\n
/** X-RateLimit-Reset is an absolute time: epoch seconds (a fraction is dropped) or a date. */
export function rateLimitResetAtMs(value: string): number | undefined {
    const token = value.trim();
    const ms = /^[+-]?[0-9]+(?:[.][0-9]+)?$/.test(token) ? Math.trunc(Number(token)) * 1000 : Date.parse(token);
    return Number.isFinite(ms) ? ms : undefined;
}

/** Accepts up to nine digits of delay seconds or a future RFC 1123 HTTP date. */
export function strictRetryAfterDelayMs(value: string | null | undefined): number | undefined {
    const token = value?.trim();
    if (!token || (!/^[0-9]{1,9}$/.test(token) && new Date(token).toUTCString() !== token)) return undefined;
    return retryAfterDelayMs(token);
}

/** Retry-After accepts delay seconds or an absolute date. */
export function retryAfterDelayMs(value: string): number | undefined {
    const token = value.trim();
    if ((retry.fractionalHint ? /^-?[0-9]+(?:[.][0-9]+)?$/ : /^-?[0-9]+$/).test(token)) {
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
    await write(outDir, "core/index.ts", `${GENERATED_BANNER}export * from "./fetcher/Headers.js";\nexport * from "./fetcher/RawResponse.js";\nexport * from "./fetcher/HttpResponsePromise.js";\nexport * from "./fetcher/BinaryResponse.js";\nexport * from "./fetcher/Supplier.js";\nexport { mergeHeaders, mergeOnlyDefinedHeaders, resolveHeaders } from "./headers.js";\nexport * as logging from "./logging/index.js";\nexport * as url from "./url/index.js";\nexport { bodyFromRequest, isClockifyRateLimitBody, makePassthroughRequest, pickDefined, request, type OperationSpec, type PassthroughRequest, type RequestOptionsShape, type WritePolicy, type WriteRequest } from "./request.js";\nexport type AuthRequest = { headers: Record<string, string> };\nexport interface AuthProvider { getAuthRequest(options?: { endpointMetadata?: EndpointMetadata }): Promise<AuthRequest>; }\nexport function isAuthProvider(value: unknown): value is AuthProvider { return value != null && typeof value === "object" && typeof (value as AuthProvider).getAuthRequest === "function"; }\nexport class NoOpAuthProvider implements AuthProvider { async getAuthRequest(): Promise<AuthRequest> { return { headers: {} }; } }\nexport interface EndpointMetadata { readonly method?: string; readonly path?: string; }\ndeclare const process: { readonly versions?: { readonly node?: string } } | undefined;\nexport const RUNTIME = typeof process !== "undefined" && process.versions?.node\n    ? { type: "node", version: process.versions.node } as const\n    : { type: "browser", version: "unknown" } as const;\n`);
    await write(outDir, "core/exports.ts", `${GENERATED_BANNER}export * from "./index.js";\n`);
    await write(outDir, "core/request.ts", requestRuntimeSourceWithTimeoutAndRetry());
    await write(outDir, "core/fetcher/index.ts", `${GENERATED_BANNER}export * from "./Headers.js";\nexport * from "./RawResponse.js";\nexport * from "./HttpResponsePromise.js";\nexport * from "./BinaryResponse.js";\nexport * from "./Supplier.js";\n`);
    await write(outDir, "core/auth/index.ts", `${GENERATED_BANNER}export { NoOpAuthProvider } from "../index.js";\nexport type { AuthProvider, AuthRequest } from "../index.js";\n`);
    await write(outDir, "core/file/index.ts", `${GENERATED_BANNER}export type Uploadable = Blob | File | Buffer | Uint8Array | string;\n`);
    await write(outDir, "core/file/exports.ts", `${GENERATED_BANNER}export * from "./index.js";\n`);
}

function requestRuntimeSourceWithTimeoutAndRetry() {
    return String.raw`// Generated by scripts/generate-sdk-from-openapi.mjs.

import * as apiErrors from "../api/errors/index.js";
import { brandErrorClass } from "../errors/brand.js";
import { ClockifyConnectionError, STATUS_ERRORS } from "../errors/callErrors.js";
import { ClockifyResponseDecodeError } from "../errors/ClockifyApiError.js";
import { setErrorRequest } from "../errors/request.js";
import { ClockifyApiError, ClockifyApiTimeoutError } from "../errors/index.js";
import { ClockifyApiEnvironment } from "../environments.js";
import { deadlines, errorsMatchHttpAddonLimit, errorsMatchHttpApiKeyLimit, retry } from "../../generated/behavior-policy.js";
import { getBinaryResponse, type BinaryResponse } from "./fetcher/BinaryResponse.js";
import { toRawResponse, type RawResponse, type WithRawResponse } from "./fetcher/RawResponse.js";
import { Supplier } from "./fetcher/Supplier.js";
import { rateLimitResetAtMs, resolveHeaders, retryAfterDelayMs } from "./headers.js";
import * as url from "./url/index.js";

export interface OperationSpec {
    method: string;
    path: string;
    baseUrl?: string;
    /** Clockify service for routing. The operation base URL is the fallback. */
    service?: "regular" | "reports" | "audit";
    pathParams?: Record<string, unknown>;
    queryParams?: Record<string, unknown>;
    /** Query lists that must keep at least one non-blank value after request options merge. */
    requiredLists?: readonly string[];
    body?: unknown;
    contentType?: string;
    multipart?: boolean;
    expectsId?: true;
    emptyNotFoundIsAmbiguous?: true;
    responseType?: "json" | "binary" | "mixed" | "void";
    /** The Clockify operation this call sends. Without it the call is unidentified. */
    operationId?: string;
    /** The declared effect from the behaviour model. A report POST can be a read. */
    effect?: OperationEffect;
    /** Model claims about repeating this write, with their label and token type. */
    repeatEvidence?: readonly RepeatEvidence[];
}

export type OperationEffect = "read" | "create" | "update" | "delete" | "action";

/** One write a client is about to send, as its write policy sees it. */
export type WriteRequest = {
    readonly queryParams: Readonly<Record<string, unknown>>;
    /** The body before it is serialized. For a raw write: the body as it was passed, such as JSON text. */
    readonly body: unknown;
} & (
    | {
          /** A client method call. */
          readonly kind: "operation";
          readonly operationId: string;
          readonly pathParams: Readonly<Record<string, unknown>>;
      }
    | {
          /** A ClockifyApiClient.fetch call, which names no operation. */
          readonly kind: "raw";
          readonly method: string;
          /** The request path below the client's base URL, percent-encoded. */
          readonly path: string;
      }
);

/**
 * The write-policy stage of a client. It runs once for each call that is not a read, after the call's own
 * path and query checks and before anything is sent. It does not run again when the SDK repeats the request.
 * What it throws refuses the write: the call rejects with that error.
 */
export type WritePolicy = (write: WriteRequest) => void | Promise<void>;

async function admitWrite(clientOptions: any, write: WriteRequest, signal: AbortSignal | null | undefined): Promise<void> {
    const policy: WritePolicy | undefined = clientOptions.writePolicy;
    if (!policy) return;
    await abortable(signal, () => policy(write));
    assertNotAborted(signal);
}

/**
 * Runs what a call does before its first attempt: its checks, its write policy and its suppliers of headers and
 * credentials. An error from there proves that the call was not sent, so it carries NOT_SENT. The caller's abort
 * reason gets no mark: one reason can also abort a call that was sent.
 */
async function beforeFirstAttempt<T>(signal: AbortSignal | null | undefined, prepare: () => Promise<T>): Promise<T> {
    try {
        return await prepare();
    } catch (error) {
        if (!signal?.aborted || error !== abortReason(signal)) latch(error, NOT_SENT, true);
        throw error;
    }
}

export interface RepeatEvidence {
    readonly repeat: "safe" | "unsafe";
    readonly label: "observed" | "inferred";
    /** For an inferred claim: the rule and the label of the claim it was derived from. */
    readonly rule?: string;
    readonly from?: string;
    readonly tokenType?: "apiKey" | "addon";
}

/** read: may repeat within the budget. harmless-write: may repeat only when the caller opts in. write: never sent again automatically. */
export type RepeatClass = "read" | "harmless-write" | "write";

/**
 * AM-4. The one decision whether this SDK may send a call again after a reply or a failure.
 * It reads the declared operation effect and the repeat evidence for the caller's token type.
 * A method, a reusable body, a status, a rate-limit message or an empty search is no evidence.
 * An unidentified call is a read only for GET, HEAD and OPTIONS. Any other unidentified call,
 * a missing or different token type, and conflicting evidence take the safe path: no repeat.
 */
export function repeatClass(
    operation: Pick<OperationSpec, "method" | "operationId" | "effect" | "repeatEvidence">,
    tokenType: "apiKey" | "addon" | undefined,
): RepeatClass {
    const effect = operation.effect ?? (isReadOnlyMethod(operation.method.toUpperCase()) ? "read" : undefined);
    if (effect === "read") return "read";
    if (operation.operationId === undefined || effect === undefined || tokenType === undefined) return "write";
    const own = (operation.repeatEvidence ?? []).filter((claim) => claim.tokenType === tokenType);
    if (own.some((claim) => claim.repeat !== "safe")) return "write";
    return own.some((claim) => claim.label === "observed" ||
        (claim.label === "inferred" && claim.rule === "same-route-family" && claim.from === "observed"))
        ? "harmless-write" : "write";
}

/** The token type a client authenticates with, or undefined for custom authentication. */
function clientTokenType(clientOptions: any, requestOptions: RequestOptionsShape | undefined): "apiKey" | "addon" | undefined {
    if (requestOptions?.addonToken != null || clientOptions.addonToken != null) return "addon";
    return clientOptions.apiKey != null ? "apiKey" : undefined;
}

export namespace PassthroughRequest { export type RequestOptions = RequestOptionsShape; }
export interface RequestOptionsShape {
    /** See BaseRequestOptions.jsonDecoding. */
    jsonDecoding?: "strict" | "tolerant";
    timeoutInSeconds?: number;
    maxRetries?: number;
    /** Repeat a write only when the model has observed evidence that repeating it is harmless for this token type. Off by default. */
    retryMutationMethods?: boolean;
    abortSignal?: AbortSignal;
    queryParams?: Record<string, unknown>;
    headers?: Record<string, unknown>;
    addonToken?: string;
}

const DEFAULT_MAX_RETRIES = retry.transport;

interface PreparedCall {
    readonly template: Request;
    readonly options: ExecuteRequestOptions;
}

async function prepareRequest(clientOptions: any, operation: OperationSpec, requestOptions: RequestOptionsShape | undefined): Promise<PreparedCall> {
    const maxRetries = validateMaxRetries(requestOptions?.maxRetries ?? clientOptions.maxRetries ?? DEFAULT_MAX_RETRIES);
    const timeoutInSeconds = validateTimeout(requestOptions?.timeoutInSeconds ?? clientOptions.timeoutInSeconds);
    const retryMutationMethods = requestOptions?.retryMutationMethods ?? clientOptions.retryMutationMethods ?? retry.mutationDefault;
    assertNotAborted(requestOptions?.abortSignal);
    const baseUrl = await resolveBaseUrl(clientOptions, operation.baseUrl, operation.service, requestOptions?.abortSignal);
    assertNotAborted(requestOptions?.abortSignal);
    let pathname = operation.path.replace(/^\/+/, "");
    for (const [key, value] of Object.entries(operation.pathParams ?? {})) {
        const segment = pathSegment(key, value);
        pathname = pathname.replace(new RegExp("\\{" + key + "\\}", "g"), () => segment);
    }
    const requestUrl = new URL(url.join(String(baseUrl), pathname));
    const query: Record<string, unknown> = { ...(operation.queryParams ?? {}), ...(requestOptions?.queryParams ?? {}) };
    for (const key of operation.requiredLists ?? []) requireList(key, query[key]);
    for (const [key, value] of Object.entries(query)) {
        if (value == null) continue;
        if (Array.isArray(value)) {
            for (const item of value) if (item != null) requestUrl.searchParams.append(key, queryValue(key, item));
        } else {
            requestUrl.searchParams.set(key, queryValue(key, value));
        }
    }
    const repeat = repeatClass(operation, clientTokenType(clientOptions, requestOptions));
    if (repeat !== "read" && operation.operationId !== undefined) {
        await admitWrite(clientOptions, {
            kind: "operation", operationId: operation.operationId, pathParams: operation.pathParams ?? {}, queryParams: query, body: operation.body,
        }, requestOptions?.abortSignal);
    }

    const optionHeaders = await abortable(requestOptions?.abortSignal, () => resolveHeaders(clientOptions.headers));
    const requestHeaders = await abortable(requestOptions?.abortSignal, () => resolveHeaders(requestOptions?.headers));
    assertNotAborted(requestOptions?.abortSignal);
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
    const readsWholeBody = operation.responseType !== "binary" && operation.responseType !== "mixed" && operation.responseType !== "void";
    return {
        template,
        options: {
            maxRetries,
            explicitRetries: requestOptions?.maxRetries !== undefined,
            timeoutInSeconds,
            retryMutationMethods,
            readsWholeBody,
            repeat,
        },
    };
}

export async function request<T>(clientOptions: any, operation: OperationSpec, requestOptions?: RequestOptionsShape): Promise<WithRawResponse<T>> {
    const { template, options } = await beforeFirstAttempt(requestOptions?.abortSignal, () => prepareRequest(clientOptions, operation, requestOptions));
    try {
        return await executeRequest(
            clientOptions.fetch ?? fetch,
            template,
            options,
            async (response, signal) => {
                const rawResponse = toRawResponse(response);
                if (!response.ok) {
                    let body: unknown;
                    try {
                        body = await parseBody(response, signal, "json", "tolerant");
                    } catch (cause) {
                        if (localBodyError(response, cause) &&
                            (cause instanceof ClockifyApiTimeoutError || cause instanceof ResponseTooLargeError)) throw cause;
                        latch(rawResponse, BODY_READ_FAILED, true);
                        const error = errorForResponse(response.status, undefined, rawResponse);
                        Object.defineProperty(error, "cause", { value: cause, writable: true, configurable: true });
                        throw error;
                    }
                    if (response.status === 404 && body === undefined && operation.emptyNotFoundIsAmbiguous === true) {
                        latch(rawResponse, Symbol.for("@apet97/clockify115-sdk.ambiguousWrite"), true);
                    }
                    throw errorForResponse(response.status, body, rawResponse);
                }
                let data: unknown;
                try {
                    data = await parseBody(response, signal, operation.responseType, requestOptions?.jsonDecoding ?? (asksForFile(operation.body) ? "tolerant" : undefined));
                } catch (cause) {
                    throw bodyReadFailure(response, rawResponse, cause);
                }
                Object.defineProperty(rawResponse, "expectsId", { value: operation.expectsId === true });
                return { data: data as T, rawResponse };
            },
        );
    } catch (cause) {
        throw nameRequest(callFailure(cause, requestOptions?.abortSignal), operation);
    }
}

/** What a call that began a dispatch rejects with. */
function callFailure(cause: unknown, signal: AbortSignal | undefined): unknown {
    if (cause instanceof FinalResponseError) return cause.cause;
    if (cause instanceof ClockifyApiTimeoutError) return cause;
    if (cause instanceof ClockifyApiError) return cause;
    if (isBlockedRedirectError(cause) || cause instanceof ResponseTooLargeError) return cause;
    if (signal?.aborted) return abortReason(signal);
    // An error of the transport. An AbortError that the caller did not ask for, or a rejection without a value, is no connection failure.
    const lost = cause != null && (cause as { name?: unknown }).name !== "AbortError";
    const error = new (lost ? ClockifyConnectionError : ClockifyApiError)({ message: cause instanceof Error ? cause.message : "Request failed", cause });
    if (latched(cause, NOT_SENT) === true) latch(error, NOT_SENT, true);
    if (latched(cause, AMBIGUOUS_WRITE) === true) latch(error, AMBIGUOUS_WRITE, true);
    return error;
}

/** Puts the method and the path template on an error of this SDK, for the log of who made the call. No ID and no query. */
function nameRequest(error: unknown, { method, path }: OperationSpec): unknown {
    if (error instanceof ClockifyApiError || error instanceof ClockifyApiTimeoutError) setErrorRequest(error, { method, path });
    return error;
}

/** A report asked for as CSV, PDF or a spreadsheet is no JSON, although its operation answers JSON otherwise. */
function asksForFile(body: unknown): boolean {
    const type = typeof body === "object" && body !== null ? (body as { exportType?: unknown }).exportType : undefined;
    return typeof type === "string" && type !== "" && !type.startsWith("JSON");
}

async function parseBody(response: Response, signal: AbortSignal, responseType: OperationSpec["responseType"], jsonDecoding?: "strict" | "tolerant"): Promise<unknown> {
    if (responseType === "binary" || responseType === "mixed") {
        return getBinaryResponse(response) satisfies BinaryResponse;
    }
    if (responseType === "void" || response.status === 204) {
        void discardBody(response);
        return undefined;
    }
    const body: unknown = response.body;
    const source = response.ok && (typeof body === "string" || typeof body === "boolean")
        ? new Response(String(body), response) : response;
    const text = await readResponse(source, signal);
    if (text === "" && jsonDecoding !== "strict") return undefined;
    const mediaType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
    if (jsonDecoding !== "tolerant") {
        try {
            return JSON.parse(text);
        } catch (cause) {
            throw markBodyError(response, new ClockifyResponseDecodeError({
                message: "The answer is not JSON (" + (mediaType || "no media type") + "). A proxy or a login page may have answered in place of Clockify.",
                statusCode: response.status, rawResponse: toRawResponse(response), cause,
            }));
        }
    }
    if (response.status === 429 || mediaType === "application/json" || mediaType?.endsWith("+json")) {
        try {
            return JSON.parse(text);
        } catch {
            return text;
        }
    }
    return text;
}

const bodyErrors = new WeakMap<Response, unknown>();

export function markBodyError<T>(response: Response, error: T): T {
    bodyErrors.set(response, error);
    return error;
}

function localBodyError(response: Response, cause: unknown): boolean {
    return cause !== undefined && bodyErrors.get(response) === cause;
}

function bodyReadFailure(response: Response, rawResponse: RawResponse, cause: unknown): unknown {
    if (localBodyError(response, cause)) {
        if (cause instanceof TypeError) {
            return new ClockifyResponseDecodeError({ message: "Invalid UTF-8 response", statusCode: response.status, rawResponse, cause });
        }
        return cause;
    }
    latch(rawResponse, BODY_READ_FAILED, true);
    const detail = cause instanceof Error ? ": " + cause.message : "";
    const error = new ClockifyConnectionError({ message: "The response body could not be read" + detail, statusCode: response.status, rawResponse, cause });
    latch(error, BODY_READ_FAILED, true);
    return error;
}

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

/** A required list, after request options merge, holds only non-blank strings and at least one. Checked before any dispatch. */
function requireList(name: string, value: unknown): void {
    const items = Array.isArray(value) ? value : value == null ? [] : [value];
    if (items.length === 0 || items.some((item) => typeof item !== "string" || item.trim() === "")) {
        throw new TypeError("ClockifyApiClient: query parameter " + JSON.stringify(name) + " needs at least one value, and none may be blank");
    }
}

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
            return new (STATUS_ERRORS.get(statusCode) ?? ClockifyApiError)({ statusCode, body, rawResponse });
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

const RETRYABLE_STATUS_CODES = retry.statuses;
const READ_ONLY_METHODS = retry.readMethods;

function isReadOnlyMethod(method: string): boolean {
    return retry.readMethods.includes(method);
}

function isRetryableMutation(method: string): boolean {
    return retry.optInMethods.includes(method);
}

/** Clockify's own rate-limit refusal, by its two messages. Clockify answers it before it applies a write. */
export function isClockifyRateLimitBody(body: unknown): boolean {
    if (typeof body !== "object" || body === null || !Object.hasOwn(body, "message")) return false;
    const message: unknown = Reflect.get(body, "message");
    return typeof message === "string" && [errorsMatchHttpApiKeyLimit, errorsMatchHttpAddonLimit].some((matcher) => new RegExp(matcher.pattern, matcher.flags).test(message));
}

const MAX_REFUSAL_BYTES = deadlines.refusal;
export const DEFAULT_MAX_RESPONSE_BYTES = deadlines.body;
export const READ_DEADLINE_MS = deadlines.read;
export const WRITE_DEADLINE_MS = deadlines.write;

export class ResponseTooLargeError extends Error {
    constructor(readonly maxResponseBytes: number, readonly statusCode?: number) {
        super("The response exceeds " + maxResponseBytes + " bytes.");
        this.name = "ResponseTooLargeError";
    }
}
brandErrorClass(ResponseTooLargeError, "ResponseTooLargeError");

export async function readResponse(response: Response, signal: AbortSignal, decode = true): Promise<string> {
    const reader = response.body?.getReader();
    if (!reader) return "";
    const limit = response.status === 429 ? MAX_REFUSAL_BYTES : DEFAULT_MAX_RESPONSE_BYTES;
    const decoder = decode && new TextDecoder("utf-8", { fatal: true });
    let bytes = 0;
    let text = "";
    try {
        return await abortable(signal, async () => {
            for (let chunks = 0; chunks <= limit; chunks++) {
                const { done, value } = await reader.read();
                if (!done) bytes += value.byteLength;
                if (bytes > limit) break;
                try {
                    if (done) return decoder ? text + decoder.decode() : "";
                    if (decoder) text += decoder.decode(value, { stream: true });
                } catch (cause) {
                    throw markBodyError(response, cause);
                }
            }
            throw markBodyError(response, new ResponseTooLargeError(limit, response.status));
        });
    } catch (error) {
        void reader.cancel(error).catch(() => undefined);
        throw error;
    } finally {
        reader.releaseLock();
    }
}

/** Only a call that may repeat is repeated, and only on these statuses. The body does not decide it. */
export function shouldRetryResponse(response: Response, repeatable: boolean, statuses: readonly number[]): boolean {
    return repeatable && statuses.includes(response.status);
}

/**
 * One repeat budget for a call, shared by the client loop and a composed fetch loop below it.
 * Each loop spends from it, so a nested transport cannot multiply attempts. A per-call
 * maxRetries fixes the limit. Otherwise the larger of the two configured limits applies.
 */
export interface RepeatBudget {
    readonly repeat: RepeatClass;
    readonly fixed: boolean;
    limit: number;
    spent: number;
    /** An attempt of this write was sent and not refused before the last one, so the write may have been applied. */
    mayHaveApplied: boolean;
}

const REPEAT_BUDGET = Symbol.for("@apet97/clockify115-sdk.repeatBudget");

function repeatBudget(target: unknown): RepeatBudget | undefined {
    const budget = latched(target, REPEAT_BUDGET);
    return typeof budget === "object" && budget !== null ? budget as RepeatBudget : undefined;
}

interface ExecuteRequestOptions {
    maxRetries: number;
    explicitRetries: boolean;
    timeoutInSeconds: number | undefined;
    retryMutationMethods: boolean;
    readsWholeBody: boolean;
    repeat: RepeatClass;
}

type ExecuteOutcome<T> =
    | { kind: "complete"; value: T }
    | { kind: "retry"; delayMs: number; mayHaveApplied: boolean };

class FinalResponseError {
    constructor(readonly cause: unknown) {}
}

const BLOCKED_REDIRECT = Symbol.for("@apet97/clockify115-sdk.blockedRedirect");
const BODY_READ_FAILED = Symbol.for("@apet97/clockify115-sdk.bodyReadFailed");
const READS_WHOLE_BODY = Symbol.for("@apet97/clockify115-sdk.readsWholeBody");
const NOT_SENT = Symbol.for("@apet97/clockify115-sdk.notSent");
const ANSWERED_2XX = Symbol.for("@apet97/clockify115-sdk.answered2xx");
const AMBIGUOUS_WRITE = Symbol.for("@apet97/clockify115-sdk.ambiguousWrite");

function latch(target: unknown, key: symbol, value: unknown): void {
    if (typeof target !== "object" || target === null) return;
    try {
        Object.defineProperty(target, key, { value, configurable: true });
    } catch {
    }
}

/**
 * What stops a call before its first attempt carries NOT_SENT. A policy or a supplier may throw an object that the
 * caller also uses as an abort reason, so a call that began a dispatch withdraws the mark from what it rejects with. The withdrawal stays:
 * latch() cannot set the mark again, and the object then proves nothing about any call.
 */
function withdrawNotSent(error: unknown): void {
    if (typeof error !== "object" || error === null) return;
    try {
        Object.defineProperty(error, NOT_SENT, { value: false, configurable: false });
    } catch {
    }
}

function latched(target: unknown, key: symbol): unknown {
    return typeof target === "object" && target !== null ? (target as Record<symbol, unknown>)[key] : undefined;
}

function isBlockedRedirectError(cause: unknown): boolean {
    return (
        typeof cause === "object" &&
        cause !== null &&
        (cause as { name?: unknown }).name === "RedirectNotAllowedError"
    );
}

const NEVER_CONNECTED_CODES = new Set([
    "ECONNREFUSED",
    "ENOTFOUND",
    "EAI_AGAIN",
    "UND_ERR_CONNECT_TIMEOUT",
    "DEPTH_ZERO_SELF_SIGNED_CERT",
    "SELF_SIGNED_CERT_IN_CHAIN",
    "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
    "UNABLE_TO_GET_ISSUER_CERT",
    "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
    "CERT_SIGNATURE_FAILURE",
    "CERT_NOT_YET_VALID",
    "CERT_HAS_EXPIRED",
    "CERT_CHAIN_TOO_LONG",
    "CERT_REVOKED",
    "CERT_UNTRUSTED",
    "CERT_REJECTED",
    "ERR_TLS_CERT_ALTNAME_INVALID",
    "ERR_TLS_HANDSHAKE_TIMEOUT",
]);

const CONNECT_ERROR_DEPTH = 2;

function failedToConnect(cause: unknown): boolean {
    let link = cause;
    for (let depth = 0; depth < CONNECT_ERROR_DEPTH && typeof link === "object" && link !== null; depth++) {
        const code = (link as { code?: unknown }).code;
        if (typeof code === "string" && NEVER_CONNECTED_CODES.has(code)) return true;
        link = (link as { cause?: unknown }).cause;
    }
    return false;
}

/** Whether a failed attempt may have applied its write: not when it never left the client. */
function failureMayHaveApplied(cause: unknown, read: boolean): boolean {
    const unsent = cause instanceof ClockifyApiTimeoutError ? latched(cause, NOT_SENT) === true : failedToConnect(cause);
    return !read && !unsent;
}

/**
 * Whether an answered attempt that is repeated may have applied its write. Only Clockify's own rate-limit
 * refusal proves that it did not, so the body of a 429 is read. Any other body is discarded.
 */
async function answerMayHaveApplied(response: Response, read: boolean, signal: AbortSignal): Promise<boolean> {
    if (read || response.status !== 429) {
        void discardBody(response);
        return !read;
    }
    try {
        return !isClockifyRateLimitBody(JSON.parse(await readResponse(response, signal)));
    } catch {
        return true;
    }
}

type NextRequest = (signal: AbortSignal) => Request;

async function runAttempts<T>(
    template: Request,
    budget: RepeatBudget,
    run: (attempt: number, canRetry: () => boolean, nextRequest: NextRequest) => Promise<ExecuteOutcome<T>>,
): Promise<T> {
    const canRetry = (): boolean => budget.spent < budget.limit;
    let latestClone: Request | undefined;
    let pending: Request | undefined;
    const cancelUpload = (request: Request | undefined) => {
        const body = request?.body;
        if (body && !body.locked && !request.bodyUsed) void body.cancel().catch(() => undefined);
    };
    const cloneForAttempt = () => {
        const copy = template.clone();
        cancelUpload(latestClone);
        latestClone = copy;
        return copy;
    };

    try {
        for (let attempt = 0; ; attempt++) {
            assertNotAborted(template.signal);
            const preflight = canRetry() ? cloneForAttempt() : undefined;
            const outcome = await run(attempt, canRetry, (signal) => {
                const copy = preflight ?? cloneForAttempt();
                pending = new Request(copy, { ...preservedRequestInit(copy), headers: copy.headers, signal });
                return pending;
            });
            if (outcome.kind === "complete") return outcome.value;
            if (outcome.mayHaveApplied) budget.mayHaveApplied = true;
            if (!canRetry()) throw new RangeError("Retry limit exceeded");
            budget.spent++;
            cancelUpload(pending);
            pending = undefined;
            await abortableDelay(outcome.delayMs, template.signal);
        }
    } catch (cause) {
        // Whatever ended the call, Clockify's own refusal included, proves nothing about an earlier attempt.
        if (budget.mayHaveApplied) latch(cause instanceof FinalResponseError ? cause.cause : cause, AMBIGUOUS_WRITE, true);
        throw cause;
    } finally {
        cancelUpload(pending);
        cancelUpload(latestClone);
        cancelUpload(template);
    }
}

async function executeRequest<T>(
    fetchFn: typeof fetch,
    template: Request,
    options: ExecuteRequestOptions,
    consume: (response: Response, signal: AbortSignal) => T | PromiseLike<T>,
): Promise<T> {
    const read = options.repeat === "read";
    const repeatable = read || (options.repeat === "harmless-write" && options.retryMutationMethods && isRetryableMutation(template.method));
    const deadline = options.timeoutInSeconds ?? (read ? deadlines.read : deadlines.write) / 1000;
    const budget: RepeatBudget = {
        repeat: options.repeat,
        fixed: options.explicitRetries,
        limit: repeatable ? options.maxRetries : 0,
        spent: 0,
        mayHaveApplied: false,
    };
    const send = (attempt: Request): Promise<Response> => {
        if (options.readsWholeBody) latch(attempt, READS_WHOLE_BODY, true);
        latch(attempt, REPEAT_BUDGET, budget);
        return fetchFn(attempt);
    };

    return runAttempts<T>(template, budget, async (attempt, canRetry, nextRequest) => {
        try {
            return await dispatchTemplate(send, template, nextRequest, deadline, async (response, signal): Promise<ExecuteOutcome<T>> => {
                if (canRetry() && shouldRetryResponse(response, repeatable, RETRYABLE_STATUS_CODES)) {
                    const mayHaveApplied = await answerMayHaveApplied(response, read, signal);
                    return { kind: "retry", delayMs: retryDelayMs(response, attempt), mayHaveApplied };
                }
                try {
                    return { kind: "complete", value: await consume(response, signal) };
                } catch (error) {
                    if (read && latched(error, BODY_READ_FAILED) === true) throw error;
                    throw new FinalResponseError(error);
                }
            });
        } catch (cause) {
            if (cause instanceof FinalResponseError || isBlockedRedirectError(cause) || isTerminalTransportError(cause)) throw cause;
            if (cause instanceof ClockifyApiTimeoutError && template.signal.aborted) throw cause;
            // A write answered 2xx before its timeout fired was applied; even a harmless write is not sent again.
            if (!read && cause instanceof ClockifyApiTimeoutError && cause.statusCode !== undefined) throw cause;
            assertNotAborted(template.signal);
            if (!repeatable || !canRetry()) throw cause;
            return { kind: "retry", delayMs: retryDelayMs(undefined, attempt), mayHaveApplied: failureMayHaveApplied(cause, read) };
        }
    });
}

type DispatchWinner =
    | { kind: "caller"; reason: unknown }
    | { kind: "timeout"; error: ClockifyApiTimeoutError };

const bodyLinks = new WeakMap<object, readonly unknown[]>();

function keepAbortable<T extends Response | null | undefined>(response: T, ...links: (Request | AbortSignal | null | undefined)[]): T {
    const body: unknown = response?.body;
    if (typeof body === "object" && body !== null) bodyLinks.set(body, [...(bodyLinks.get(body) ?? []), ...links]);
    if (response) keepClones(response);
    return response;
}

const lastClone = new WeakMap<Response, Response>();

// Node before 22.21, and 23.0 to 24.6, cancels the body of an answer when its last clone is garbage-collected. The answer
// then reads as empty. So each answer keeps its last clone, also one that a hook or the caller makes. The cost is memory:
// a clone that nobody reads stays as long as its answer. The key is the answer and not its body: an open connection
// holds the body, so the clone of a dropped answer would keep that connection open.
function keepClones(response: Response): void {
    if (typeof response.clone !== "function" || Object.hasOwn(response, "clone")) return;
    const clone = response.clone.bind(response);
    Reflect.defineProperty(response, "clone", { configurable: true, writable: true, value: () => {
        const copy = clone();
        keepClones(copy);
        lastClone.set(response, copy);
        return copy;
    } });
}

async function dispatchTemplate<T>(
    fetchFn: (attempt: Request) => Promise<Response>,
    template: Request,
    nextRequest: NextRequest,
    timeoutInSeconds: number,
    consume: (response: Response, signal: AbortSignal) => T | PromiseLike<T>,
): Promise<T> {
    assertNotAborted(template.signal);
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
    let answeredStatus: number | undefined;
    const timeout = setTimeout(() => {
        const status = answeredStatus ?? latched(timedAttempt, ANSWERED_2XX);
        const statusCode = !isReadOnlyMethod(template.method) && typeof status === "number" ? status : undefined;
        const error = new ClockifyApiTimeoutError("Request timed out", { statusCode });
        win({ kind: "timeout", error });
        if (latched(timedAttempt, NOT_SENT) === true) latch(error, NOT_SENT, true);
    }, Math.min(timeoutInSeconds * 1000, MAX_TIMER_MS));
    try {
        throwWinner();
        timedAttempt = nextRequest(AbortSignal.any([template.signal, controller.signal]));
        const sent = timedAttempt;
        const response = await abortable(controller.signal, () => fetchFn(sent), discardBody);
        throwWinner();
        if (response.ok) answeredStatus = response.status;
        const value = await abortable(controller.signal, () => consume(keepAbortable(response, template, sent), controller.signal));
        throwWinner();
        return value;
    } catch (cause) {
        const blocked = latched(timedAttempt, BLOCKED_REDIRECT);
        if (blocked !== undefined && winner?.kind !== "caller") throw blocked;
        // The timeout error is made here and carries its own NOT_SENT. A pacer with a full queue marks the attempt and its
        // error. Every other rejection may be the caller's object.
        const queueFull = winner === undefined && latched(timedAttempt, NOT_SENT) === true && latched(cause, NOT_SENT) === true;
        if (timedAttempt !== undefined && winner?.kind !== "timeout" && !queueFull) withdrawNotSent(winner?.kind === "caller" ? winner.reason : cause);
        throwWinner();
        throw cause;
    } finally {
        clearTimeout(timeout);
        template.signal.removeEventListener("abort", onAbort);
    }
}

function validateMaxRetries(value: unknown): number {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
        throw new TypeError("ClockifyApiClient: maxRetries must be a finite integer greater than or equal to zero");
    }
    return value;
}

const MAX_TIMER_MS = deadlines.timer;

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

function isTerminalTransportError(cause: unknown): boolean {
    return cause instanceof ResponseTooLargeError || (typeof cause === "object" && cause !== null && "name" in cause && cause.name === "AbortError");
}

function assertNotAborted(signal: AbortSignal | null | undefined): void {
    if (signal?.aborted) throw abortReason(signal);
}

async function discardBody(response: Response, reason?: unknown): Promise<void> {
    try {
        await response.body?.cancel(reason);
    } catch {
    }
}

function abortable<T>(
    signal: AbortSignal | null | undefined,
    start: () => T | PromiseLike<T>,
    onAbandoned?: (value: T) => Promise<void>,
): Promise<T> {
    if (signal == null) return Promise.resolve().then(start);
    if (signal.aborted) return Promise.reject(signal.reason);
    return new Promise<T>((resolve, reject) => {
        const onAbort = () => reject(signal.reason);
        const detach = () => signal.removeEventListener("abort", onAbort);
        const fail = (cause: unknown) => {
            detach();
            reject(cause);
        };
        signal.addEventListener("abort", onAbort, { once: true });
        try {
            Promise.resolve(start()).then((value) => {
                detach();
                if (signal.aborted) void onAbandoned?.(value);
                else resolve(value);
            }, fail);
        } catch (cause) {
            fail(cause);
        }
    });
}

const RETRY_BASE_DELAY_MS = retry.initial;
const RETRY_MAX_DELAY_MS = retry.cap;
const RETRY_JITTER_RANGE = retry.spread / 100;

function jitter(ms: number): number {
    const spread = ms * (1 + (Math.random() - 0.5) * RETRY_JITTER_RANGE);
    return Math.min(RETRY_MAX_DELAY_MS, Math.max(0, spread));
}

function retryHintMs(response: Response | undefined): number | undefined {
    const retryAfter = response?.headers.get("Retry-After");
    if (retryAfter != null) {
        const delay = retryAfterDelayMs(retryAfter);
        if (delay !== undefined) return delay;
    }
    const reset = response?.headers.get("X-RateLimit-Reset");
    const resetAt = reset == null ? undefined : rateLimitResetAtMs(reset);
    if (resetAt === undefined) return undefined;
    const delay = resetAt - Date.now();
    return delay > 0 ? delay : undefined;
}

function retryDelayMs(response: Response | undefined, attempt: number): number {
    const hint = retryHintMs(response);
    return hint === undefined ? jitter(Math.min(RETRY_MAX_DELAY_MS, RETRY_BASE_DELAY_MS * 2 ** attempt)) : Math.min(RETRY_MAX_DELAY_MS, hint);
}

async function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        await abortable(signal, () => new Promise<void>((resolve) => {
            timer = setTimeout(resolve, Math.min(ms, MAX_TIMER_MS));
        }));
    } finally {
        clearTimeout(timer);
    }
}

export {
    READ_ONLY_METHODS, RETRYABLE_STATUS_CODES, MAX_TIMER_MS, BLOCKED_REDIRECT, READS_WHOLE_BODY, ANSWERED_2XX,
    isReadOnlyMethod, repeatBudget,
    isTerminalTransportError, abortable, abortableDelay, discardBody, latch, keepAbortable,
    answerMayHaveApplied, failedToConnect, failureMayHaveApplied,
    preservedRequestInit, runAttempts, retryHintMs,
};

const CLOCKIFY_API_HOSTS = new Set(["api.clockify.me", "reports.api.clockify.me", "auditlog-api.api.clockify.me", "developer.clockify.me", "euc1.clockify.me", "use2.clockify.me", "euw2.clockify.me", "apse2.clockify.me"]);
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const SUBDOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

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

async function preparePassthrough(
    input: Request | string | URL, init: RequestInit, clientOptions: any, requestOptions: RequestOptionsShape | undefined, effectiveSignal: AbortSignal | undefined,
): Promise<PreparedCall & { readonly propertyRequest: Request }> {
    const maxRetries = validateMaxRetries(requestOptions?.maxRetries ?? clientOptions.maxRetries ?? DEFAULT_MAX_RETRIES);
    const timeoutInSeconds = validateTimeout(requestOptions?.timeoutInSeconds ?? clientOptions.timeoutInSeconds);
    const retryMutationMethods = requestOptions?.retryMutationMethods ?? clientOptions.retryMutationMethods ?? retry.mutationDefault;
    assertNotAborted(effectiveSignal);
    const baseUrl = await resolveBaseUrl(clientOptions, undefined, "regular", effectiveSignal);
    assertNotAborted(effectiveSignal);
    const target = passthroughInputUrl(input, baseUrl);
    if (target.username || target.password) throw new TypeError("ClockifyApiClient.fetch: URL must not contain embedded credentials");
    if (target.origin !== baseUrl.origin) throw new TypeError("ClockifyApiClient.fetch: refusing authenticated cross-origin request from " + baseUrl.origin + " to " + target.origin);
    appendPassthroughQuery(target, requestOptions?.queryParams);

    const method = init.method ?? (input instanceof Request ? input.method : "GET");
    const effectiveRedirect = init.redirect ?? (input instanceof Request ? input.redirect : "manual");
    if (effectiveRedirect === "follow") {
        throw new TypeError("ClockifyApiClient.fetch: redirect follow is not allowed for authenticated requests");
    }
    const repeat = repeatClass({ method }, clientTokenType(clientOptions, requestOptions));
    if (repeat !== "read") {
        const basePath = baseUrl.pathname.replace(/\/+$/, "");
        const queryParams: Record<string, string | string[]> = {};
        for (const key of new Set(target.searchParams.keys())) {
            const values = target.searchParams.getAll(key);
            queryParams[key] = values.length === 1 ? values[0]! : values;
        }
        await admitWrite(clientOptions, {
            kind: "raw",
            method: method.toUpperCase(),
            path: target.pathname.startsWith(basePath + "/") ? target.pathname.slice(basePath.length) : target.pathname,
            queryParams,
            body: init.body ?? (input instanceof Request ? input.body : undefined) ?? undefined,
        }, effectiveSignal);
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
        method,
        headers,
        redirect: effectiveRedirect,
        signal: effectiveSignal ?? null,
    };
    const propertyRequest = new Request(input instanceof Request ? input : target, propertyInit);
    const template = await abortable(effectiveSignal, () => retargetRequest(propertyRequest, target, init));
    assertNotAborted(effectiveSignal);
    return {
        template,
        propertyRequest,
        options: {
            maxRetries,
            explicitRetries: requestOptions?.maxRetries !== undefined,
            timeoutInSeconds,
            retryMutationMethods,
            readsWholeBody: false,
            repeat,
        },
    };
}

export async function makePassthroughRequest(input: Request | string | URL, init: RequestInit = {}, clientOptions: any, requestOptions?: RequestOptionsShape): Promise<Response> {
    const effectiveSignal = requestOptions?.abortSignal ?? init.signal ?? (input instanceof Request ? input.signal : undefined);
    const { template, propertyRequest, options } = await beforeFirstAttempt(effectiveSignal,
        () => preparePassthrough(input, init, clientOptions, requestOptions, effectiveSignal));
    return await executeRequest(
        clientOptions.fetch ?? fetch,
        template,
        options,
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
        const overrides = pickDefined(source, keys);
        const envelope = source.body;
        if (Object.keys(overrides).length === 0 || envelope == null || typeof envelope !== "object" || Array.isArray(envelope)) {
            return envelope;
        }
        return { ...(envelope as Record<string, unknown>), ...overrides };
    }
    return pickDefined(source, keys);
}
`;
}

async function writeAuth(outDir) {
    await write(outDir, "auth/HeaderAuthProvider.ts", `${GENERATED_BANNER}import * as core from "../core/index.js";\nimport * as errors from "../errors/index.js";\n\nexport class HeaderAuthProvider implements core.AuthProvider {\n    constructor(private readonly options: HeaderAuthProvider.Options) {}\n    public static canCreate(options: Partial<HeaderAuthProvider.Options>): boolean { return options?.apiKey != null || options?.addonToken != null; }\n    public async getAuthRequest(): Promise<core.AuthRequest> {\n        const apiKey = await core.Supplier.get(this.options.apiKey);\n        if (apiKey != null && apiKey !== "") return { headers: { "X-Api-Key": String(apiKey) } };\n        const addonToken = await core.Supplier.get(this.options.addonToken);\n        if (addonToken != null && addonToken !== "") return { headers: { "X-Addon-Token": String(addonToken) } };\n        throw new errors.ClockifyApiError({ message: HeaderAuthProvider.AUTH_CONFIG_ERROR_MESSAGE });\n    }\n}\n\nexport namespace HeaderAuthProvider {\n    export const AUTH_SCHEME = "ApiKeyAuth" as const;\n    export const AUTH_CONFIG_ERROR_MESSAGE = "Please provide apiKey or addonToken when initializing the client" as const;\n    export type AuthOptions =\n        | { apiKey: core.Supplier<string>; addonToken?: never }\n        | { addonToken: core.Supplier<string>; apiKey?: never }\n        | { apiKey?: never; addonToken?: never };\n    export type Options = AuthOptions;\n    export function createInstance(options: Options): core.AuthProvider { return new HeaderAuthProvider(options); }\n}\n`);
    await write(outDir, "auth/index.ts", `${GENERATED_BANNER}export * from "./HeaderAuthProvider.js";\n`);
}

function callErrorsSource() {
    return `${GENERATED_BANNER}import { rateLimitResetAtMs, retryAfterDelayMs } from "../core/headers.js";
import type { RawResponse } from "../core/index.js";
import { brandErrorClass } from "./brand.js";
import { ClockifyApiError } from "./ClockifyApiError.js";

export interface CallErrorOptions {
    statusCode?: number | undefined;
    body?: unknown;
    rawResponse?: RawResponse | undefined;
    cause?: unknown;
    message?: string | undefined;
}

export abstract class CallError extends ClockifyApiError {
    protected constructor(name: string, opts: CallErrorOptions, message = name) {
        const { statusCode, body, rawResponse, cause } = opts;
        super({ message: opts.message ?? message, statusCode, body, rawResponse, cause });
        const host: Partial<ErrorConstructor> = Error;
        host.captureStackTrace?.(this, new.target);
        this.name = name;
    }
}

export class RateLimitError extends CallError {
    public readonly retryAfterMs: number | undefined;
    public readonly rateLimitResetAt: Date | undefined;

    constructor(opts: CallErrorOptions) {
        super("RateLimitError", opts);
        const headers = opts.rawResponse?.headers;
        this.retryAfterMs = parseRetryAfterMs(headers);
        this.rateLimitResetAt = parseRateLimitResetAt(headers);
    }
}

export class ConflictError extends CallError {
    constructor(opts: CallErrorOptions) {
        super("ConflictError", opts);
    }
}

export class InternalServerError extends CallError {
    constructor(opts: CallErrorOptions) {
        super("InternalServerError", opts);
    }
}

export class ServiceUnavailableError extends CallError {
    constructor(opts: CallErrorOptions) {
        super("ServiceUnavailableError", opts);
    }
}

/** The call got no answer, or the body of its answer was lost. */
export class ClockifyConnectionError extends CallError {
    constructor(opts: CallErrorOptions) {
        super("ClockifyConnectionError", opts);
    }
}

for (const [name, type] of Object.entries({
    RateLimitError, ConflictError, InternalServerError, ServiceUnavailableError, ClockifyConnectionError,
})) {
    brandErrorClass(type, name);
}

/** The statuses whose class takes the options object. The others are in api/errors. */
export const STATUS_ERRORS = new Map<number, new (opts: CallErrorOptions) => ClockifyApiError>([
    [409, ConflictError],
    [429, RateLimitError],
    [500, InternalServerError],
    [503, ServiceUnavailableError],
]);

interface HeaderReader {
    get(name: string): string | null;
}

export function parseRetryAfterMs(headers: HeaderReader | undefined): number | undefined {
    if (headers == null) return undefined;
    const retryAfter = headers.get("Retry-After") ?? headers.get("retry-after");
    if (retryAfter != null) {
        const delay = retryAfterDelayMs(retryAfter);
        if (delay !== undefined) return delay;
    }
    const reset = headers.get("X-RateLimit-Reset") ?? headers.get("x-ratelimit-reset");
    if (reset != null) {
        const resetAt = rateLimitResetAtMs(reset);
        if (resetAt !== undefined) {
            const dateMs = resetAt - Date.now();
            if (dateMs > 0) return dateMs;
        }
    }
    return undefined;
}

const DELAY_SECONDS = /^\\s*-?\\d+(?:\\.\\d+)?\\s*$/;

function parseRateLimitResetAt(headers: HeaderReader | undefined): Date | undefined {
    if (headers == null) return undefined;
    const reset = headers.get("X-RateLimit-Reset") ?? headers.get("x-ratelimit-reset");
    if (reset != null) {
        const resetAt = rateLimitResetAtMs(reset);
        if (resetAt !== undefined) return new Date(resetAt);
    }
    const retryAfter = headers.get("Retry-After") ?? headers.get("retry-after");
    if (retryAfter != null) {
        if (DELAY_SECONDS.test(retryAfter)) {
            const delay = retryAfterDelayMs(retryAfter);
            if (delay !== undefined) return new Date(Date.now() + delay);
        } else {
            const date = new Date(retryAfter);
            if (Number.isFinite(date.getTime())) return date;
        }
    }
    return undefined;
}
`;
}

async function writeErrors(outDir) {
    await write(outDir, "errors/brand.ts", `${GENERATED_BANNER}
/** Share the error prototype marker across ESM and CJS while keeping each consumer subclass distinct. */
export function brandErrorClass(type: abstract new (...args: never[]) => Error, name: string): void {
    const brand = Symbol.for("@apet97/clockify115-sdk.errors." + name);
    Object.defineProperty(type.prototype, brand, { value: true });
    Object.defineProperty(type, Symbol.hasInstance, {
        value(this: typeof type, value: Record<symbol, unknown> | null | undefined): boolean {
            return Error[Symbol.hasInstance].call(this, value) || (this === type && value?.[brand] === true);
        },
    });
}
`);
    await write(outDir, "errors/ClockifyApiError.ts", `${GENERATED_BANNER}import { brandErrorClass } from "./brand.js";\nimport type * as core from "../core/index.js";\nimport type { ErrorRequest } from "./request.js";\n\n/**\n * A non-2xx response from the Clockify API.\n *\n * \`message\` is deliberately body-free. Clockify echoes submitted values back\n * in its error text, so a message carrying the response body turns the routine\n * \`log(err.message)\` into a way to leak whatever the caller sent. The full body\n * stays on \`body\`, and \`clockifyErrorDetail\` (@apet97/clockify115-sdk/errors) is the\n * opt-in text for a surface whose reader is the submitter. Do not put\n * the body back here.\n */\nexport class ClockifyApiError extends Error {\n    public readonly statusCode?: number | undefined;\n    public readonly body?: unknown;\n    public readonly rawResponse?: core.RawResponse | undefined;\n    public override readonly cause?: unknown;\n    /** The method and the path template of the failed client call, such as "/workspaces/{workspaceId}/tags". */\n    declare public readonly request?: ErrorRequest;\n    constructor({ message, statusCode, body, rawResponse, cause }: { message?: string | undefined; statusCode?: number | undefined; body?: unknown; rawResponse?: core.RawResponse | undefined; cause?: unknown }) {\n        super(buildMessage({ message, statusCode }));\n        Object.setPrototypeOf(this, new.target.prototype);\n        this.name = this.constructor.name;\n        this.statusCode = statusCode;\n        this.body = body;\n        this.rawResponse = rawResponse;\n        if (cause != null) this.cause = cause;\n    }\n}\nfunction buildMessage({ message, statusCode }: { message?: string | undefined; statusCode?: number | undefined }): string {\n    const lines: string[] = [];\n    if (message != null) lines.push(message);\n    if (statusCode != null) lines.push("Status code: " + statusCode);\n    return lines.join("\\n");\n}\nbrandErrorClass(ClockifyApiError, "ClockifyApiError");\n\n/** The body of a successful answer is not the JSON that the operation answers with. */\nexport class ClockifyResponseDecodeError extends ClockifyApiError {}\nbrandErrorClass(ClockifyResponseDecodeError, "ClockifyResponseDecodeError");\n`);
    await write(outDir, "errors/ClockifyApiTimeoutError.ts", `${GENERATED_BANNER}import { brandErrorClass } from "./brand.js";\nimport type { ErrorRequest } from "./request.js";\n\nexport class ClockifyApiTimeoutError extends Error {\n    public override readonly cause?: unknown;\n    /** The 2xx status of a write answered before its timeout fired; such a write is never sent again. */\n    public readonly statusCode?: number | undefined;\n    /** The method and the path template of the failed client call, such as "/workspaces/{workspaceId}/tags". */\n    declare public readonly request?: ErrorRequest;\n    constructor(message: string, opts?: { cause?: unknown; statusCode?: number | undefined }) {\n        super(message);\n        Object.setPrototypeOf(this, new.target.prototype);\n        this.name = this.constructor.name;\n        if (opts?.cause != null) this.cause = opts.cause;\n        if (opts?.statusCode != null) this.statusCode = opts.statusCode;\n    }\n}\nbrandErrorClass(ClockifyApiTimeoutError, "ClockifyApiTimeoutError");\n`);
    await write(outDir, "errors/index.ts", `${GENERATED_BANNER}export { ClockifyApiError } from "./ClockifyApiError.js";\nexport { ClockifyApiTimeoutError } from "./ClockifyApiTimeoutError.js";\n`);
    await write(outDir, "errors/callErrors.ts", callErrorsSource());
    await write(outDir, "errors/request.ts", `${GENERATED_BANNER}/** Which call failed: its method and its path template, without an ID or a query. */
export interface ErrorRequest {
    readonly method: string;
    readonly path: string;
}

export function setErrorRequest(error: Error, request: ErrorRequest): void {
    try {
        Object.defineProperty(error, "request", { value: request, enumerable: true, configurable: true, writable: true });
    } catch {
        // A frozen error of a custom fetch stays as it is.
    }
}
`);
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

    const methods = operations.map((operation) => methodSource(model, operation, className)).join("\n\n");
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

/** A generated file, with the ClockifyApi import only when its declarations name that namespace. */
function fileSource(apiImportPath, declarations) {
    const imports = /\bClockifyApi\./.test(declarations) ? `import type * as ClockifyApi from "${apiImportPath}";\n\n` : "";
    return `${GENERATED_BANNER}${imports}${declarations}`;
}

const typeFileSource = (declaration) => fileSource("../index.js", `${declaration}\n`);
const requestFileSource = (declarations) => fileSource("../../../../index.js", declarations);

/**
 * What an editor shows for a method. An update with a builder on `/updates` also says what it does with a field that the
 * request leaves out. The other descriptions are notes on the route, and the operation catalog has them.
 */
function methodComment({ summary, description, replacedBy, requestType }, className) {
    const text = [summary, ...(replacedBy ? [
        description,
        `Clockify can clear or reset what the request leaves out. \`${replacedBy}\` from \`@apet97/clockify115-sdk/updates\` keeps it.`,
    ] : [])].filter(Boolean).map((line) => line.replace(/\s+/g, " ").replace(/\*\//g, "* /"));
    const param = requestType ? `@param {ClockifyApi.${requestType}} request` : `@param {${className}.RequestOptions} requestOptions`;
    return `/**\n${[...text.flatMap((line) => [line, ""]), param].map((line) => ` * ${line}`.trimEnd()).join("\n")}\n */`;
}

export function methodSource(model, operation, className) {
    const responseType = responseTypeFromOperation(model, operation);
    const fields = operation.requestType ? requestFields(model, operation) : [];
    const requestOptional = operation.requestType != null && fields.every((field) => !field.required);
    const requestParameter = operation.requestType
        ? `request${requestOptional ? "?" : ""}: ClockifyApi.${operation.requestType},\n        requestOptions?: ${className}.RequestOptions`
        : `requestOptions?: ${className}.RequestOptions`;
    const requestArg = operation.requestType ? (requestOptional ? "(request ?? {})" : "request") : "{}";
    return `${methodComment(operation, className)}\npublic ${operation.methodName}(\n    ${requestParameter},\n): core.HttpResponsePromise<${responseType}> {\n    return core.HttpResponsePromise.fromPromise(\n        core.request<${responseType}>(this._options, ${operationSpecSource(model, operation, requestArg)}, requestOptions),\n    );\n}`;
}

function operationSpecSource(model, operation, requestVar) {
    const pathParams = Object.fromEntries(operation.pathParams.map((parameter) => [parameter.name, propertyAccess(requestVar, parameter.name)]));
    const queryParams = Object.fromEntries(operation.queryParams.map((parameter) => [parameter.name, propertyAccess(requestVar, parameter.name)]));
    const lines = [
        "{",
        `    method: "${operation.httpMethod}",`,
        `    path: "${operation.path}",`,
        `    operationId: ${JSON.stringify(operation.operationId)},`,
    ];
    if (operation.effect) lines.push(`    effect: ${JSON.stringify(operation.effect)},`);
    if (operation.repeatEvidence) lines.push(`    repeatEvidence: ${JSON.stringify(operation.repeatEvidence)},`);
    if (operation.baseUrl) lines.push(`    baseUrl: ${JSON.stringify(operation.baseUrl)},`);
    lines.push(`    service: ${JSON.stringify(operation.service)},`);
    if (Object.keys(pathParams).length > 0) lines.push(`    pathParams: ${objectExpression(pathParams)},`);
    if (Object.keys(queryParams).length > 0) lines.push(`    queryParams: ${objectExpression(queryParams)},`);
    if (operation.requiredLists?.length > 0) lines.push(`    requiredLists: ${JSON.stringify(operation.requiredLists)},`);
    if (operation.requestBody) {
        const bodyKeys = bodyFields(model, operation).map((field) => field.name);
        if (bodyKeys.length > 0) lines.push(`    body: core.bodyFromRequest(${requestVar} as unknown as Record<string, unknown>, ${JSON.stringify(bodyKeys)}),`);
        else lines.push(`    body: (${requestVar} as { body?: unknown }).body,`);
        lines.push(`    contentType: "${operation.requestBody.contentType}",`);
        if (operation.requestBody.multipart) lines.push("    multipart: true,");
    }
    if (operation.expectsId) lines.push("    expectsId: true,");
    if (operation.emptyNotFoundIsAmbiguous) lines.push("    emptyNotFoundIsAmbiguous: true,");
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
            writePolicy: this._options.writePolicy,
            fetch: this._options.fetch,
            logging: this._options.logging,
            getAuthHeaders: async () => (await this._options.authProvider.getAuthRequest()).headers,
        }, requestOptions);
    }
}
`,
    );
}

function responseTypeFromOperation(model, operation) {
    if (operation.response.type === "void") return "void";
    if (operation.response.type === "binary") return "core.BinaryResponse";
    const type = typeFromSchema(operation.response.schema, model);
    const jsonType = operation.response.allowsEmptyBody ? `${type} | undefined` : type;
    return operation.response.type === "mixed" ? `core.BinaryResponse<${jsonType}>` : jsonType;
}
