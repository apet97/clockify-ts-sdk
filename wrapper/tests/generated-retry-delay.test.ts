/**
 * Retry backoff of the GENERATED runtime (`wrapper/src/core/request.ts`,
 * emitted by scripts/sdk-codegen/emitter.mjs).
 *
 * This file used to assert against a hand-copied MIRROR of `retryDelayMs`, so
 * it kept passing whatever the generator emitted (the copy had already
 * drifted). Every test now drives the real generated client on a virtual clock
 * and measures the gap between dispatches.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { ClockifyApiClient, createClockifyClient, getRateLimit, promoteApiError, ClockifyApiError, RateLimitError } from "../index.js";

const NOW_MS = 1_700_000_000_000; // a whole epoch second
const NOW_S = NOW_MS / 1000;
const RETRY_MAX_DELAY_MS = 60_000;

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

/**
 * Answer `failures` retryable responses, then a 200. Returns the virtual-clock
 * gap before each retry, i.e. the delays the runtime actually slept.
 */
async function retryDelays(
    failure: () => Response,
    { failures = 1, random = 0.5 }: { failures?: number; random?: number } = {},
): Promise<number[]> {
    vi.useFakeTimers({ now: NOW_MS });
    vi.spyOn(Math, "random").mockReturnValue(random);
    const dispatchedAt: number[] = [];
    const client = new ClockifyApiClient({
        apiKey: "test-key",
        maxRetries: failures,
        fetch: (async () => {
            dispatchedAt.push(Date.now());
            return dispatchedAt.length <= failures
                ? failure()
                : new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
        }) as typeof fetch,
    });
    const pending = client.users.getCurrentUser();
    await vi.runAllTimersAsync();
    await pending;
    expect(dispatchedAt).toHaveLength(failures + 1);
    return dispatchedAt.slice(1).map((at, index) => at - dispatchedAt[index]!);
}

const rateLimited = (headers: Record<string, string>) => () =>
    new Response("rate limited", { status: 429, headers });

// random=0.5 makes the symmetric jitter multiplier exactly 1, so the first
// exponential backoff is exactly this.
const FIRST_BACKOFF_MS = 1000;

describe("generated retry delay: Retry-After", () => {
    it("waits exactly the delta-seconds the server asked for", async () => {
        expect(await retryDelays(rateLimited({ "Retry-After": "2" }))).toEqual([2000]);
    });

    it("treats Retry-After: 0 as retry-now", async () => {
        expect(await retryDelays(rateLimited({ "Retry-After": "0" }))).toEqual([0]);
    });

    it("caps a huge Retry-After at the max delay", async () => {
        expect(await retryDelays(rateLimited({ "Retry-After": "999999" }))).toEqual([
            RETRY_MAX_DELAY_MS,
        ]);
    });

    it("waits until an HTTP-date in the future", async () => {
        const at = new Date(NOW_MS + 3000).toUTCString();
        expect(await retryDelays(rateLimited({ "Retry-After": at }))).toEqual([3000]);
    });

    it("wins over X-RateLimit-Reset when both are present", async () => {
        expect(
            await retryDelays(
                rateLimited({ "Retry-After": "2", "X-RateLimit-Reset": String(NOW_S + 30) }),
            ),
        ).toEqual([2000]);
    });

    it.each([
        ["a negative delta", "-5"],
        ["an HTTP-date in the past", new Date(NOW_MS - 60_000).toUTCString()],
        ["garbage", "soon"],
    ])("backs off exponentially for %s instead of retrying immediately", async (_label, value) => {
        expect(await retryDelays(rateLimited({ "Retry-After": value }))).toEqual([
            FIRST_BACKOFF_MS,
        ]);
    });
});

describe("generated retry delay: X-RateLimit-Reset (epoch seconds)", () => {
    it("waits until a reset in the future", async () => {
        expect(
            await retryDelays(rateLimited({ "X-RateLimit-Reset": String(NOW_S + 5) })),
        ).toEqual([5000]);
    });

    it("caps a far-future reset at the max delay", async () => {
        expect(
            await retryDelays(rateLimited({ "X-RateLimit-Reset": String(NOW_S + 999_999) })),
        ).toEqual([RETRY_MAX_DELAY_MS]);
    });

    it.each([
        // Regression: each of these was clamped to a 0ms delay, so a
        // rate-limited request was retried immediately with no backoff — a
        // client whose clock runs ahead of the server burned every retry at once.
        ["a reset already in the past", String(NOW_S - 10)],
        ["a reset at exactly the current second", String(NOW_S)],
        ["a delta-seconds style value", "30"],
        ["an overflowing value", "9".repeat(400)],
        ["garbage", "later"],
    ])("backs off exponentially for %s instead of retrying immediately", async (_label, value) => {
        expect(await retryDelays(rateLimited({ "X-RateLimit-Reset": value }))).toEqual([
            FIRST_BACKOFF_MS,
        ]);
    });
});

