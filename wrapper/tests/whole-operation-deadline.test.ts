import { describe, expect, it, vi } from "vitest";

import { createClockifyClient } from "../create-client.js";

// timeoutInSeconds starts when the request is sent. Suppliers of headers, credentials and the base URL run before it
// and are bounded only by the caller's abort signal; README "Whole-operation deadlines" shows the pattern below.
const slowHeader = (ms: number) => async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    return "value";
};

function client(headerDelayMs: number) {
    const fetch = vi.fn(async () => new Response("[]", { status: 200, headers: { "content-type": "application/json" } }));
    return createClockifyClient({ apiKey: "key", fetch, headers: { "X-Slow": slowHeader(headerDelayMs) } });
}

describe("a whole-operation deadline", () => {
    it("is not what timeoutInSeconds gives: a slow supplier runs before its clock starts", async () => {
        const started = Date.now();
        await client(300).tags.list({ workspaceId: "w" }, { timeoutInSeconds: 0.05 });
        expect(Date.now() - started).toBeGreaterThanOrEqual(250);
    });

    it("is what AbortSignal.timeout gives, from the call to the parsed result", async () => {
        const started = Date.now();
        await expect(client(1_000).tags.list({ workspaceId: "w" }, { abortSignal: AbortSignal.timeout(50) })).rejects.toMatchObject({
            name: "TimeoutError",
        });
        expect(Date.now() - started).toBeLessThan(800);
    });

    it("combines with the caller's own signal", async () => {
        const caller = new AbortController();
        const deadline = AbortSignal.any([caller.signal, AbortSignal.timeout(5_000)]);
        const call = client(1_000).tags.list({ workspaceId: "w" }, { abortSignal: deadline });
        caller.abort(new Error("user cancelled"));
        await expect(call).rejects.toThrow("user cancelled");
    });
});
