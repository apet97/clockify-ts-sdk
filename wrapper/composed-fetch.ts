import { retry } from "./generated/behavior-policy.js";
import { PACKAGE_VERSION } from "./generated/version.js";
import { hostNodeVersion } from "./internal/host-env.js";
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
    /**
     * PUT and DELETE repeat only for a client call whose operation has observed evidence that a
     * repeat is harmless for the token type (AM-4). A raw write is never repeated, whatever it is
     * answered. The write helpers, such as `runWrite` and `resendRefusedWrite`, send a write again only
     * after Clockify's own rate-limit refusal.
     */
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
    if (!hostNodeVersion() || !runtime?.version || !runtime.platform || !runtime.arch) return product;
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

    const { userAgent = true, requestId: id = true, hooks } = options;
    const userAgentValue = userAgent === true ? defaultUserAgent() : userAgent;
    const requestIdFn = id === true ? generateRequestId : id;
    const requestedPolicy = options.retryPolicy ?? (retry.composedDefault ? {} : undefined);
    const retryPolicy = requestedPolicy && mergeRetryPolicy(requestedPolicy);

    return async function composedFetchImpl(input, init) {
        const request = input instanceof Request ? input : undefined;
        const initHeaders = new Headers(init?.headers ?? request?.headers);
        const url = input instanceof Request ? input.url : input.toString();
        const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
        if (userAgentValue !== false && !initHeaders.has(USER_AGENT_HEADER)) {
            initHeaders.set(USER_AGENT_HEADER, userAgentValue);
        }

        const shared = transport.repeatBudget(input);
        let requestId = initHeaders.get(REQUEST_ID_HEADER) ?? shared?.requestId;
        if (requestId === undefined && requestIdFn) requestId = requestIdFn();
        if (requestId !== undefined) {
            initHeaders.set(REQUEST_ID_HEADER, requestId);
            if (shared) shared.requestId = requestId;
        }

        const redirect = init?.redirect ?? request?.redirect ?? "manual";
        const effectiveRedirect = redirect === "follow" && !transport.isReadOnlyMethod(method) ? "manual" : redirect;
        const finalInit: RequestInit = {
            ...init,
            method,
            headers: initHeaders,
            redirect: effectiveRedirect,
        };

        const base = { url, method, headers: initHeaders, requestId };
        // The client marks each attempt that it sends and ends it through the signal of the request. Another signal in init would replace that one.
        const timedByClient = init?.signal === undefined && shared !== undefined;
        if (shared) {
            // The client loop repeats what no policy here repeats: every attempt without a policy, else one that timed out. The signal of
            // the attempt can have ended with it, so the loop gives the one of the call. Another composed fetch around this one reports first.
            const outer = shared.onRepeat;
            shared.onRepeat = async (cause, delayMs, call) => {
                await outer?.(cause, delayMs, call);
                const ctx = { ...base, attempt: shared.spent - 1 };
                await timedAttempt(method, call, false, signal => reportRetry(signal, hooks, ctx, cause, delayMs));
            };
        }
        if (!retryPolicy) {
            const caller = init?.signal === undefined ? request?.signal : init.signal;
            const ctx = { ...base, attempt: shared?.spent ?? 0 };
            return timedAttempt(method, caller, timedByClient, signal => dispatch(input, effectiveRedirect, ctx, hooks, async () => {
                const response = await baseFetch(input, { ...finalInit, signal });
                return transport.keepAbortable(response, request, caller);
            }, signal));
        }

        const template = new Request(input, {
            ...(request ? transport.preservedRequestInit(request) : {}),
            ...finalInit,
        });
        return runWithRetries(baseFetch, input, template, retryPolicy, hooks, base, timedByClient);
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
        throw RedirectNotAllowedError.blockedResponse(response.status, location);
    }
}

