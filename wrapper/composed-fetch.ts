import { randomUUID } from "node:crypto";
import { platform, arch } from "node:os";

import { PACKAGE_VERSION } from "./generated/version.js";
import { RedirectNotAllowedError } from "./internal/redirect-not-allowed-error.js";
import { rateLimitResetAtMs, retryAfterDelayMs } from "./src/core/headers.js";

// The User-Agent product token: no scope, since "@" is not a token character.
const PACKAGE_NAME = "clockify115-sdk" as const;

export const REQUEST_ID_HEADER = "X-Request-Id" as const;

const SERVER_CORRELATION_ID_HEADER = "x-amz-cf-id" as const;

export const USER_AGENT_HEADER = "User-Agent" as const;

const DEFAULT_RETRY_POLICY: Required<Omit<RetryPolicy, "computeDelay">> = {
    maxRetries: 2,
    initialDelayMs: 1000,
    maxDelayMs: 60_000,
    jitter: 0.2,
    retryableStatusCodes: [408, 429, 500, 502, 503, 504],
    retryableMethods: ["GET", "HEAD", "OPTIONS"],
};

export interface RetryPolicy {
    maxRetries?: number;
    initialDelayMs?: number;
    maxDelayMs?: number;
    jitter?: number;
    retryableStatusCodes?: readonly number[];
    retryableMethods?: readonly string[];
    computeDelay?: (attempt: number, response: Response | undefined) => number;
}

export interface RequestContext {
    url: string;
    method: string;
    headers: Headers;
    attempt: number;
    requestId: string | undefined;
}

export interface ResponseContext extends RequestContext {
    response: Response;
    durationMs: number;
}

export interface ErrorContext extends RequestContext {
    error: unknown;
    durationMs: number;
}

export interface RetryContext extends RequestContext {
    cause: { response: Response } | { error: unknown };
    nextAttempt: number;
    delayMs: number;
}

export interface FetchMetric {
    name: string;
    value: number;
    attributes?: Record<string, string | number>;
}

export interface ComposedFetchHooks {
    beforeRequest?: (ctx: RequestContext) => void | Promise<void>;
    afterResponse?: (ctx: ResponseContext) => void | Promise<void>;
    onError?: (ctx: ErrorContext) => void | Promise<void>;
    onRetry?: (ctx: RetryContext) => void | Promise<void>;
    onMetric?: (metric: FetchMetric) => void | Promise<void>;
}

export interface ComposedFetchOptions {
    fetch?: typeof fetch;
    userAgent?: boolean | string;
    requestId?: boolean | (() => string);
    hooks?: ComposedFetchHooks;
    retryPolicy?: RetryPolicy | false;
}

export function defaultUserAgent(): string {
    return `${PACKAGE_NAME}/${PACKAGE_VERSION} (Node.js ${process.version}; ${platform()} ${arch()})`;
}

export function generateRequestId(): string {
    return randomUUID();
}

export function composedFetch(options: ComposedFetchOptions = {}): typeof fetch {
    const baseFetch = options.fetch ?? globalThis.fetch;
    if (typeof baseFetch !== "function") {
        throw new TypeError(
            "composedFetch: no `fetch` implementation found. Pass `options.fetch` or run on Node 22.13+ / a browser.",
        );
    }

    const userAgentValue = resolveUserAgent(options.userAgent);
    const requestIdFn = resolveRequestIdFn(options.requestId);
    const hooks = options.hooks;
    const retryPolicy = options.retryPolicy ? mergeRetryPolicy(options.retryPolicy) : undefined;
    if (retryPolicy != null) validateRetryPolicy(retryPolicy);

    return async function composedFetchImpl(input, init) {
        const initHeaders = new Headers(
            init?.headers ?? (input instanceof Request ? input.headers : undefined),
        );
        const url =
            typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const method = (
            init?.method ?? (input instanceof Request ? input.method : "GET")
        ).toUpperCase();

        if (userAgentValue != null && !initHeaders.has(USER_AGENT_HEADER)) {
            initHeaders.set(USER_AGENT_HEADER, userAgentValue);
        }

        let requestId: string | undefined;
        if (initHeaders.has(REQUEST_ID_HEADER)) {
            requestId = initHeaders.get(REQUEST_ID_HEADER) ?? undefined;
        } else if (requestIdFn != null) {
            requestId = requestIdFn();
            initHeaders.set(REQUEST_ID_HEADER, requestId);
        }

        const effectiveRedirect: RequestRedirect =
            init?.redirect ?? (input instanceof Request ? input.redirect : "manual");
        const finalInit: RequestInit = {
            ...init,
            headers: initHeaders,
            redirect: effectiveRedirect,
        };

        if (retryPolicy == null) {
            const ctx: RequestContext = {
                url,
                method,
                headers: initHeaders,
                attempt: 0,
                requestId,
            };
            return await runSingleAttempt(
                baseFetch,
                input,
                finalInit,
                ctx,
                hooks,
                effectiveRedirect,
            );
        }

        const template = buildRequestTemplate(input, finalInit);
        assertSignalNotAborted(template.signal);
        if (retryPolicy.maxRetries > 0 && retryPolicy.retryableMethods.includes(method)) {
            cloneOf(template);
        }
        return await runWithRetries(
            baseFetch,
            input,
            template,
            retryPolicy,
            hooks,
            {
                url,
                method,
                headers: initHeaders,
                requestId,
            },
        );
    } satisfies typeof fetch;
}

