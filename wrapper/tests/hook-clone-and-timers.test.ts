import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { composedFetch } from "../composed-fetch.js";
import { createClockifyClient, type CreateClockifyClientOptions } from "../create-client.js";

let hits = 0;
let failures = 1;
const server = createServer((_request, response) => {
    hits += 1;
    // Never ended by the first branch's reader alone: cancelling it waits for the clone.
    if (hits <= failures) response.writeHead(503, { "retry-after": "0" }).write("partial");
    else response.writeHead(200, { "content-type": "application/json" }).end("{}");
});
let environment = "";
beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    environment = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
beforeEach(() => { hits = 0; failures = 1; });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
afterAll(() => {
    server.closeAllConnections();
    server.close();
});

const client = (options: Partial<CreateClockifyClientOptions>) =>
    createClockifyClient({ apiKey: "k", environment, ...options } as CreateClockifyClientOptions);
const policy = { maxRetries: 1, initialDelayMs: 1 };
const keep = () => {
    const kept: Response[] = [];
    return { kept, hooks: { afterResponse: ({ response }: { response: Response }) => { kept.push(response.clone()); } } };
};
const retries: Record<string, (hooks: object) => Promise<unknown>> = {
    "client.fetch()": (hooks) => client({ hooks }).fetch("/v1/user"),
    "a typed call": (hooks) => client({ hooks }).users.getCurrentUser(),
    "a timed typed call": (hooks) => client({ hooks, timeoutInSeconds: 30 }).users.getCurrentUser(),
    "a typed call with a retry policy": (hooks) => client({ hooks, retryPolicy: policy }).users.getCurrentUser(),
    "composedFetch()": (hooks) => composedFetch({ hooks, retryPolicy: policy })(`${environment}/v1/user`),
};

it.each(Object.keys(retries))("%s retries while a hook keeps an unread clone", async (path) => {
    const { kept, hooks } = keep();
    await retries[path]!(hooks);
    expect(hits).toBe(2);
    expect(kept).toHaveLength(2);
    // The clone is still readable after the retry.
    const reader = kept[0]!.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("partial");
    await reader.cancel();
});

it("a retry hook can read the clone an earlier hook kept", async () => {
    const { kept, hooks } = keep();
    let text = "";
    await composedFetch({
        retryPolicy: policy,
        hooks: { ...hooks, onRetry: async () => {
            const reader = kept[0]!.body!.getReader();
            text = new TextDecoder().decode((await reader.read()).value);
            await reader.cancel();
        } },
    })(`${environment}/v1/user`);
    expect(text).toBe("partial");
});

it.each(["default options", "a timeout", "a retry policy"])("an applied delete resolves while a hook keeps an unread clone, with %s", async (option) => {
    const options = { "default options": {}, "a timeout": { timeoutInSeconds: 1 }, "a retry policy": { retryPolicy: policy } }[option]!;
    const { kept, hooks } = keep();
    const fetch = vi.fn(async () => new Response(new ReadableStream({ start: (stream) => { stream.enqueue(new Uint8Array(1)); } })));
    await client({ ...options, hooks, fetch }).expenses.delete({ workspaceId: "w", expenseId: "e" });
    expect(fetch).toHaveBeenCalledOnce();
    expect(kept).toHaveLength(1);
});

// A delay over 2^31-1 ms would overflow the timer and fire after 1 ms.
it.each([2_147_484, 10_000_000, Number.MAX_SAFE_INTEGER, Number.MAX_VALUE])("a timeout of %d seconds does not expire at once", async (timeoutInSeconds) => {
    failures = 0;
    const timer = vi.spyOn(globalThis, "setTimeout");
    await client({ timeoutInSeconds }).users.getCurrentUser();
    await client({}).users.getCurrentUser({}, { timeoutInSeconds });
    expect(hits).toBe(2);
    const delays = timer.mock.calls.map(([, delay]) => Number(delay ?? 0));
    expect(Math.max(...delays)).toBe(2_147_483_647);
});

it.each([["a long Retry-After", { maxDelayMs: Number.MAX_VALUE }], ["a computed delay", { computeDelay: () => Number.MAX_VALUE }]])(
    "a retry delayed by %s does not fire at once", async (_label, extra) => {
        const timer = vi.spyOn(globalThis, "setTimeout");
        const controller = new AbortController();
        const fetch = vi.fn(async () => new Response(null, { status: 503, headers: { "retry-after": "9000000000" } }));
        const call = composedFetch({ fetch, retryPolicy: { ...policy, ...extra } })("https://api.clockify.me/x", { signal: controller.signal });
        await vi.waitFor(() => { expect(timer.mock.calls.some(([, delay]) => delay === 2_147_483_647)).toBe(true); });
        await new Promise((resolve) => { setImmediate(resolve); });
        expect(fetch).toHaveBeenCalledOnce();
        controller.abort();
        await expect(call).rejects.toThrow(/abort/i);
    },
);

it.each(["a URL", "a Request"])("client.fetch() of %s carries init extensions through queryParams", async (input) => {
    const seen: unknown[] = [];
    const NativeRequest = globalThis.Request;
    class SpyRequest extends NativeRequest {
        constructor(target: RequestInfo | URL, init: RequestInit & { dispatcher?: unknown } = {}) {
            const { dispatcher: given, ...rest } = init;
            super(target, rest);
            if (given !== undefined) seen.push([this.url, given]);
        }
        static override [Symbol.hasInstance](value: unknown): boolean {
            return Object.prototype.toString.call(value) === "[object Request]";
        }
    }
    vi.stubGlobal("Request", SpyRequest);
    const dispatcher = { dispatch: () => true };
    const url = `${environment}/v1/user`;
    await client({ fetch: async () => new Response("{}") }).fetch(
        input === "a URL" ? url : new NativeRequest(url, { redirect: "manual" }),
        { dispatcher } as RequestInit,
        { queryParams: { page: 1 } },
    );
    expect(seen).toContainEqual([`${url}?page=1`, dispatcher]);
});

it("client.fetch() of a Request with queryParams sends what it prepared, whatever init says", async () => {
    const controller = new AbortController();
    let sent: Request | undefined;
    await client({ fetch: async (input) => { sent = input as Request; return new Response("{}"); } }).fetch(
        new Request(`${environment}/v1/user`, { method: "POST", body: "from the request", redirect: "manual" }),
        { headers: { "X-Trace": "t" }, body: "from init", signal: new AbortController().signal },
        { queryParams: { page: 1 }, abortSignal: controller.signal },
    );
    expect(sent?.url).toBe(`${environment}/v1/user?page=1`);
    expect(sent?.headers.get("x-api-key")).toBe("k");
    expect(sent?.headers.get("x-trace")).toBe("t");
    expect(await sent?.text()).toBe("from init");
    controller.abort();
    expect(sent?.signal.aborted).toBe(true);
});
