import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { composedFetch, type FetchMetric, type RequestContext, type RetryContext } from "../composed-fetch.js";
import { createClockifyClient, type CreateClockifyClientOptions } from "../create-client.js";
import { ClockifyApiTimeoutError } from "../src/errors/index.js";

const busy = () => new Response(null, { status: 503 });
const good = () => Response.json([]);
const lost = () => { throw new TypeError("fetch failed"); };

beforeEach(() => {
    vi.useFakeTimers();
});

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

async function run(replies: (() => Response)[], options: Partial<CreateClockifyClientOptions> = {}) {
    const requests: RequestContext[] = [];
    const retries: RetryContext[] = [];
    const metrics: FetchMetric[] = [];
    const wire: (string | null)[] = [];
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        wire.push(new Request(input, init).headers.get("x-request-id"));
        return replies[fetch.mock.calls.length - 1]!();
    });
    const client = createClockifyClient({
        apiKey: "k", fetch,
        hooks: {
            beforeRequest: (ctx) => { requests.push(ctx); },
            onRetry: (ctx) => { retries.push(ctx); },
            onMetric: (metric) => { metrics.push(metric); },
        },
        ...options,
    } as CreateClockifyClientOptions);
    const started = Date.now();
    const call = client.tags.list({ workspaceId: "w" }).then((value) => ({ value }), (error: unknown) => ({ error }));
    await vi.runAllTimersAsync();
    return { outcome: await call, requests, retries, metrics, wire, waited: Date.now() - started };
}

const layers: [string, Partial<CreateClockifyClientOptions>][] = [
    ["the default options", {}],
    ["a retry policy", { retryPolicy: { maxRetries: 2, initialDelayMs: 500 } }],
];

describe.each(layers)("a repeated call with %s", (_label, options) => {
    it.each([
        ["a 503", busy, "503"],
        ["a lost connection", lost, "network_error"],
    ] as const)("reports %s once to onRetry, as the same request", async (_reply, first, reason) => {
        const { outcome, requests, retries, metrics, wire } = await run([first, good], options);

        expect(outcome).toEqual({ value: [] });
        expect(requests.map((ctx) => ctx.attempt)).toEqual([0, 1]);
        expect(retries).toMatchObject([{ attempt: 0, nextAttempt: 1, method: "GET", requestId: requests[0]!.requestId }]);
        expect(retries[0]!.cause).toEqual(first === busy ? { response: expect.any(Response) } : { error: expect.any(Error) });
        expect(new Set(wire)).toEqual(new Set([requests[0]!.requestId]));
        expect(metrics.filter(({ name }) => name === "retry.count")).toEqual([
            { name: "retry.count", value: 1, attributes: { method: "GET", reason } },
        ]);
    });
});

it("waits as long as onRetry says, and reports no retry after the last attempt", async () => {
    const { outcome, retries, waited, wire } = await run([busy, busy, busy]);

    expect(outcome).toMatchObject({ error: { statusCode: 503 } });
    expect(wire).toHaveLength(3);
    expect(retries.map((ctx) => ctx.nextAttempt)).toEqual([1, 2]);
    expect(waited).toBeCloseTo(retries.reduce((sum, ctx) => sum + ctx.delayMs, 0), -1);
});

it("prints one line for the retry with debug", async () => {
    const debug = vi.spyOn(console, "debug").mockImplementation(() => undefined);
    await run([busy, good], { hooks: {}, debug: true });

    expect(debug).toHaveBeenCalledTimes(5);
    expect(debug.mock.calls.flat().filter((line) => /retry/i.test(String(line)))).toHaveLength(1);
});

it("goes on when onRetry throws", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { outcome, wire } = await run([busy, good], { hooks: { onRetry: () => { throw new Error("hook"); } } });

    expect(outcome).toEqual({ value: [] });
    expect(wire).toHaveLength(2);
});

it("reports the retries of a raw client.fetch too", async () => {
    const onRetry = vi.fn();
    const replies = [busy, good];
    const client = createClockifyClient({ apiKey: "k", hooks: { onRetry }, fetch: async () => replies.shift()!() });
    const answer = client.fetch("/user");
    await vi.runAllTimersAsync();

    expect((await answer).status).toBe(200);
    expect(onRetry).toHaveBeenCalledTimes(1);
});

it.each(layers)("reports the repeat of an attempt that timed out, with %s", async (_label, options) => {
    const onRetry = vi.fn();
    const attempts: number[] = [];
    let sent = 0;
    const client = createClockifyClient({
        apiKey: "k", timeoutInSeconds: 1, ...options,
        hooks: { onRetry, beforeRequest: (ctx) => { attempts.push(ctx.attempt); } },
        fetch: (input) => sent++ > 0 ? Promise.resolve(good()) : new Promise((_resolve, reject) => {
            const { signal } = input as Request;
            signal.addEventListener("abort", () => reject(signal.reason as Error));
        }),
    } as CreateClockifyClientOptions);
    const call = client.tags.list({ workspaceId: "w" });
    await vi.runAllTimersAsync();

    expect(await call).toEqual([]);
    expect(attempts).toEqual([0, 1]);
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onRetry).toHaveBeenCalledWith(expect.objectContaining({ attempt: 0, nextAttempt: 1, cause: { error: expect.any(ClockifyApiTimeoutError) } }));
});

it("reports to the hooks of each composed fetch, once", async () => {
    const outer = vi.fn();
    const inner = vi.fn();
    const replies = [busy, busy, good];
    const fetch = composedFetch({ hooks: { onRetry: inner }, fetch: async () => replies.shift()!() });
    const call = createClockifyClient({ apiKey: "k", hooks: { onRetry: outer }, fetch }).tags.list({ workspaceId: "w" });
    await vi.runAllTimersAsync();

    expect(await call).toEqual([]);
    for (const hook of [outer, inner]) expect(hook.mock.calls.map(([ctx]) => (ctx as RetryContext).nextAttempt)).toEqual([1, 2]);
});

it("ends the wait of a stuck onRetry when the caller stops the call", async () => {
    const abort = new AbortController();
    const client = createClockifyClient({ apiKey: "k", hooks: { onRetry: () => new Promise<void>(() => undefined) }, fetch: async () => busy() });
    const call = client.tags.list({ workspaceId: "w" }, { abortSignal: abort.signal }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(100);
    abort.abort(new Error("stop"));

    expect(await call).toMatchObject({ message: "stop" });
});