export function getRequestIdFromError(err: unknown): string | undefined {
    if (err == null || typeof err !== "object") return undefined;
    const raw = (err as { rawResponse?: { headers?: Headers | Record<string, string> } })
        .rawResponse;
    const headers = raw?.headers;
    if (headers == null) return undefined;
    if (typeof Headers !== "undefined" && headers instanceof Headers) {
        return headers.get(REQUEST_ID_HEADER) ?? headers.get(SERVER_CORRELATION_ID_HEADER) ?? undefined;
    }
    for (const wanted of [REQUEST_ID_HEADER, SERVER_CORRELATION_ID_HEADER]) {
        for (const [k, v] of Object.entries(headers)) {
            if (k.toLowerCase() === wanted.toLowerCase() && typeof v === "string") {
                return v;
            }
        }
    }
    return undefined;
}

const BLOCKED_REDIRECT = Symbol.for("@apet97/clockify115-sdk.blockedRedirect");
// Set by the generated request on its attempt when it reads a 2xx body to the end.
const READS_WHOLE_BODY = Symbol.for("@apet97/clockify115-sdk.readsWholeBody");
// The 2xx status of the attempt, set on it before any hook runs: the generated loop never sends a write again after
// that, even when its timeout wins while the hook runs.
const ANSWERED_2XX = Symbol.for("@apet97/clockify115-sdk.answered2xx");
const READ_ONLY_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

// The objects of a write whose earlier attempt was ambiguous, shared with the generated request and errors.ts
// through the global symbol registry. A WeakSet rather than a property: a hook can freeze what it is handed.
const ambiguousWrites = ((globalThis as Record<symbol, unknown>)[Symbol.for("@apet97/clockify115-sdk.ambiguousWrites")] ??=
    new WeakSet<object>()) as WeakSet<object>;

function markAmbiguous(target: unknown): void {
    if (typeof target === "object" && target !== null) ambiguousWrites.add(target);
}

function latch(target: unknown, key: symbol, value: unknown): void {
    if (typeof target !== "object" || target === null) return;
    try {
        Object.defineProperty(target, key, { value, configurable: true });
    } catch {
    }
}

function latchBlockedRedirect(input: RequestInfo | URL, error: unknown): void {
    if (error instanceof RedirectNotAllowedError) latch(input, BLOCKED_REDIRECT, error);
}

function assertNotRedirect(response: Response, redirect: RequestRedirect): void {
    if (redirect !== "manual") return;
    if ((response.status >= 300 && response.status < 400) || response.type === "opaqueredirect") {
        const location = response.headers.get("Location") ?? undefined;
        void discardBody(response);
        throw RedirectNotAllowedError.blockedResponse(response.status, location);
    }
}

function resolveUserAgent(opt: boolean | string | undefined): string | null {
    if (opt === false) return null;
    if (typeof opt === "string") return opt;
    return defaultUserAgent();
}

