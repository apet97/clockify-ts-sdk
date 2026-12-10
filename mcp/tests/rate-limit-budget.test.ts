import { ClockifyApiError } from "@apet97/clockify115-sdk";
import { RateLimitError } from "@apet97/clockify115-sdk/errors";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createContext } from "../src/client.js";
import { RATE_LIMIT_WAIT_BUDGET_MS, rateLimitBudgetFetch, rateLimitRefusal, withRateLimitBudget } from "../src/rate-limit-budget.js";
import { errorResult } from "../src/result.js";

// The fetch under the SDK's retries: it counts what each 429 on a read makes the SDK wait, and ends the tool call
// with the SDK's RateLimitError once that would pass the call's budget.

const limited = (headers: Record<string, string> = {}) => new Response(JSON.stringify({ message: "Too Many Requests" }), { status: 429, headers });
const queue = (...responses: Response[]) => {
    const sent: string[] = [];
    const dispatch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        sent.push(`${init?.method ?? "GET"} ${String(input)}`);
        return responses.shift() ?? new Response("{}", { status: 200 });
    }) as typeof fetch;
    return { sent, fetch: rateLimitBudgetFetch(dispatch) };
};
const URL_A = "https://api.clockify.me/api/v1/user";
/** What the SDK makes of a 429 the budget answered: its error, read as the call's refusal. */
const refusalOf = (response: Response) => rateLimitRefusal(new ClockifyApiError({ statusCode: response.status, rawResponse: response }));

afterEach(() => { vi.useRealTimers(); });

