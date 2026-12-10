import { readFileSync } from "node:fs";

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

    it("is what the README example gives", async () => {
        // The README's code, run as written against a slow supplier; only its 10 s deadline is shortened.
        const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
        const section = readme.slice(readme.indexOf("### Whole-operation deadlines"));
        const code = /```typescript\n([\s\S]*?)```/.exec(section)?.[1] ?? "";
        expect(code).toMatch(/abortSignal: deadline/);
        const requested: number[] = [];
        const signals = { any: (list: AbortSignal[]) => AbortSignal.any(list), timeout: (ms: number) => (requested.push(ms), AbortSignal.timeout(50)) };
        const slowClient = client(1_000);
        const slow = { projects: { list: (...args: Parameters<typeof slowClient.tags.list>) => slowClient.tags.list(...args) } };
        // eslint-disable-next-line @typescript-eslint/no-implied-eval -- runs the README's own code, as written
        const run = new Function("client", "callerSignal", "AbortSignal", `return (async () => { ${code} })();`) as (...args: unknown[]) => Promise<void>;
        const started = Date.now();
        await expect(run(slow, new AbortController().signal, signals)).rejects.toMatchObject({ name: "TimeoutError" });
        expect(Date.now() - started).toBeLessThan(800);
        expect(requested).toEqual([10_000]);
    });

    it("combines with the caller's own signal", async () => {
        const caller = new AbortController();
        const deadline = AbortSignal.any([caller.signal, AbortSignal.timeout(5_000)]);
        const call = client(1_000).tags.list({ workspaceId: "w" }, { abortSignal: deadline });
        caller.abort(new Error("user cancelled"));
        await expect(call).rejects.toThrow("user cancelled");
    });
});