function resolveRequestIdFn(opt: boolean | (() => string) | undefined): (() => string) | null {
    if (opt === false) return null;
    if (typeof opt === "function") return opt;
    return generateRequestId;
}

function mergeRetryPolicy(
    user: RetryPolicy,
): Required<Omit<RetryPolicy, "computeDelay">> & Pick<RetryPolicy, "computeDelay"> {
    const retryableMethods = (
        user.retryableMethods ?? DEFAULT_RETRY_POLICY.retryableMethods
    ).map((method) => method.toUpperCase());
    const unsafeMethod = retryableMethods.find(
        (method) => method === "POST" || method === "PATCH",
    );
    if (unsafeMethod !== undefined) {
        throw new TypeError(
            `composedFetch: retryableMethods cannot include ${unsafeMethod}; POST and PATCH retries are not supported because their outcome may be ambiguous.`,
        );
    }

    return {
        maxRetries: user.maxRetries ?? DEFAULT_RETRY_POLICY.maxRetries,
        initialDelayMs: user.initialDelayMs ?? DEFAULT_RETRY_POLICY.initialDelayMs,
        maxDelayMs: user.maxDelayMs ?? DEFAULT_RETRY_POLICY.maxDelayMs,
        jitter: user.jitter ?? DEFAULT_RETRY_POLICY.jitter,
        retryableStatusCodes:
            user.retryableStatusCodes ?? DEFAULT_RETRY_POLICY.retryableStatusCodes,
        retryableMethods,
        ...(user.computeDelay !== undefined ? { computeDelay: user.computeDelay } : {}),
    };
}

async function runSingleAttempt(
    baseFetch: typeof fetch,
    input: RequestInfo | URL,
    init: RequestInit,
    ctx: RequestContext,
    hooks: ComposedFetchHooks | undefined,
    redirect: RequestRedirect,
): Promise<Response> {
    const start = Date.now();
    await safeHook(hooks?.beforeRequest, ctx);
    try {
        const response = await baseFetch(input, init);
        if (input instanceof Request) keepAbortable(response, input);
        assertNotRedirect(response, redirect);
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- out-of-contract fetch doubles
        if (response?.ok) latch(input, ANSWERED_2XX, response.status);
        const durationMs = Date.now() - start;
        await safeHook(hooks?.afterResponse, { ...ctx, response, durationMs });
        await emitResponseMetrics(hooks, ctx, response, durationMs);
        return response;
    } catch (error) {
        latchBlockedRedirect(input, error);
        const durationMs = Date.now() - start;
        await safeHook(hooks?.onError, { ...ctx, error, durationMs });
        await emitErrorMetrics(hooks, ctx, durationMs);
        throw error;
    }
}

type AttemptOutcome =
    | { readonly kind: "response"; readonly response: Response; readonly durationMs: number }
    | { readonly kind: "error"; readonly error: unknown; readonly durationMs: number };

type ErrorAttemptDisposition =
    | { readonly retry: true; readonly nextAttempt: number }
    | { readonly retry: false; readonly failure: unknown };

type ResponseAttemptDisposition =
    | { readonly retry: true; readonly nextAttempt: number; readonly reason: string }
    | { readonly retry: false; readonly response: Response };

function classifyErrorAttempt(
    error: unknown,
    attempt: number,
    policy: ReturnType<typeof mergeRetryPolicy>,
    method: string,
    signal: AbortSignal,
): ErrorAttemptDisposition {
    if (error instanceof RedirectNotAllowedError) {
        return { retry: false, failure: error };
    }
    if (signal.aborted) {
        return { retry: false, failure: abortReason(signal) };
    }
    if (isAbortError(error)) {
        return { retry: false, failure: toError(error) };
    }
    if (attempt >= policy.maxRetries || !policy.retryableMethods.includes(method)) {
        return { retry: false, failure: toError(error) };
    }
    return { retry: true, nextAttempt: attempt + 1 };
}

function classifyResponseAttempt(
    response: Response,
    attempt: number,
    policy: ReturnType<typeof mergeRetryPolicy>,
    method: string,
): ResponseAttemptDisposition {
    if (
        attempt >= policy.maxRetries ||
        !policy.retryableStatusCodes.includes(response.status) ||
        !policy.retryableMethods.includes(method)
    ) {
        return { retry: false, response };
    }
    return {
        retry: true,
        nextAttempt: attempt + 1,
        reason: String(response.status),
    };
}

