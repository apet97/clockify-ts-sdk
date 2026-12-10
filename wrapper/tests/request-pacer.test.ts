import { afterEach, describe, expect, it, vi } from "vitest";

import { createClockifyClient, createRequestPacer } from "../index.js";

const URL_A = "https://api.clockify.me/api/v1/user";

afterEach(() => {
    vi.useRealTimers();
});

/** A fetch that records when each request reached it and answers from the given replies, then 200. */
function upstream(starts: number[], replies: Array<() => Response> = [], latencyMs = 0): typeof fetch {
    return (async () => {
        starts.push(Date.now());
        const reply = replies.shift() ?? (() => Response.json({ id: "u" }));
        if (latencyMs > 0) await new Promise((resolve) => setTimeout(resolve, latencyMs));
        return reply();
    }) as typeof fetch;
}

const gaps = (times: number[]): number[] => times.slice(1).map((at, index) => at - times[index]!);

describe("createRequestPacer", () => {
    it("starts at most the rate in any one-second window, evenly spaced, without losing throughput", async () => {
        vi.useFakeTimers({ now: 0 });
        const starts: number[] = [];
        const pacer = createRequestPacer({ requestsPerSecond: 10, fetch: upstream(starts) });

        const calls = Array.from({ length: 35 }, () => pacer.fetch(URL_A));
        await vi.advanceTimersByTimeAsync(5000);
        await Promise.all(calls);

        expect(starts).toHaveLength(35);
        for (const start of starts) {
            expect(starts.filter((t) => t >= start && t < start + 1000).length).toBeLessThanOrEqual(11);
        }
        for (const gap of gaps(starts)) expect(gap).toBeGreaterThanOrEqual(100);
        expect(starts.at(-1)).toBeLessThanOrEqual(3400);
    });

    it("spaces requests from every client that shares it", async () => {
        vi.useFakeTimers({ now: 0 });
        const starts: number[] = [];
        const pacer = createRequestPacer({ requestsPerSecond: 5, fetch: upstream(starts) });
        const first = createClockifyClient({ apiKey: "test-key", fetch: pacer.fetch });
        const second = createClockifyClient({ apiKey: "test-key", fetch: pacer.fetch });

        const calls = [first, second, first, second, first, second].map((client) => client.users.getCurrentUser());
        await vi.advanceTimersByTimeAsync(2000);
        await Promise.all(calls);

        expect(starts).toHaveLength(6);
        for (const gap of gaps(starts)) expect(gap).toBeGreaterThanOrEqual(200);
    });

    it("does not bank idle time into a burst", async () => {
        vi.useFakeTimers({ now: 0 });
        const starts: number[] = [];
        const pacer = createRequestPacer({ requestsPerSecond: 10, fetch: upstream(starts) });

        await pacer.fetch(URL_A);
        await vi.advanceTimersByTimeAsync(5000);
        const calls = [pacer.fetch(URL_A), pacer.fetch(URL_A), pacer.fetch(URL_A)];
        await vi.advanceTimersByTimeAsync(1000);
        await Promise.all(calls);

        expect(starts).toEqual([0, 5000, 5100, 5200]);
    });

    it("rejects a waiting request with its signal's reason at once and gives its slot to the next one", async () => {
        vi.useFakeTimers({ now: 0 });
        const starts: number[] = [];
        const pacer = createRequestPacer({ requestsPerSecond: 10, fetch: upstream(starts) });
        const controller = new AbortController();
        const reason = new Error("caller stopped");

        const first = pacer.fetch(URL_A);
        const aborted = pacer.fetch(URL_A, { signal: controller.signal });
        const abortedBefore = expect(pacer.fetch(URL_A, { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
        const next = pacer.fetch(URL_A);
        await vi.advanceTimersByTimeAsync(10);
        controller.abort(reason);

        await expect(aborted).rejects.toBe(reason);
        await abortedBefore;
        expect(Date.now()).toBe(10);
        await vi.advanceTimersByTimeAsync(1000);
        await Promise.all([first, next]);
        expect(starts).toEqual([0, 100]);
        expect(pacer.stats()).toMatchObject({ started: 2, waiting: 0 });
    });

    it("honours the signal of a Request passed as the input", async () => {
        vi.useFakeTimers({ now: 0 });
        const starts: number[] = [];
        const pacer = createRequestPacer({ requestsPerSecond: 10, fetch: upstream(starts) });
        const controller = new AbortController();

        const first = pacer.fetch(URL_A);
        const waiting = pacer.fetch(new Request(URL_A, { signal: controller.signal }));
        controller.abort(new Error("stop"));

        await expect(waiting).rejects.toThrow("stop");
        await first;
        await vi.advanceTimersByTimeAsync(1000);
        expect(starts).toEqual([0]);
    });

    it("halves its rate for the cooldown after a 429, restores it after, and hands the 429 back unretried", async () => {
        vi.useFakeTimers({ now: 0 });
        const starts: number[] = [];
        const pacer = createRequestPacer({
            requestsPerSecond: 10,
            cooldownMs: 1000,
            fetch: upstream(starts, [() => new Response("rate limited", { status: 429 })]),
        });

        const refused = await pacer.fetch(URL_A);
        expect(refused.status).toBe(429);
        expect(pacer.stats()).toMatchObject({ rateLimited: 1, requestsPerSecond: 5 });

        const calls = Array.from({ length: 8 }, () => pacer.fetch(URL_A));
        await vi.advanceTimersByTimeAsync(3000);
        await Promise.all(calls);

        expect(starts).toEqual([0, 200, 400, 600, 800, 1000, 1100, 1200, 1300]);
        expect(pacer.stats()).toMatchObject({ started: 9, rateLimited: 1, requestsPerSecond: 10 });
    });

    it.each([
        ["the generated retries", {}],
        ["a retryPolicy", { retryPolicy: { jitter: 0 } }],
    ])("paces %s, the waits included", async (_label, retryOptions) => {
        vi.useFakeTimers({ now: 0 });
        const starts: number[] = [];
        const waits: number[] = [];
        const pacer = createRequestPacer({
            requestsPerSecond: 10,
            fetch: upstream(starts, [() => new Response("rate limited", { status: 429, headers: { "Retry-After": "0" } })]),
            onWait: ({ waitedMs }) => waits.push(waitedMs),
        });
        const client = createClockifyClient({ apiKey: "test-key", fetch: pacer.fetch, ...retryOptions });

        const pending = client.users.getCurrentUser();
        await vi.runAllTimersAsync();
        await pending;

        expect(starts).toEqual([0, 200]);
        expect(waits).toEqual([0, 200]);
    });

    it("reports the local wait apart from the upstream time", async () => {
        vi.useFakeTimers({ now: 0 });
        const starts: number[] = [];
        const waits: number[] = [];
        const pacer = createRequestPacer({
            requestsPerSecond: 10,
            fetch: upstream(starts, [], 50),
            onWait: ({ waitedMs }) => waits.push(waitedMs),
        });

        const finished: number[] = [];
        const calls = [0, 1, 2].map(() => pacer.fetch(URL_A).then(() => finished.push(Date.now())));
        await vi.advanceTimersByTimeAsync(1000);
        await Promise.all(calls);

        expect(waits).toEqual([0, 100, 200]);
        expect(finished).toEqual([50, 150, 250]);
        expect(pacer.stats()).toMatchObject({ started: 3, waitedMs: 300, maxWaitMs: 200, waiting: 0 });
    });

    it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])("refuses requestsPerSecond %s", (requestsPerSecond) => {
        expect(() => createRequestPacer({ requestsPerSecond })).toThrow(RangeError);
    });

    it("refuses a negative cooldown", () => {
        expect(() => createRequestPacer({ requestsPerSecond: 1, cooldownMs: -1 })).toThrow(RangeError);
    });
});
