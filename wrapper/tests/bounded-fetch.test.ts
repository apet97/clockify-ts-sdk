import { afterEach, describe, expect, it, vi } from "vitest";

import { boundedFetch, parseRetryAfterMs, ResponseTooLargeError } from "../bounded-fetch.js";
import { createClockifyClient } from "../create-client.js";
import { classifyWriteOutcome } from "../errors.js";
import { ClockifyApiTimeoutError } from "../src/errors/index.js";

const URL_UNDER_TEST = "https://example.test/resource";

function streamOf(...sizes: number[]) {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            for (const size of sizes) controller.enqueue(new Uint8Array(size));
        },
        cancel,
    });
    return { stream, cancel };
}

function responseFetch(response: Response, bytes: number) {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(response);
    const send = boundedFetch({ fetch, maxResponseBytes: bytes });
    return { fetch, send: () => send(URL_UNDER_TEST, { method: "PUT" }) };
}

afterEach(() => {
    vi.useRealTimers();
});

describe("the deadline of an answer whose body nobody reads", () => {
    it("does not keep the process alive, and still fires for a body that is being read", async () => {
        const timers = vi.spyOn(globalThis, "setTimeout");
        try {
            const send = boundedFetch({ deadlineMs: 40, fetch: async () => new Response(new ReadableStream({}), { status: 401 }) });
            const answer = await send(URL_UNDER_TEST, { method: "POST" });
            const timer = timers.mock.results.find((_result, index) => timers.mock.calls[index]![1] === 40)!.value as NodeJS.Timeout;
            expect(timer.hasRef()).toBe(false);
            await expect(answer.text()).rejects.toBeInstanceOf(ClockifyApiTimeoutError);
        } finally {
            timers.mockRestore();
        }
    });

    it("keeps the process alive while the answer is still awaited", async () => {
        const timers = vi.spyOn(globalThis, "setTimeout");
        try {
            const pending = boundedFetch({ deadlineMs: 40, fetch: () => new Promise(() => undefined) })(URL_UNDER_TEST);
            const timer = timers.mock.results.at(-1)!.value as NodeJS.Timeout;
            expect(timer.hasRef()).toBe(true);
            await expect(pending).rejects.toBeInstanceOf(ClockifyApiTimeoutError);
        } finally {
            timers.mockRestore();
        }
    });
});