async function executeRetryableAttempt(
    baseFetch: typeof fetch,
    input: RequestInfo | URL,
    template: Request,
    ctx: RequestContext,
    hooks: ComposedFetchHooks | undefined,
    readAhead: boolean,
): Promise<AttemptOutcome> {
    const start = Date.now();
    await safeHook(hooks?.beforeRequest, ctx);
    try {
        assertSignalNotAborted(template.signal);
        const sent = new Request(cloneOf(template), preservedInit(template));
        const response = await abortable(template.signal, () => baseFetch(sent), discardBody);
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- out-of-contract fetch doubles
        if (response == null) {
            throw new TypeError("composedFetch: the underlying fetch resolved without a Response");
        }
        assertNotRedirect(response, template.redirect);
        const durationMs = Date.now() - start;
        if (readAhead && response.ok) await readToEnd(response, template.signal);
        keepAbortable(response, template, sent, ...(input instanceof Request ? [input] : []));
        return { kind: "response", response, durationMs };
    } catch (error) {
        latchBlockedRedirect(input, error);
        return { kind: "error", error, durationMs: Date.now() - start };
    }
}

async function runWithRetries(
    baseFetch: typeof fetch,
    input: RequestInfo | URL,
    template: Request,
    policy: ReturnType<typeof mergeRetryPolicy>,
    hooks: ComposedFetchHooks | undefined,
    base: Omit<RequestContext, "attempt">,
): Promise<Response> {
    const isWrite = !READ_ONLY_METHODS.has(base.method);
    let ambiguous = false;
    // The input is marked too: the generated loop reads it from the attempt it sent.
    const remember = <T>(final: T): T => {
        if (ambiguous) {
            markAmbiguous(final);
            markAmbiguous(input);
        }
        return final;
    };
    // A typed read whose caller reads the whole 2xx body: a connection that fails
    // mid-body fails the attempt here, within the same budget, while a retry
    // remains. A body handed to the caller as a stream is never read ahead.
    const readsWholeBody =
        input instanceof Request &&
        Reflect.get(input, READS_WHOLE_BODY) === true &&
        READ_ONLY_METHODS.has(base.method) &&
        policy.retryableMethods.includes(base.method);
    for (let attempt = 0; ; attempt++) {
        assertSignalNotAborted(template.signal);
        const ctx: RequestContext = { ...base, attempt };
        const outcome = await executeRetryableAttempt(
            baseFetch,
            input,
            template,
            ctx,
            hooks,
            readsWholeBody && attempt < policy.maxRetries,
        );

        switch (outcome.kind) {
            case "error": {
                const { error, durationMs } = outcome;
                await safeHook(hooks?.onError, { ...ctx, error, durationMs });
                await emitErrorMetrics(hooks, ctx, durationMs);
                const disposition = classifyErrorAttempt(
                    error,
                    attempt,
                    policy,
                    base.method,
                    template.signal,
                );
                if (!disposition.retry) {
                    throw remember(disposition.failure);
                }
                ambiguous ||= isWrite;
                const delayMs = computeRetryDelay(attempt, undefined, policy);
                await safeHook(hooks?.onRetry, {
                    ...ctx,
                    cause: { error },
                    nextAttempt: disposition.nextAttempt,
                    delayMs,
                });
                await emitRetryMetric(hooks, base.method, disposition.nextAttempt, "network_error");
                await sleep(delayMs, template.signal);
                break;
            }
            case "response": {
                const { response, durationMs } = outcome;
                if (response.ok) latch(input, ANSWERED_2XX, response.status);
                await safeHook(hooks?.afterResponse, { ...ctx, response, durationMs });
                await emitResponseMetrics(hooks, ctx, response, durationMs);
                const disposition = classifyResponseAttempt(
                    response,
                    attempt,
                    policy,
                    base.method,
                );
                if (!disposition.retry) {
                    releaseReplay(template);
                    return remember(disposition.response);
                }
                ambiguous ||= isWrite;
                void discardBody(response);
                assertSignalNotAborted(template.signal);
                const delayMs = computeRetryDelay(attempt, response, policy);
                await safeHook(hooks?.onRetry, {
                    ...ctx,
                    cause: { response },
                    nextAttempt: disposition.nextAttempt,
                    delayMs,
                });
                await emitRetryMetric(
                    hooks,
                    base.method,
                    disposition.nextAttempt,
                    disposition.reason,
                );
                await sleep(delayMs, template.signal);
                break;
            }
        }
    }
}

