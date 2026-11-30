import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";

import { expect, it, vi } from "vitest";

import { createClockifyClient, type CreateClockifyClientOptions } from "../create-client.js";
import { RedirectNotAllowedError } from "../internal/redirect-not-allowed-error.js";

const client = (options: Partial<CreateClockifyClientOptions>) =>
    createClockifyClient({ apiKey: "k", maxRetries: 2, ...options } as CreateClockifyClientOptions);

// An adapted node-fetch: the body is a Node stream, which has no cancel().
const adapted = (status: number, headers: Record<string, string> = {}) => {
    const response = new Response(status === 204 ? null : "{}", { status, headers });
    Object.defineProperty(response, "body", { value: Readable.from([]) });
    return response;
};

const policies: Record<string, Partial<CreateClockifyClientOptions>> = {
    "default options": {},
    "a retry policy": { retryPolicy: { maxRetries: 2, initialDelayMs: 1 } },
};

it.each(Object.keys(policies))("a blocked redirect stays terminal when its body has no cancel(), with %s", async (policy) => {
    const fetch = vi.fn(async () => adapted(302, { location: "https://elsewhere.invalid/" }));
    const outcome = await client({ ...policies[policy], fetch }).users.getCurrentUser().catch((error: unknown) => error);
    expect(outcome).toBeInstanceOf(RedirectNotAllowedError);
    expect(fetch).toHaveBeenCalledOnce();
});

it.each(Object.keys(policies))("an applied delete resolves when its body has no cancel(), with %s", async (policy) => {
    const fetch = vi.fn(async () => adapted(200));
    await client({ ...policies[policy], fetch }).expenses.delete({ workspaceId: "w", expenseId: "e" });
    expect(fetch).toHaveBeenCalledOnce();
});

it.each([["a string", "{}"], ["true", true]])("a fetch double whose body is %s still resolves", async (_label, body) => {
    const fetch = vi.fn(async () => ({
        ok: true, status: 200, statusText: "", url: "", redirected: false, type: "basic",
        headers: new Headers({ "content-type": "application/json" }), body,
        text: async () => "{}", json: async () => ({}),
    }) as unknown as Response);
    await client({ fetch }).users.getCurrentUser();
    expect(fetch).toHaveBeenCalledOnce();
    expect((await client({ fetch }).fetch("/v1/user")).status).toBe(200);
});

it("a retry honors Retry-After after a hook has read the body", async () => {
    const times: number[] = [];
    const server = createServer((_request, response) => {
        times.push(performance.now());
        if (times.length === 1) response.writeHead(429, { "retry-after": "3" }).end("slow down");
        else response.writeHead(200, { "content-type": "application/json" }).end("{}");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
        const environment = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        await client({ environment, hooks: { afterResponse: async ({ response }) => { await response.text(); } } })
            .fetch("/v1/user");
        expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(2_900);
    } finally {
        server.closeAllConnections();
        server.close();
    }
}, 10_000);