function mergeRetryPolicy(
    user: RetryPolicy,
): Required<Omit<RetryPolicy, "computeDelay">> & Pick<RetryPolicy, "computeDelay"> {
    const retryableMethods = (
        user.retryableMethods ?? retry.readMethods
    ).map((method) => method.toUpperCase());
    const unsafeMethod = retryableMethods.find(
        (method) => method === "POST" || method === "PATCH",
    );
    if (unsafeMethod !== undefined) {
        throw new TypeError("composedFetch: retryableMethods cannot include " + unsafeMethod);
    }

    const policy = {
        maxRetries: retry.composedCount, initialDelayMs: retry.composedBase, maxDelayMs: retry.composedCap, jitter: retry.composedSpread / 100,
        retryableStatusCodes: retry.statuses,
        ...user,
        retryableMethods,
    };
    validateRetryPolicy(policy);
    return policy;
}

/** The client times its own attempts, with `timeoutInSeconds`. A second timer would end an attempt that may take longer, so only a raw composed fetch has one. */
async function timedAttempt<T>(method: string, caller: AbortSignal | null | undefined, timedByClient: boolean, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    caller?.throwIfAborted();
    if (timedByClient && caller) return await run(caller);
    const deadline = transport.isReadOnlyMethod(method) ? transport.READ_DEADLINE_MS : transport.WRITE_DEADLINE_MS;
    const controller = new AbortController();
    const timer = setTimeout(() => { controller.abort(new DOMException("Timeout", "TimeoutError")); }, deadline);
    try {
        return await run(caller ? AbortSignal.any([caller, controller.signal]) : controller.signal);
    } finally {
        clearTimeout(timer);
    }
}

async function dispatch(
    input: RequestInfo | URL,
    redirect: RequestRedirect,
    ctx: RequestContext,
    hooks: ComposedFetchHooks | undefined,
    send: () => Promise<Response>,
    signal: AbortSignal,
    readAhead = false,
): Promise<Response> {
    const start = Date.now();
    let response: Response | undefined;
    try {
        await safeHook(signal, hooks?.beforeRequest, ctx);
        response = await transport.abortable(signal, send, transport.discardBody);
        assertNotRedirect(response, redirect);
        const durationMs = Date.now() - start;
        if (hasSuccessStatus(response)) {
            transport.latch(input, transport.ANSWERED_2XX, response.status);
            if (readAhead) await transport.readResponse(response.clone(), signal, false);
        }
        await safeHook(signal, hooks?.afterResponse, { ...ctx, response, durationMs });
        await emitMetrics(signal, hooks, ctx.method, durationMs, response);
        return response;
    } catch (error) {
        if (response) void transport.discardBody(response, error);
        if (error instanceof RedirectNotAllowedError) transport.latch(input, transport.BLOCKED_REDIRECT, error);
        const durationMs = Date.now() - start;
        await safeHook(signal, hooks?.onError, { ...ctx, error, durationMs });
        await emitMetrics(signal, hooks, ctx.method, durationMs);
        throw error;
    }
}

function hasSuccessStatus(response: Response | undefined): boolean {
    return response?.ok === true;
}

function requireResponse(response: Response | undefined): Response {
    if (!response) throw new TypeError("composedFetch: the underlying fetch resolved without a Response");
    return response;
}