/**
 * Reads a copy of the body to its end, so a connection that fails mid-body
 * fails this attempt. The response's own body keeps every chunk for its reader.
 */
async function readToEnd(response: Response, signal: AbortSignal): Promise<void> {
    const reader = response.clone().body?.getReader();
    if (reader === undefined) return;
    try {
        await abortable(signal, async () => {
            while (!(await reader.read()).done) {
                // Only the end, or the failure, matters here.
            }
        });
    } catch (error) {
        void reader.cancel().catch(() => undefined);
        void discardBody(response);
        throw error;
    }
}

function buildRequestTemplate(input: RequestInfo | URL, init: RequestInit): Request {
    if (!(input instanceof Request)) return new Request(input, init);
    return new Request(input, { ...preservedInit(input), ...init });
}

function preservedInit(request: Request): RequestInit {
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

const bodyRequests = new WeakMap<object, readonly Request[]>();

function keepAbortable(response: Response | null | undefined, ...requests: Request[]): void {
    const body: unknown = response?.body;
    if (typeof body === "object" && body !== null) bodyRequests.set(body, requests);
}

const clones = new WeakMap<Request, Request[]>();

function cloneOf(template: Request): Request {
    const copy = template.clone();
    clones.set(template, [...(clones.get(template) ?? []), copy]);
    return copy;
}

function releaseReplay(template: Request): void {
    for (const { body } of [template, ...(clones.get(template) ?? [])]) void body?.cancel().catch(() => undefined);
}

function validateRetryPolicy(policy: ReturnType<typeof mergeRetryPolicy>): void {
    if (!Number.isInteger(policy.maxRetries) || policy.maxRetries < 0) {
        throw new TypeError("composedFetch: maxRetries must be a finite integer greater than or equal to zero");
    }
    if (!Number.isFinite(policy.initialDelayMs) || policy.initialDelayMs < 0) {
        throw new TypeError("composedFetch: initialDelayMs must be a finite number greater than or equal to zero");
    }
    if (!Number.isFinite(policy.maxDelayMs) || policy.maxDelayMs < 0) {
        throw new TypeError("composedFetch: maxDelayMs must be a finite number greater than or equal to zero");
    }
    if (!Number.isFinite(policy.jitter) || policy.jitter < 0 || policy.jitter > 1) {
        throw new TypeError("composedFetch: jitter must be a finite number from 0 through 1");
    }
}

function assertSignalNotAborted(signal: AbortSignal): void {
    if (signal.aborted) throw abortReason(signal);
}

async function discardBody(response: Response): Promise<void> {
    try {
        await response.body?.cancel();
    } catch {
    }
}

function abortable<T>(
    signal: AbortSignal,
    start: () => T | PromiseLike<T>,
    onAbandoned?: (value: T) => Promise<void>,
): Promise<T> {
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
    if (signal.aborted) return Promise.reject(abortReason(signal));
    return new Promise<T>((resolve, reject) => {
        let state: "pending" | "settled" = "pending";
        const finish = (complete: () => void): void => {
            if (state === "settled") return;
            state = "settled";
            signal.removeEventListener("abort", onAbort);
            complete();
        };
        const onAbort = (): void => {
            finish(() => {
                // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
                reject(abortReason(signal));
            });
        };
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) {
            onAbort();
            return;
        }
        let started: T | PromiseLike<T>;
        try {
            started = start();
        } catch (cause) {
            // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
            finish(() => { reject(cause); });
            return;
        }
        Promise.resolve(started).then(
            (value) => {
                if (state === "settled") {
                    void onAbandoned?.(value);
                    return;
                }
                finish(() => {
                    resolve(value);
                });
            },
            (cause: unknown) => {
                finish(() => {
                    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
                    reject(cause);
                });
            },
        );
    });
}

