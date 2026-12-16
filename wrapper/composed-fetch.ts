import { PACKAGE_VERSION } from "./generated/version.js";
import { isRecord } from "./internal/is-record.js";
import { RedirectNotAllowedError } from "./internal/redirect-not-allowed-error.js";
import * as transport from "./src/core/request.js";

export { isClockifyRateLimitBody } from "./src/core/request.js";

const PACKAGE_NAME = "clockify115-sdk" as const;

export const REQUEST_ID_HEADER = "X-Request-Id" as const;

const SERVER_CORRELATION_ID_HEADER = "x-amz-cf-id" as const;

export const USER_AGENT_HEADER = "User-Agent" as const;

export interface RetryPolicy {
    maxRetries?: number;
    initialDelayMs?: number;
    maxDelayMs?: number;
    jitter?: number;
    retryableStatusCodes?: readonly number[];
    /** PUT and DELETE retry only when Clockify's own 429 proves it refused the write. */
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
    const product = `${PACKAGE_NAME}/${PACKAGE_VERSION}`;
    const runtime: { version?: string; platform?: string; arch?: string } | undefined =
        typeof process === "undefined" ? undefined : process;
    if (!runtime?.version || !runtime.platform || !runtime.arch) return product;
    return `${product} (Node.js ${runtime.version}; ${runtime.platform} ${runtime.arch})`;
}

export function generateRequestId(): string {
    return globalThis.crypto.randomUUID();
}

export function composedFetch(options: ComposedFetchOptions = {}): typeof fetch {
    const baseFetch = options.fetch ?? globalThis.fetch;
    if (typeof baseFetch !== "function") {
        throw new TypeError(
            "composedFetch: no `fetch` implementation found. Pass `options.fetch` or run on Node 22.13+ / a browser.",
        );
    }

    const userAgentValue = typeof options.userAgent === "string" ? options.userAgent :
        options.userAgent === false ? undefined : defaultUserAgent();
    const requestIdFn = typeof options.requestId === "function" ? options.requestId :
        options.requestId === false ? undefined : generateRequestId;
    const hooks = options.hooks;
    const retryPolicy = options.retryPolicy ? mergeRetryPolicy(options.retryPolicy) : undefined;
    if (retryPolicy != null) validateRetryPolicy(retryPolicy);

    return async function composedFetchImpl(input, init) {
        const request = input instanceof Request ? input : undefined;
        const initHeaders = new Headers(init?.headers ?? request?.headers);
        const url = input instanceof Request ? input.url : input.toString();
        const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
        if (userAgentValue != null && !initHeaders.has(USER_AGENT_HEADER)) {
            initHeaders.set(USER_AGENT_HEADER, userAgentValue);
        }

        let requestId = initHeaders.get(REQUEST_ID_HEADER) ?? undefined;
        if (requestId === undefined && requestIdFn != null) {
            requestId = requestIdFn();
            initHeaders.set(REQUEST_ID_HEADER, requestId);
        }

        const redirect = init?.redirect ?? request?.redirect ?? "manual";
        const effectiveRedirect = redirect === "follow" && !transport.isReadOnlyMethod(method) ? "manual" : redirect;
        const finalInit: RequestInit = {
            ...init,
            headers: initHeaders,
            redirect: effectiveRedirect,
        };

        const base = { url, method, headers: initHeaders, requestId };
        if (retryPolicy == null) {
            return dispatch(input, effectiveRedirect, { ...base, attempt: 0 }, hooks, async () => {
                (init?.signal === undefined ? request?.signal : init.signal)?.throwIfAborted();
                const response = await baseFetch(input, finalInit);
                return request ? transport.keepAbortable(response, request) : response;
            });
        }

        const template = new Request(input, {
            ...(request ? transport.preservedRequestInit(request) : {}),
            ...finalInit,
        });
        return runWithRetries(baseFetch, input, template, retryPolicy, hooks, base);
    } satisfies typeof fetch;
}