describe("boundedFetch limits", () => {
    it.each([-1, 0, Infinity, NaN, 2 ** 31])("rejects a deadline of %s ms", (deadlineMs) => {
        expect(() => boundedFetch({ deadlineMs })).toThrow(/deadlineMs/);
    });

    it.each([-1, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1])("rejects a byte limit of %s", (maxResponseBytes) => {
        expect(() => boundedFetch({ maxResponseBytes })).toThrow(/maxResponseBytes/);
    });

    it.each(["", "Identity"])("rejects a declared identity body before handing it to the caller (%s)", async (encoding) => {
        const { stream, cancel } = streamOf();
        const headers = new Headers({ "content-length": "11" });
        if (encoding) headers.set("content-encoding", encoding);
        const { fetch, send } = responseFetch(new Response(stream, { status: 201, headers }), 10);

        const failed = send();
        await expect(failed).rejects.toBeInstanceOf(ResponseTooLargeError);
        await expect(failed).rejects.toMatchObject({ statusCode: 201, maxResponseBytes: 10 });
        expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
        expect(cancel).toHaveBeenCalledOnce();
    });

    it.each(["pending", "rejected"])("reports an overflow even if cancellation is %s", async (state) => {
        vi.useFakeTimers();
        const cancel = vi.fn(() => state === "pending" ? new Promise<void>(() => {}) : Promise.reject(new Error("closed")));
        const response = new Response(new ReadableStream({
            start(controller) { controller.enqueue(new Uint8Array(2)); },
            cancel,
        }));
        const { send } = responseFetch(response, 1);
        await expect((await send()).text()).rejects.toBeInstanceOf(ResponseTooLargeError);
        expect(cancel).toHaveBeenCalledOnce();
        expect(vi.getTimerCount()).toBe(0);
    });

    it.each([true, false])("stops a typed read at the byte limit without another dispatch (declared %s)", async (declared) => {
        const upstream = vi.fn<typeof fetch>(async () => new Response("[]", {
            headers: declared ? { "content-length": "2" } : {},
        }));
        const client = createClockifyClient({
            apiKey: "k", fetch: boundedFetch({ fetch: upstream, maxResponseBytes: 1 }), retryPolicy: { maxRetries: 1 },
        });
        await expect(client.workspaces.list({}, { maxRetries: 1 })).rejects.toBeInstanceOf(ResponseTooLargeError);
        expect(upstream).toHaveBeenCalledOnce();
    });

    it.each(["typed read", "read ahead", "write", "error body"])("limits a %s to 32 MiB without a fetch adapter", async (mode) => {
        const limit = 32 * 1024 * 1024;
        const status = mode === "error body" ? 400 : 200;
        const { stream, cancel } = streamOf(limit, 1);
        const upstream = vi.fn<typeof fetch>(async () => new Response(stream, { status }));
        const client = createClockifyClient({
            apiKey: "test", fetch: upstream,
            ...(mode === "read ahead" && { retryPolicy: { maxRetries: 1 } }),
        });
        const request = mode === "typed read" || mode === "read ahead"
            ? client.workspaces.list()
            : client.tags.create({ workspaceId: "w", name: "item" });
        const error: unknown = await request.catch((cause: unknown) => cause);
        expect(error).toBeInstanceOf(ResponseTooLargeError);
        expect(error).toMatchObject({ statusCode: status, maxResponseBytes: limit });
        expect(classifyWriteOutcome(error)).toBe("possibly-committed");
        expect(cancel).toHaveBeenCalledExactlyOnceWith(mode === "read ahead" ? [error, error] : error);
        expect(upstream).toHaveBeenCalledOnce();
    });

    it.each(["read", "write"])("applies one default deadline to headers and body of a typed %s", async (mode) => {
        vi.useFakeTimers();
        const { stream, cancel } = streamOf(1);
        const status = mode === "read" ? 200 : 201;
        const fetch = vi.fn<typeof globalThis.fetch>(() => new Promise(resolve => {
            setTimeout(() => resolve(new Response(stream, { status })), 1000);
        }));
        const client = createClockifyClient({ apiKey: "test", fetch, maxRetries: 0 });
        const pending = mode === "read" ? client.workspaces.list() : client.tags.create({ workspaceId: "w", name: "new" });
        const error = pending.catch((cause: unknown) => cause);
        await vi.advanceTimersByTimeAsync((mode === "read" ? 180_000 : 30_000) - 1);
        expect(cancel).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        const reason = await error;
        expect(reason).toBeInstanceOf(ClockifyApiTimeoutError);
        expect(cancel).toHaveBeenCalledExactlyOnceWith(reason);
        expect(fetch).toHaveBeenCalledOnce();
    });

    it("counts decoded bytes even with a short compressed Content-Length", async () => {
        const { stream, cancel } = streamOf(4, 3, 1);
        const { fetch, send } = responseFetch(new Response(stream, {
            status: 202,
            headers: { "content-encoding": "gzip", "content-length": "2" },
        }), 7);
        const response = await send();
        const reader = response.body!.getReader();
        expect((await reader.read()).value).toHaveLength(4);
        expect((await reader.read()).value).toHaveLength(3);
        const error = await reader.read().catch((cause: unknown) => cause);
        expect(error).toBeInstanceOf(ResponseTooLargeError);
        expect(error).toMatchObject({ statusCode: 202, maxResponseBytes: 7 });
        expect(cancel).toHaveBeenCalledWith(error);
        expect(fetch.mock.calls[0]?.[1]?.signal?.reason).toBe(error);
        expect(classifyWriteOutcome(error)).toBe("possibly-committed");
    });

    it.each([{}, { "content-length": "1" }, { "content-length": "invalid" }])(
        "counts UTF-8 bytes regardless of the declared length %j",
        async (headers) => {
            const { send } = responseFetch(new Response("€", { headers }), 2);
            await expect((await send()).text()).rejects.toBeInstanceOf(ResponseTooLargeError);
        },
    );

    it("accepts the exact decoded limit and retains response metadata when the compressed length is larger", async () => {
        const upstream = new Response("€", {
            status: 201, statusText: "Created",
            headers: { "content-encoding": "br", "content-length": "80", "x-name": "kept" },
        });
        Object.defineProperties(upstream, {
            url: { value: URL_UNDER_TEST }, redirected: { value: true }, type: { value: "basic" },
        });
        const { send } = responseFetch(upstream, 3);
        const response = await send();
        expect(response).toMatchObject({ status: 201, statusText: "Created", url: URL_UNDER_TEST, redirected: true, type: "basic" });
        expect(response.headers.get("x-name")).toBe("kept");
        expect(response.bodyUsed).toBe(false);
        await expect(response.clone().text()).resolves.toBe("€");
        await expect(response.text()).resolves.toBe("€");
        expect(response.bodyUsed).toBe(true);
    });

    it("allows an empty response with a zero limit and ignores HEAD metadata", async () => {
        vi.useFakeTimers();
        const response = new Response(null, { headers: { "content-length": "99" } });
        const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(response);
        await expect(boundedFetch({ fetch, maxResponseBytes: 0 })(URL_UNDER_TEST, { method: "HEAD" })).resolves.toBe(response);
        const empty = await responseFetch(new Response("", { headers: { "content-length": "0" } }), 0).send();
        await expect(empty.text()).resolves.toBe("");
        expect(vi.getTimerCount()).toBe(0);
    });

    it("dispatches the inherited GET used for redirect policy over a POST Request", async () => {
        const seen: Request[] = [];
        const send = boundedFetch({ fetch: async (input, init) => {
            seen.push(new Request(input, init));
            return new Response(null);
        } });
        const init: RequestInit = { redirect: "follow" };
        Object.setPrototypeOf(init, { method: "GET" });
        await send(new Request(URL_UNDER_TEST, { method: "POST" }), init);
        expect(seen).toMatchObject([{ method: "GET", redirect: "follow" }]);
    });

    it("does not follow a write redirect", async () => {
        const { fetch, send } = responseFetch(new Response(null, { status: 307 }), 0);
        expect((await send()).status).toBe(307);
        expect(fetch.mock.calls[0]?.[1]?.redirect).toBe("manual");
        expect(fetch).toHaveBeenCalledOnce();
    });
});