function toError(value: unknown): Error {
    return value instanceof Error ? value : new Error(String(value), { cause: value });
}

function isAbortError(value: unknown): boolean {
    return (
        typeof value === "object" &&
        value !== null &&
        (value as { name?: unknown }).name === "AbortError"
    );
}

function computeRetryDelay(
    attempt: number,
    response: Response | undefined,
    policy: ReturnType<typeof mergeRetryPolicy>,
): number {
    if (policy.computeDelay != null) {
        const delayMs = policy.computeDelay(attempt, response);
        if (!Number.isFinite(delayMs) || delayMs < 0) {
            throw new TypeError(
                "composedFetch: retryPolicy.computeDelay must return a finite number greater than or equal to zero",
            );
        }
        return delayMs;
    }
    if (response != null) {
        const retryAfter = response.headers.get("Retry-After");
        if (retryAfter != null) {
            const delay = retryAfterDelayMs(retryAfter);
            if (delay !== undefined) {
                return Math.min(applyJitter(delay, policy.jitter, true), policy.maxDelayMs);
            }
        }
        const rateLimitReset = response.headers.get("X-RateLimit-Reset");
        if (rateLimitReset != null) {
            const reset = rateLimitResetAtMs(rateLimitReset);
            if (reset !== undefined) {
                const dateMs = reset - Date.now();
                if (dateMs > 0) {
                    return Math.min(applyJitter(dateMs, policy.jitter, true), policy.maxDelayMs);
                }
            }
        }
    }
    const exp = Math.min(policy.initialDelayMs * 2 ** attempt, policy.maxDelayMs);
    return applyJitter(exp, policy.jitter, false);
}

function applyJitter(delay: number, jitter: number, positiveOnly: boolean): number {
    if (jitter <= 0) return delay;
    if (positiveOnly) {
        return delay * (1 + Math.random() * jitter);
    }
    return delay * (1 + (Math.random() - 0.5) * jitter);
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
    if (signal.aborted) return Promise.reject(abortReason(signal));
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            signal.removeEventListener("abort", onAbort);
            resolve();
        }, Math.min(ms, 2 ** 31 - 1));
        const onAbort = () => {
            clearTimeout(timer);
            signal.removeEventListener("abort", onAbort);
            // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
            reject(abortReason(signal));
        };
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
    });
}

function abortReason(signal: AbortSignal): unknown {
    return signal.reason;
}

async function emitResponseMetrics(
    hooks: ComposedFetchHooks | undefined,
    ctx: RequestContext,
    response: Response,
    durationMs: number,
): Promise<void> {
    if (hooks?.onMetric == null) return;
    await safeHook(hooks.onMetric, {
        name: "request.duration",
        value: durationMs,
        attributes: {
            method: ctx.method,
            outcome: response.ok ? "success" : "http_error",
            status: response.status,
        },
    });
    const remaining = Number.parseInt(response.headers.get("X-RateLimit-Remaining") ?? "", 10);
    if (Number.isFinite(remaining)) {
        await safeHook(hooks.onMetric, {
            name: "rate_limit.remaining",
            value: remaining,
            attributes: { method: ctx.method },
        });
    }
}

async function emitErrorMetrics(
    hooks: ComposedFetchHooks | undefined,
    ctx: RequestContext,
    durationMs: number,
): Promise<void> {
    if (hooks?.onMetric == null) return;
    await safeHook(hooks.onMetric, {
        name: "request.duration",
        value: durationMs,
        attributes: { method: ctx.method, outcome: "error" },
    });
}

async function emitRetryMetric(
    hooks: ComposedFetchHooks | undefined,
    method: string,
    nextAttempt: number,
    reason: string,
): Promise<void> {
    if (hooks?.onMetric == null) return;
    await safeHook(hooks.onMetric, {
        name: "retry.count",
        value: nextAttempt,
        attributes: { method, reason },
    });
}

async function safeHook<T>(
    hook: ((arg: T) => void | Promise<void>) | undefined,
    arg: T,
): Promise<void> {
    if (hook == null) return;
    try {
        await hook(arg);
    } catch (err) {
        console.warn("@apet97/clockify115-sdk composedFetch hook failed:", err);
    }
}
