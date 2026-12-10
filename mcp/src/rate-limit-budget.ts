import { AsyncLocalStorage } from "node:async_hooks";

import { RateLimitError } from "@apet97/clockify115-sdk/errors";

/**
 * How long one tool call may sit out Clockify rate limits. The SDK waits out a 429 on a read before it retries: as long
 * as Retry-After or X-RateLimit-Reset says (up to 60 s), else about 1 s, then 2 s. Clockify itself sends no such header,
 * so its 429s cost about 3 s a request and fit; a header that asks for longer would hold an interactive call past what
 * a host waits for (60 s in the MCP SDK). Past this budget the call ends with rate_limited_retry_after and the wait.
 */
export const RATE_LIMIT_WAIT_BUDGET_MS = 10_000;

/** The retries the SDK makes on a 429: reads only. */
const RETRIED_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

interface Budget {
    waitedMs: number;
    /** 429s per URL in this call, for the SDK's backoff when no header names the wait. */
    readonly attempts: Map<string, number>;
    /** Set once the budget is spent: every later request of the call fails with it, unsent. */
    refused?: RateLimitError;
}

const budgets = new AsyncLocalStorage<Budget>();

/** The refusal each stand-in 429 answers for, by its headers, which the SDK keeps as its error's rawResponse.headers. */
const refusals = new WeakMap<object, RateLimitError>();

/** Runs one tool call with its own rate-limit wait budget; a nested call shares the outer one. */
export function withRateLimitBudget<T>(run: () => T): T {
    return budgets.getStore() ? run() : budgets.run({ waitedMs: 0, attempts: new Map() }, run);
}

/**
 * The RateLimitError a refused read ended with, for an error the SDK made of a stand-in 429; any other error as it is.
 * The refusal keeps Clockify's own answer and wait.
 */
export function rateLimitRefusal(err: unknown): unknown {
    const headers = (err as { rawResponse?: { headers?: unknown } } | null)?.rawResponse?.headers;
    return (typeof headers === "object" && headers !== null && refusals.get(headers)) || err;
}

/**
 * A 429 that stands in for the call's refusal of a read. "Retry-After: 0" makes the SDK retry it at once rather than
 * back off: each retry meets the refusal again, unsent, and the read ends without sleeping past the budget.
 */
function refusedRead(refused: RateLimitError): Response {
    const response = new Response(null, { status: 429, headers: { "Retry-After": "0" } });
    refusals.set(response.headers, refused);
    return response;
}

/**
 * Counts what each 429 on a read will make the SDK wait. Once that would pass the call's budget, the 429 ends the
 * call: the read is answered with a stand-in 429 that the SDK retries at once (see {@link refusedRead}), and every
 * later request of the call is refused unsent, a read the same way and a write (which the SDK does not retry) with the
 * RateLimitError. {@link rateLimitRefusal} reads the SDK's error back as that RateLimitError. Outside a tool call, and
 * for writes, responses pass unchanged.
 */
export function rateLimitBudgetFetch(dispatch: typeof fetch): typeof fetch {
    return async (input, init) => {
        const budget = budgets.getStore();
        const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
        const retried = RETRIED_METHODS.has(method);
        if (budget?.refused) {
            if (retried) return refusedRead(budget.refused);
            throw budget.refused;
        }
        const response = await dispatch(input, init);
        if (!budget || response.status !== 429 || !retried) return response;
        // A parallel read was refused while this one was out: it ends too, without its wait.
        if (budget.refused) return refusedRead(budget.refused);
        const url = input instanceof Request ? input.url : String(input);
        const attempt = budget.attempts.get(url) ?? 0;
        budget.attempts.set(url, attempt + 1);
        const rawResponse = {
            headers: response.headers,
            redirected: response.redirected,
            status: response.status,
            statusText: response.statusText,
            type: response.type,
            url: response.url,
        };
        // The SDK's wait: what Retry-After or X-RateLimit-Reset names, else its backoff (1 s, 2 s; 1.2 s, 2.4 s at most).
        const wait = new RateLimitError({ statusCode: 429, rawResponse }).retryAfterMs ?? 1200 * 2 ** attempt;
        if (budget.waitedMs + wait <= RATE_LIMIT_WAIT_BUDGET_MS) {
            budget.waitedMs += wait;
            return response;
        }
        const body: unknown = await response.json().catch(() => undefined);
        budget.refused = new RateLimitError({ statusCode: 429, body, rawResponse });
        return refusedRead(budget.refused);
    };
}