describe("one deadline for response headers and body", () => {
    it("cancels even a late response from a fetch that ignored abort", async () => {
        vi.useFakeTimers();
        const { stream, cancel } = streamOf();
        const fetch = vi.fn<typeof globalThis.fetch>(() => new Promise((resolve) => {
            setTimeout(() => resolve(new Response(stream)), 101);
        }));
        const pending = boundedFetch({ fetch, deadlineMs: 100 })(URL_UNDER_TEST);
        const check = expect(pending).rejects.toBeInstanceOf(ClockifyApiTimeoutError);
        await vi.advanceTimersByTimeAsync(100);
        await check;
        expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
        await vi.advanceTimersByTimeAsync(1);
        expect(cancel).toHaveBeenCalledOnce();
        expect(vi.getTimerCount()).toBe(0);
    });

    it("subtracts time spent waiting for headers from the time left to read the stream", async () => {
        vi.useFakeTimers();
        const { stream, cancel } = streamOf(3);
        const fetch = vi.fn<typeof globalThis.fetch>(() => new Promise((resolve) => {
            setTimeout(() => resolve(new Response(stream, { status: 201 })), 80);
        }));
        const pending = boundedFetch({ fetch, deadlineMs: 100 })(URL_UNDER_TEST, { method: "POST" });
        await vi.advanceTimersByTimeAsync(80);
        const response = await pending;
        const body = response.text();
        const check = expect(body).rejects.toMatchObject({ statusCode: 201, name: "ClockifyApiTimeoutError" });
        await vi.advanceTimersByTimeAsync(19);
        expect(cancel).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        await check;
        expect(cancel).toHaveBeenCalledOnce();
        expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
        expect(vi.getTimerCount()).toBe(0);
    });

    it.each([["GET", 180_000], ["OPTIONS", 180_000], ["PUT", 30_000]] as const)(
        "bounds an unread %s response at %i ms by default",
        async (method, deadline) => {
            vi.useFakeTimers();
            const { stream, cancel } = streamOf();
            const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(stream));
            const response = await boundedFetch({ fetch })(new Request(URL_UNDER_TEST, { method }));
            await vi.advanceTimersByTimeAsync(deadline - 1);
            expect(cancel).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);
            expect(cancel).toHaveBeenCalledOnce();
            await expect(response.text()).rejects.toBeInstanceOf(ClockifyApiTimeoutError);
        },
    );

    it("cancels on caller abort after the headers, preserving the reason from the Request", async () => {
        vi.useFakeTimers();
        const caller = new AbortController();
        const { stream, cancel } = streamOf();
        const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(stream));
        const response = await boundedFetch({ fetch })(new Request(URL_UNDER_TEST, { signal: caller.signal }));
        const pending = response.json();
        const reason = new Error("stop reading");
        caller.abort(reason);
        await expect(pending).rejects.toBe(reason);
        expect(cancel).toHaveBeenCalledWith(reason);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("makes no request after a pre-dispatch abort", async () => {
        const fetch = vi.fn<typeof globalThis.fetch>();
        const send = boundedFetch({ fetch });
        await expect(send(URL_UNDER_TEST, { signal: AbortSignal.abort("stop") })).rejects.toBe("stop");
        expect(fetch).not.toHaveBeenCalled();
    });

    it("forwards consumer cancellation upstream and clears the deadline", async () => {
        vi.useFakeTimers();
        const { stream, cancel } = streamOf(1);
        const { send, fetch } = responseFetch(new Response(stream), 5);
        const response = await send();
        await response.body!.cancel("enough");
        expect(cancel).toHaveBeenCalledWith("enough");
        expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("clears the timer on both transport and body errors", async () => {
        vi.useFakeTimers();
        const error = new Error("lost connection");
        const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(error);
        await expect(boundedFetch({ fetch })(URL_UNDER_TEST)).rejects.toBe(error);
        expect(vi.getTimerCount()).toBe(0);
        const { send } = responseFetch(new Response(new ReadableStream({ start: (stream) => stream.error(error) })), 42);
        await expect((await send()).text()).rejects.toBe(error);
        expect(vi.getTimerCount()).toBe(0);
    });
});

describe("parseRetryAfterMs", () => {
    it.each([["0", 0], [" 12 ", 12_000], ["999999999", 999_999_999_000]] as const)(
        "reads %s seconds", (token, delay) => expect(parseRetryAfterMs(token)).toBe(delay),
    );

    it("uses the difference to a future HTTP date", () => {
        vi.useFakeTimers({ now: Date.UTC(2026, 0, 1) });
        expect(parseRetryAfterMs(new Date(Date.now() + 15_000).toUTCString())).toBe(15_000);
        expect(parseRetryAfterMs(new Date(Date.now() - 15_000).toUTCString())).toBeUndefined();
    });

    it.each(["", "  ", null, undefined, "-2", "10.5", "+12", "1000000000", "5abc", "not a date"])(
        "ignores unusable delays (%s)", (token) => expect(parseRetryAfterMs(token)).toBeUndefined(),
    );
});
