import { RateLimitError } from "@apet97/clockify115-sdk/errors";
import { describe, expect, it } from "vitest";

import { RATE_LIMIT_WAIT_BUDGET_MS, rateLimitBudgetFetch, withRateLimitBudget } from "../src/rate-limit-budget.js";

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

    it("ends the call on a 429 whose advised wait passes the budget, and sends nothing after it", async () => {
        const { fetch, sent } = queue(limited({ "Retry-After": String(RATE_LIMIT_WAIT_BUDGET_MS / 1000 + 20) }));
        await withRateLimitBudget(async () => {
            const refused = await fetch(URL_A).catch((err: unknown) => err);
            expect(refused).toBeInstanceOf(RateLimitError);
            expect((refused as RateLimitError).retryAfterMs).toBe(RATE_LIMIT_WAIT_BUDGET_MS + 20_000);
            await expect(fetch(`${URL_A}/other`)).rejects.toBe(refused);
        });
        expect(sent).toHaveLength(1);
    });

    it("gives each call its own budget, and leaves writes and calls outside a tool call alone", async () => {
        const long = { "Retry-After": "30" };
        const { fetch } = queue(limited(long), limited(long), limited(long));
        expect((await fetch(URL_A)).status).toBe(429);
        expect((await withRateLimitBudget(() => fetch(URL_A, { method: "POST" }))).status).toBe(429);
        await expect(withRateLimitBudget(() => fetch(URL_A))).rejects.toBeInstanceOf(RateLimitError);
        expect((await withRateLimitBudget(() => fetch(URL_A))).status).toBe(200);
    });
});