async function runWithRetries(
    baseFetch: typeof fetch,
    input: RequestInfo | URL,
    template: Request,
    policy: ReturnType<typeof mergeRetryPolicy>,
    hooks: ComposedFetchHooks | undefined,
    base: Omit<RequestContext, "attempt">,
    timedByClient: boolean,
): Promise<Response> {
    // A client call carries its repeat class and the call's one budget. An unidentified request
    // is a read only for GET, HEAD and OPTIONS, and any other method is never repeated.
    const shared = transport.repeatBudget(input);
    const repeat = shared?.repeat ?? (transport.isReadOnlyMethod(template.method) ? "read" : "write");
    const read = repeat === "read";
    // An identified read, such as a report POST, follows the policy's choice for GET.
    const repeatable = policy.retryableMethods.includes(shared && read ? "GET" : template.method) &&
        (read || repeat === "harmless-write");
    const budget = shared ?? { repeat, fixed: true, limit: repeatable ? policy.maxRetries : 0, spent: 0, mayHaveApplied: false };
    if (repeatable && !budget.fixed) budget.limit = Math.max(budget.limit, policy.maxRetries);
    const readAhead = read && input instanceof Request && Reflect.get(input, transport.READS_WHOLE_BODY) === true;

    return transport.runAttempts<Response>(template, budget, (attempt, mayRetry, nextRequest) => timedAttempt(template.method, template.signal, timedByClient, async signal => {
        const canRetry = repeatable && mayRetry();
        const send = async (): Promise<Response> => {
            const sent = nextRequest(signal);
            const response = requireResponse(await baseFetch(sent));
            return transport.keepAbortable(response, template, sent, ...(input instanceof Request ? [input] : []));
        };
        const ctx = { ...base, attempt: budget.spent };
        let cause: RetryContext["cause"];
        let mayHaveApplied: boolean;
        let response: Response | undefined;
        try {
            response = await dispatch(input, template.redirect, ctx, hooks, send, signal, canRetry && readAhead);
            if (!canRetry || !transport.shouldRetryResponse(response, repeatable, policy.retryableStatusCodes)) {
                // The policy's list decides for the whole call. The loop of the client around this one has a list of its own.
                if (!response.ok && !policy.retryableStatusCodes.includes(response.status)) budget.limit = budget.spent;
                return { kind: "complete", value: response };
            }
            mayHaveApplied = await transport.answerMayHaveApplied(response, read, signal);
            signal.throwIfAborted();
            cause = { response };
        } catch (error) {
            if (error instanceof RedirectNotAllowedError) throw error;
            signal.throwIfAborted();
            if (!canRetry || transport.isTerminalTransportError(error)) {
                throw error instanceof Error ? error : new Error(String(error), { cause: error });
            }
            mayHaveApplied = transport.failureMayHaveApplied(error, read);
            cause = { error };
        }
        const delayMs = computeRetryDelay(attempt, response, policy);
        await reportRetry(signal, hooks, ctx, cause, delayMs);
        return { kind: "retry", delayMs, mayHaveApplied };
    }));
}

async function reportRetry(
    signal: AbortSignal,
    hooks: ComposedFetchHooks | undefined,
    ctx: RequestContext,
    cause: RetryContext["cause"],
    delayMs: number,
): Promise<void> {
    const nextAttempt = ctx.attempt + 1;
    await safeHook(signal, hooks?.onRetry, { ...ctx, cause, nextAttempt, delayMs });
    await safeHook(signal, hooks?.onMetric, {
        name: "retry.count",
        value: nextAttempt,
        attributes: { method: ctx.method, reason: "response" in cause ? String(cause.response.status) : "network_error" },
    });
}

function validateRetryPolicy(policy: ReturnType<typeof mergeRetryPolicy>): void {
    if (!Number.isSafeInteger(policy.maxRetries) || policy.maxRetries < 0) {
        throw new TypeError("Invalid maxRetries");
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
    const { maxDelayMs, initialDelayMs, jitter } = policy;
    const hint = transport.retryHintMs(response);
    const offset = jitter && Math.random() * jitter;
    return hint === undefined
        ? Math.min(initialDelayMs * 2 ** attempt, maxDelayMs) * (1 + offset - jitter / 2)
        : Math.min(hint * (1 + offset), maxDelayMs);
}

async function emitMetrics(
    signal: AbortSignal,
    hooks: ComposedFetchHooks | undefined,
    method: string,
    durationMs: number,
    response?: Response,
): Promise<void> {
    if (!hooks?.onMetric || signal.aborted) return;
    await safeHook(signal, hooks.onMetric, {
        name: "request.duration",
        value: durationMs,
        attributes: response
            ? { method, outcome: response.ok ? "success" : "http_error", status: response.status }
            : { method, outcome: "error" },
    });
    const remaining = Number.parseInt(response?.headers.get("X-RateLimit-Remaining") ?? "", 10);
    if (Number.isFinite(remaining)) {
        await safeHook(signal, hooks.onMetric, { name: "rate_limit.remaining", value: remaining, attributes: { method } });
    }
}

async function safeHook<T>(
    signal: AbortSignal,
    hook: ((arg: T) => void | Promise<void>) | undefined,
    arg: T,
): Promise<void> {
    if (!hook) return;
    const pending = (async () => {
        try {
            await hook(arg);
        } catch (err) {
            console.warn("@apet97/clockify115-sdk composedFetch hook failed:", err);
        }
    })();
    await transport.abortable(signal, () => pending);
}