describe("the rate-limit wait budget of one tool call", () => {
    it("lets the SDK back off from Clockify's header-less 429s", async () => {
        const { fetch, sent } = queue(limited(), limited(), limited(), limited());
        const statuses = await withRateLimitBudget(async () => {
            const out: number[] = [];
            for (let index = 0; index < 4; index += 1) out.push((await fetch(index < 2 ? URL_A : `${URL_A}/b`)).status);
            return out;
        });
        // 1.2 s + 2.4 s for each of two requests: 7.2 s, inside the budget.
        expect(statuses).toEqual([429, 429, 429, 429]);
        expect(sent).toHaveLength(4);
    });

    it("ends the call with RateLimitError once header-less 429s across several URLs have used the budget, and sends nothing after it", async () => {
        const { fetch, sent } = queue(...Array.from({ length: 7 }, () => limited()));
        const responses = await withRateLimitBudget(async () => {
            const out: Response[] = [];
            for (const path of ["a", "a", "b", "b", "c", "c", "d"]) out.push(await fetch(`${URL_A}/${path}`));
            return out;
        });
        // a and b back off 1.2 s + 2.4 s each and c 1.2 s: 8.4 s. c's second backoff, 2.4 s more, passes the budget.
        expect(sent).toHaveLength(6);
        const [refused, unsent] = responses.slice(5).map(refusalOf);
        expect(refused).toBeInstanceOf(RateLimitError);
        expect(unsent).toBe(refused);
        for (const response of responses.slice(0, 5)) expect(refusalOf(response)).not.toBeInstanceOf(RateLimitError);
    });

    it("ends the call on a 429 whose advised wait passes the budget, and sends nothing after it", async () => {
        const { fetch, sent } = queue(limited({ "Retry-After": String(RATE_LIMIT_WAIT_BUDGET_MS / 1000 + 20) }));
        await withRateLimitBudget(async () => {
            const response = await fetch(URL_A);
            // The SDK's retries of the request run at once and meet the refusal again, unsent.
            expect(response.status).toBe(429);
            expect(response.headers.get("Retry-After")).toBe("0");
            const refused = refusalOf(response);
            expect(refused).toBeInstanceOf(RateLimitError);
            expect((refused as RateLimitError).retryAfterMs).toBe(RATE_LIMIT_WAIT_BUDGET_MS + 20_000);
            expect(refusalOf(await fetch(`${URL_A}/other`))).toBe(refused);
            // A write is not retried by the SDK: it fails with the refusal, unsent.
            await expect(fetch(URL_A, { method: "POST" })).rejects.toBe(refused);
        });
        expect(sent).toHaveLength(1);
    });

    it("ends a parallel read whose 429 arrives after the refusal with that refusal, without its own wait", async () => {
        let release = () => {};
        const held = new Promise<void>((resolve) => { release = resolve; });
        const sent: string[] = [];
        // Two reads out at once: the first 429 to arrive asks for more than the budget; the later one asks for 1 s, which alone would fit.
        const budgeted = rateLimitBudgetFetch((async (input: Parameters<typeof fetch>[0]) => {
            sent.push(String(input));
            if (String(input) === URL_A) return limited({ "Retry-After": String(RATE_LIMIT_WAIT_BUDGET_MS / 1000 + 20) });
            await held;
            return limited({ "Retry-After": "1" });
        }) as typeof fetch);
        await withRateLimitBudget(async () => {
            const parallel = budgeted(`${URL_A}/b`);
            const refused = refusalOf(await budgeted(URL_A));
            expect(refused).toBeInstanceOf(RateLimitError);
            release();
            const late = await parallel;
            expect(late.headers.get("Retry-After")).toBe("0");
            expect(refusalOf(late)).toBe(refused);
        });
        expect(sent).toHaveLength(2);
    });

    it("gives each call its own budget, and leaves writes and calls outside a tool call alone", async () => {
        const long = { "Retry-After": "30" };
        const { fetch } = queue(limited(long), limited(long), limited(long));
        expect((await fetch(URL_A)).status).toBe(429);
        expect((await withRateLimitBudget(() => fetch(URL_A, { method: "POST" }))).status).toBe(429);
        expect(refusalOf(await withRateLimitBudget(() => fetch(URL_A)))).toBeInstanceOf(RateLimitError);
        expect((await withRateLimitBudget(() => fetch(URL_A))).status).toBe(200);
    });

    it("holds parallel lookups, the SDK's retries and later reads of one call to the budget", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
        const workspaceId = "0".repeat(23) + "1";
        const sent: string[] = [];
        const ctx = createContext({
            apiKey: "test-key",
            workspaceId,
            environment: "http://127.0.0.1:9/api/v1",
            fetch: (async (input: Parameters<typeof fetch>[0]) => {
                const { pathname } = new URL(input instanceof Request ? input.url : String(input));
                sent.push(pathname);
                // The user lookup is asked to wait 10 s, the parallel workspace lookup 30 s.
                return limited({ "Retry-After": pathname.endsWith("/user") ? "10" : "30" });
            }) as typeof fetch,
        });
        const startedAt = Date.now();
        let done = false;
        const call = withRateLimitBudget(async () => {
            const lookups = await Promise.allSettled([ctx.client.users.getCurrentUser(), ctx.client.workspaces.get({ workspaceId })]);
            const later = await ctx.client.users.getCurrentUser().then(() => undefined, (err: unknown) => err);
            return [...lookups.map((lookup) => (lookup.status === "rejected" ? lookup.reason : undefined)), later];
        }).finally(() => { done = true; });
        for (let step = 0; !done && step < 400; step += 1) await vi.advanceTimersByTimeAsync(100);
        const errors = await call;
        // The 10 s the user lookup was allowed, and no backoff after the refusal.
        expect(Date.now() - startedAt).toBeLessThanOrEqual(RATE_LIMIT_WAIT_BUDGET_MS + 500);
        expect(sent).toHaveLength(2);
        for (const err of errors) {
            expect(errorResult("clockify_review_day", err).structuredContent).toMatchObject({
                error: { code: "rate_limited_retry_after" },
                recovery: { retryable: true, retryAfterSeconds: 30 },
            });
        }
    });
});
