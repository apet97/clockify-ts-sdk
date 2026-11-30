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

import { ClockifyApiClient, createClockifyClient, promoteApiError, ClockifyApiError, RateLimitError } from "../index.js";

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

it.each(["generated", "composed"])("schedules an ISO Retry-After like the public error (%s)", async (layer) => {
    vi.useFakeTimers({ now: NOW_MS });
    const headers = { "Retry-After": new Date(NOW_MS + 4000).toISOString() };
    const response = new Response(null, { status: 429, headers });
    const advisory = promoteApiError(new ClockifyApiError({ statusCode: 429, rawResponse: response }));
    expect(advisory).toBeInstanceOf(RateLimitError);
    const attempts: number[] = [];
    const client = createClockifyClient({
        apiKey: crypto.randomUUID(),
        ...(layer === "composed" ? { retryPolicy: { jitter: 0 } } : {}),
        fetch: async () => {
            attempts.push(Date.now() - NOW_MS);
            return attempts.length === 1 ? response : Response.json({});
        },
    });
    const pending = client.users.getCurrentUser();
    await vi.runAllTimersAsync();
    await pending;
    expect(attempts).toEqual([0, (advisory as RateLimitError).retryAfterMs]);
});