export function getRequestIdFromError(err: unknown): string | undefined {
    if (!isRecord(err) || !isRecord(err.rawResponse)) return undefined;
    const { headers } = err.rawResponse;
    if (!isRecord(headers)) return undefined;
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

function assertNotRedirect(response: Response, redirect: RequestRedirect): void {
    if (redirect !== "manual") return;
    if ((response.status >= 300 && response.status < 400) || response.type === "opaqueredirect") {
        const location = response.headers.get("Location") ?? undefined;
        void transport.discardBody(response);
        throw RedirectNotAllowedError.blockedResponse(response.status, location);
    }
}

function mergeRetryPolicy(
    user: RetryPolicy,
): Required<Omit<RetryPolicy, "computeDelay">> & Pick<RetryPolicy, "computeDelay"> {
    const retryableMethods = (
        user.retryableMethods ?? transport.READ_ONLY_METHODS
    ).map((method) => method.toUpperCase());
    const unsafeMethod = retryableMethods.find(
        (method) => method === "POST" || method === "PATCH",
    );
    if (unsafeMethod !== undefined) {
        throw new TypeError("composedFetch: retryableMethods cannot include " + unsafeMethod);
    }

    return {
        ...user,
        maxRetries: user.maxRetries ?? 2,
        initialDelayMs: user.initialDelayMs ?? 1000,
        maxDelayMs: user.maxDelayMs ?? 60_000,
        jitter: user.jitter ?? 0.2,
        retryableStatusCodes: user.retryableStatusCodes ?? transport.RETRYABLE_STATUS_CODES,
        retryableMethods,
    };
}

async function dispatch(
    input: RequestInfo | URL,
    redirect: RequestRedirect,
    ctx: RequestContext,
    hooks: ComposedFetchHooks | undefined,
    send: () => Promise<Response>,
    readAhead?: AbortSignal,
): Promise<Response> {
    const start = Date.now();
    await safeHook(hooks?.beforeRequest, ctx);
    try {
        const response = await send();
        assertNotRedirect(response, redirect);
        const durationMs = Date.now() - start;
        if (hasSuccessStatus(response)) {
            transport.latch(input, transport.ANSWERED_2XX, response.status);
            if (readAhead) await readToEnd(response, readAhead);
        }
        await safeHook(hooks?.afterResponse, { ...ctx, response, durationMs });
        await emitMetrics(hooks, ctx.method, durationMs, response);
        return response;
    } catch (error) {
        if (error instanceof RedirectNotAllowedError) transport.latch(input, transport.BLOCKED_REDIRECT, error);
        const durationMs = Date.now() - start;
        await safeHook(hooks?.onError, { ...ctx, error, durationMs });
        await emitMetrics(hooks, ctx.method, durationMs);
        throw error;
    }
}

function hasSuccessStatus(response: Response | undefined): boolean {
    return response?.ok === true;
}

function requireResponse(response: Response | null | undefined): Response {
    if (response == null) throw new TypeError("composedFetch: the underlying fetch resolved without a Response");
    return response;
}

async function runWithRetries(
    baseFetch: typeof fetch,
    input: RequestInfo | URL,
    template: Request,
    policy: ReturnType<typeof mergeRetryPolicy>,
    hooks: ComposedFetchHooks | undefined,
    base: Omit<RequestContext, "attempt">,
): Promise<Response> {
    const { signal } = template;
    const read = transport.isReadOnlyMethod(base.method);
    const eligible = read || transport.isRetryableMutation(base.method);
    const maxRetries = eligible && policy.retryableMethods.includes(base.method) ? policy.maxRetries : 0;
    const readAhead = read && input instanceof Request && Reflect.get(input, transport.READS_WHOLE_BODY) === true;

    return transport.runAttempts<Response>(template, maxRetries, async (attempt, canRetry, nextRequest) => {
        const send = async (): Promise<Response> => {
            signal.throwIfAborted();
            const sent = nextRequest(signal);
            const response = requireResponse(await transport.abortable(signal, () => baseFetch(sent), transport.discardBody));
            return transport.keepAbortable(response, template, sent, ...(input instanceof Request ? [input] : []));
        };
        const ctx = { ...base, attempt };
        let cause: RetryContext["cause"];
        let response: Response | undefined;
        try {
            response = await dispatch(input, template.redirect, ctx, hooks, send, canRetry && readAhead ? signal : undefined);
            if (!canRetry || !await transport.shouldRetryResponse(response, signal, read, policy.retryableStatusCodes)) {
                return { kind: "complete", value: response };
            }
            void transport.discardBody(response);
            signal.throwIfAborted();
            cause = { response };
        } catch (error) {
            if (error instanceof RedirectNotAllowedError) throw error;
            signal.throwIfAborted();
            if (!canRetry || !read || transport.isTerminalTransportError(error)) {
                throw error instanceof Error ? error : new Error(String(error), { cause: error });
            }
            cause = { error };
        }
        const delayMs = computeRetryDelay(attempt, response, policy);
        const nextAttempt = attempt + 1;
        await safeHook(hooks?.onRetry, { ...ctx, cause, nextAttempt, delayMs });
        await safeHook(hooks?.onMetric, {
            name: "retry.count",
            value: nextAttempt,
            attributes: { method: base.method, reason: response ? String(response.status) : "network_error" },
        });
        return { kind: "retry", delayMs };
    });
}

async function readToEnd(response: Response, signal: AbortSignal): Promise<void> {
    try {
        await transport.readResponse(response.clone(), signal, false);
    } catch (error) {
        void transport.discardBody(response, error);
        throw error;
    }
}

function validateRetryPolicy(policy: ReturnType<typeof mergeRetryPolicy>): void {
    if (!Number.isSafeInteger(policy.maxRetries) || policy.maxRetries < 0) {
        throw new TypeError("composedFetch: maxRetries must be a finite integer greater than or equal to zero");
    }
    for (const key of ["initialDelayMs", "maxDelayMs"] as const) {
        if (!Number.isFinite(policy[key]) || policy[key] < 0) {
            throw new TypeError("composedFetch: " + key + " must be a finite number greater than or equal to zero");
        }
    }
    if (!Number.isFinite(policy.jitter) || policy.jitter < 0 || policy.jitter > 1) {
        throw new TypeError("composedFetch: jitter must be a finite number from 0 through 1");
    }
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
    const hint = transport.retryHintMs(response);
    if (hint !== undefined) return Math.min(applyJitter(hint, policy.jitter, true), policy.maxDelayMs);
    const exp = Math.min(policy.initialDelayMs * 2 ** attempt, policy.maxDelayMs);
    return applyJitter(exp, policy.jitter, false);
}

function applyJitter(delay: number, jitter: number, positiveOnly: boolean): number {
    if (jitter <= 0) return delay;
    return delay * (1 + (Math.random() - (positiveOnly ? 0 : 0.5)) * jitter);
}

async function emitMetrics(
    hooks: ComposedFetchHooks | undefined,
    method: string,
    durationMs: number,
    response?: Response,
): Promise<void> {
    if (!hooks?.onMetric) return;
    await safeHook(hooks.onMetric, {
        name: "request.duration",
        value: durationMs,
        attributes: response
            ? { method, outcome: response.ok ? "success" : "http_error", status: response.status }
            : { method, outcome: "error" },
    });
    const remaining = Number.parseInt(response?.headers.get("X-RateLimit-Remaining") ?? "", 10);
    if (Number.isFinite(remaining)) {
        await safeHook(hooks.onMetric, { name: "rate_limit.remaining", value: remaining, attributes: { method } });
    }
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