describe("generated retry delay: exponential fallback", () => {
    const serverError = () => new Response("boom", { status: 503 });

    it("doubles per attempt with a symmetric ±20% jitter", async () => {
        expect(await retryDelays(serverError, { failures: 3, random: 0.5 })).toEqual([
            1000, 2000, 4000,
        ]);
        expect(await retryDelays(serverError, { failures: 3, random: 0 })).toEqual([
            800, 1600, 3200,
        ]);
        expect(await retryDelays(serverError, { failures: 3, random: 1 })).toEqual([
            1200, 2400, 4800,
        ]);
    });

    it("caps both the exponential base and the jittered result at the max delay", async () => {
        // attempt 6 → 64s base, capped to 60s; +20% jitter must not exceed the cap.
        const delays = await retryDelays(serverError, { failures: 7, random: 1 });
        expect(delays).toEqual([1200, 2400, 4800, 9600, 19_200, 38_400, RETRY_MAX_DELAY_MS]);
    });
});

describe.each(["generated", "composed"] as const)("the %s scheduler and the public error agree", (layer) => {
    /** The delay the scheduler slept, beside what the classifier and the snapshot report. */
    async function readings(headers: Record<string, string>) {
        vi.useFakeTimers({ now: NOW_MS });
        vi.spyOn(Math, "random").mockReturnValue(0.5);
        const response = new Response(null, { status: 429, headers });
        const advisory = promoteApiError(new ClockifyApiError({ statusCode: 429, rawResponse: response }));
        expect(advisory).toBeInstanceOf(RateLimitError);
        const attempts: number[] = [];
        const client = createClockifyClient({
            apiKey: crypto.randomUUID(),
            ...(layer === "composed" ? { retryPolicy: { jitter: 0 } } : {}),
            fetch: async () => {
                attempts.push(Date.now());
                return attempts.length === 1 ? response : Response.json({});
            },
        });
        const pending = client.users.getCurrentUser();
        await vi.runAllTimersAsync();
        await pending;
        expect(attempts).toHaveLength(2);
        return {
            slept: attempts[1]! - attempts[0]!,
            advised: (advisory as RateLimitError).retryAfterMs,
            resetAt: (advisory as RateLimitError).rateLimitResetAt?.getTime(),
            snapshot: getRateLimit(response.headers).resetAt?.getTime(),
        };
    }

    it.each(["Retry-After", "X-RateLimit-Reset"])("on an ISO date in %s", async (header) => {
        const { slept, advised } = await readings({ [header]: new Date(NOW_MS + 4000).toISOString() });
        expect([slept, advised]).toEqual([4000, 4000]);
    });

    it.each([
        ["epoch seconds", String(NOW_S + 4), 4000],
        ["signed epoch seconds", `+${NOW_S + 4}`, 4000],
        ["decimal epoch seconds, truncated", `${NOW_S + 4}.9`, 4000],
        ["an ISO date", new Date(NOW_MS + 4000).toISOString(), 4000],
        ["an HTTP date", new Date(NOW_MS + 4000).toUTCString(), 4000],
    ])("on a reset sent as %s", async (_label, value, wait) => {
        expect(await readings({ "X-RateLimit-Reset": value })).toEqual({
            slept: wait, advised: wait, resetAt: NOW_MS + wait, snapshot: NOW_MS + wait,
        });
    });

    it.each([
        ["a number with a suffix", `${NOW_S + 4}abc`],
        ["a duplicated header", `${NOW_S + 4}, ${NOW_S + 5}`],
        ["a word", "later"],
    ])("on ignoring a reset sent as %s", async (_label, value) => {
        const { slept, ...reported } = await readings({ "X-RateLimit-Reset": value });
        expect(slept).toBe(layer === "generated" ? FIRST_BACKOFF_MS : 1000);
        expect(reported).toEqual({ advised: undefined, resetAt: undefined, snapshot: undefined });
    });
});
