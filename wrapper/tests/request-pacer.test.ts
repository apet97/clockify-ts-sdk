import { afterEach, describe, expect, it, vi } from "vitest";

import { ClockifyApiTimeoutError, classifyWriteOutcome, createClockifyClient, createRequestPacer } from "../index.js";

const URL_A = "https://api.clockify.me/api/v1/user";

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

function upstream(starts: number[], replies: Array<() => Response> = [], latencyMs = 0): typeof fetch {
    return (async () => {
        starts.push(performance.now());
        const reply = replies.shift() ?? (() => Response.json({ id: "u" }));
        if (latencyMs > 0) await new Promise((resolve) => setTimeout(resolve, latencyMs));
        return reply();
    }) as typeof fetch;
}

const gaps = (times: number[]): number[] => times.slice(1).map((at, index) => at - times[index]!);

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

function manualClock(): { runNext(lateMs?: number): Promise<boolean>; pass(ms: number): void } {
    let now = 0;
    let ids = 0;
    const timers = new Map<number, { at: number; run: () => void }>();
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms = 0) => {
        timers.set(++ids, { at: now + ms, run });
        return ids;
    }) as unknown as typeof setTimeout);
    vi.spyOn(globalThis, "clearTimeout").mockImplementation(((id: number) => {
        timers.delete(id);
    }) as unknown as typeof clearTimeout);
    return {
        pass(ms) {
            now += ms;
        },
        async runNext(lateMs = 0) {
            const [id, timer] = [...timers].sort(([, a], [, b]) => a.at - b.at)[0] ?? [];
            if (id === undefined || timer === undefined) return false;
            timers.delete(id);
            now = Math.max(now, timer.at + lateMs);
            timer.run();
            await settle();
            return true;
        },
    };
}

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

    it.each([["back", -3_600_000], ["forward", 3_600_000]])("keeps its rate when the clock of the computer is set %s by an hour", async (_, shift) => {
        vi.useFakeTimers({ now: 10_000_000 });
        const starts: number[] = [];
        const pacer = createRequestPacer({ requestsPerSecond: 10, fetch: upstream(starts, [() => new Response(null, { status: 429 })]) });
        await pacer.fetch(URL_A);
        const calls = [pacer.fetch(URL_A), pacer.fetch(URL_A)];
        vi.setSystemTime(Date.now() + shift);
        await vi.advanceTimersByTimeAsync(1000);
        await Promise.all(calls);
        // Half of the rate, because the first answer was a 429.
        expect(gaps(starts)).toEqual([200, 200]);
        expect(pacer.stats()).toMatchObject({ waiting: 0, requestsPerSecond: 5 });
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

    it("keeps a full interval between the actual starts when its timer runs late", async () => {
        const clock = manualClock();
        const starts: number[] = [];
        const pacer = createRequestPacer({ requestsPerSecond: 10, fetch: upstream(starts) });

        const calls = [pacer.fetch(URL_A), pacer.fetch(URL_A), pacer.fetch(URL_A)];
        await settle();
        await clock.runNext(99);
        while (await clock.runNext()) continue;
        await Promise.all(calls);

        expect(starts).toEqual([0, 199, 299]);
    });

    it("keeps a full interval between the upstream calls when a busy turn follows the first one's slot", async () => {
        const clock = manualClock();
        const starts: number[] = [];
        const pacer = createRequestPacer({ requestsPerSecond: 10, fetch: upstream(starts) });

        const first = pacer.fetch(URL_A);
        clock.pass(150);
        const second = pacer.fetch(URL_A);
        await settle();
        while (await clock.runNext()) continue;
        await Promise.all([first, second]);

        expect(starts).toHaveLength(2);
        for (const gap of gaps(starts)) expect(gap).toBeGreaterThanOrEqual(100);
    });

    it("keeps a full interval between the upstream calls when an onWait callback runs long", async () => {
        const clock = manualClock();
        const starts: number[] = [];
        let waits = 0;
        const pacer = createRequestPacer({
            requestsPerSecond: 10,
            fetch: upstream(starts),
            onWait: () => {
                if (waits++ === 0) clock.pass(150);
            },
        });

        const calls = [pacer.fetch(URL_A), pacer.fetch(URL_A)];
        await settle();
        while (await clock.runNext()) continue;
        await Promise.all(calls);

        expect(starts).toHaveLength(2);
        for (const gap of gaps(starts)) expect(gap).toBeGreaterThanOrEqual(100);
    });

    it("queues requests made synchronously by onWait behind the current start", async () => {
        const clock = manualClock();
        const starts: number[] = [];
        const nested: Promise<Response>[] = [];
        const pacer = createRequestPacer({
            requestsPerSecond: 10,
            fetch: upstream(starts),
            onWait: ({ waitedMs }) => {
                if (waitedMs === 0) {
                    clock.pass(150);
                    nested.push(pacer.fetch(URL_A));
                }
            },
        });
        const first = pacer.fetch(URL_A);
        const last = pacer.fetch(URL_A);
        expect(starts).toEqual([150]);
        expect(pacer.stats().waiting).toBe(2);
        await clock.runNext();
        await clock.runNext();
        await Promise.all([first, last, ...nested]);
        expect(starts).toEqual([150, 250, 350]);
    });

    it("defers a reentrant request after onWait throws", async () => {
        const clock = manualClock();
        const starts: number[] = [];
        const reason = new Error("onWait");
        const nested: Promise<Response>[] = [];
        const pacer = createRequestPacer({
            requestsPerSecond: 10, fetch: upstream(starts),
            onWait() {
                if (!nested.length) {
                    nested.push(pacer.fetch(URL_A));
                    throw reason;
                }
            },
        });
        await expect(pacer.fetch(URL_A)).rejects.toBe(reason);
        expect(starts).toEqual([]);
        expect(pacer.stats().waiting).toBe(1);
        await clock.runNext();
        await Promise.all(nested);
        expect(starts).toEqual([0]);
    });

    it("aborts during onWait before counting or sending a request", async () => {
        const controller = new AbortController();
        const starts: number[] = [];
        const pacer = createRequestPacer({
            requestsPerSecond: 10, fetch: upstream(starts), onWait() { controller.abort("stopped"); },
        });
        await expect(pacer.fetch(URL_A, { signal: controller.signal })).rejects.toBe("stopped");
        expect(pacer.stats()).toMatchObject({ started: 0, waiting: 0 });
        expect(starts).toEqual([]);
    });

    it("rejects a full queue without disturbing the waiting requests", async () => {
        vi.useFakeTimers({ now: 0 });
        const capacity = 5_000;
        const starts: number[] = [];
        const pacer = createRequestPacer({ requestsPerSecond: 10, fetch: upstream(starts) });
        await pacer.fetch(URL_A);
        const controllers = Array.from({ length: capacity }, () => new AbortController());
        const pending = Promise.allSettled(controllers.map(({ signal }) => pacer.fetch(URL_A, { signal })));
        await expect(pacer.fetch(URL_A)).rejects.toThrow("Pacer queue full");
        expect(pacer.stats().waiting).toBe(capacity);
        for (const controller of controllers) controller.abort();
        await pending;
        expect(pacer.stats().waiting).toBe(0);
        expect(starts).toEqual([0]);
    });

    it("rejects a throwing onWait with its original reason and releases the unused slot", async () => {
        vi.useFakeTimers({ now: 0 });
        const starts: number[] = [];
        const reason = new Error("failed hook");
        const pacer = createRequestPacer({
            requestsPerSecond: 10, fetch: upstream(starts),
            onWait: vi.fn().mockImplementationOnce(() => { throw reason; }),
        });
        await expect(pacer.fetch(URL_A)).rejects.toBe(reason);
        await pacer.fetch(URL_A);
        expect(starts).toEqual([0]);
        expect(pacer.stats().started).toBe(1);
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

    it("sends a waiting request as soon as a cooldown shorter than one interval has ended", async () => {
        const clock = manualClock();
        const starts: number[] = [];
        const pacer = createRequestPacer({
            requestsPerSecond: 10,
            cooldownMs: 25,
            fetch: upstream(starts, [() => new Response("rate limited", { status: 429 })]),
        });

        await pacer.fetch(URL_A);
        const next = pacer.fetch(URL_A);
        while (await clock.runNext()) continue;
        await next;

        expect(starts).toEqual([0, 100]);
        expect(pacer.stats().requestsPerSecond).toBe(10);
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

    describe("a write whose timeout ran out while it waited", () => {
        const created = () => Response.json({ id: "t" }, { status: 201 });
        const run = async (options: Record<string, unknown>, replies: Array<() => Response>, latencyMs = 0) => {
            vi.useFakeTimers({ now: 0 });
            const starts: number[] = [];
            const pacer = createRequestPacer({ requestsPerSecond: 1, fetch: upstream(starts, replies, latencyMs) });
            const client = createClockifyClient({ apiKey: "test-key", fetch: pacer.fetch, timeoutInSeconds: 0.5, ...options });
            const first = client.tags.create({ workspaceId: "w", name: "first" }).catch((error: unknown) => error);
            const second = client.tags.update({ workspaceId: "w", tagId: "t", name: "second" }).catch((error: unknown) => error);
            await vi.advanceTimersByTimeAsync(5_000);
            return { starts, first: await first, second: await second, stats: pacer.stats() };
        };

        it("reads as definitely failed when the pacer never sent it", async () => {
            const { starts, second, stats } = await run({ maxRetries: 0 }, [created]);

            expect(starts).toEqual([0]);
            expect(stats).toMatchObject({ started: 1, waiting: 0 });
            expect(second).toBeInstanceOf(ClockifyApiTimeoutError);
            expect(classifyWriteOutcome(second)).toBe("definitely-failed");
        });

        it("stays possibly committed once it was sent", async () => {
            const { starts, first } = await run({ maxRetries: 0 }, [created], 2_000);

            expect(starts[0]).toBe(0);
            expect(first).toBeInstanceOf(ClockifyApiTimeoutError);
            expect(classifyWriteOutcome(first)).toBe("possibly-committed");
        });

        it("stops the update after one 503 even with mutation retries enabled", async () => {
            vi.useFakeTimers({ now: 0 });
            const starts: number[] = [];
            const unavailable = () => new Response("unavailable", { status: 503, headers: { "Retry-After": "0" } });
            const pacer = createRequestPacer({ requestsPerSecond: 1, fetch: upstream(starts, [created, unavailable, created]) });
            const client = createClockifyClient({
                apiKey: "test-key", fetch: pacer.fetch, timeoutInSeconds: 1.2, maxRetries: 1, retryMutationMethods: true,
            });

            const calls = [
                client.tags.create({ workspaceId: "w", name: "first" }),
                // updateTaskCostRate has no evidence that a repeat is harmless, so the 503 ends it.
                client.tasks.updateCostRate({ workspaceId: "w", projectId: "p", taskId: "t", amount: 1 }).catch((error: unknown) => error),
                client.tags.create({ workspaceId: "w", name: "third" }, { timeoutInSeconds: 10 }),
            ];
            await vi.advanceTimersByTimeAsync(5_000);
            const [, update] = await Promise.all(calls);

            expect(starts).toEqual([0, 1000, 2000]);
            expect(update).toMatchObject({ statusCode: 503 });
            expect(classifyWriteOutcome(update)).toBe("possibly-committed");
        });

        it("stays possibly committed with a retryPolicy, whose loop sends the pacer a copy of each attempt", async () => {
            const { starts, second } = await run({ retryPolicy: { maxRetries: 0 } }, [created]);

            expect(starts).toEqual([0]);
            expect(second).toBeInstanceOf(ClockifyApiTimeoutError);
            expect(classifyWriteOutcome(second)).toBe("possibly-committed");
        });
    });

    it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])("refuses requestsPerSecond %s", (requestsPerSecond) => {
        expect(() => createRequestPacer({ requestsPerSecond })).toThrow(RangeError);
    });

    it("refuses a negative cooldown", () => {
        expect(() => createRequestPacer({ requestsPerSecond: 1, cooldownMs: -1 })).toThrow(RangeError);
    });
});
