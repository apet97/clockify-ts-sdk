import { afterEach, describe, expect, it, vi } from "vitest";

import { boundedFetch, ResponseTooLargeError } from "../bounded-fetch.js";
import { composedFetch, isClockifyRateLimitBody, type RetryPolicy } from "../composed-fetch.js";
import { createClockifyClient } from "../create-client.js";
import { classifyWriteOutcome } from "../errors.js";
import { ClockifyApiError } from "../src/errors/index.js";
import { ClockifyApiClient } from "../src/index.js";
import { runWrite } from "../write-outcome.js";

const URL_UNDER_TEST = "https://example.test/v1/workspaces/w/tags/t";
const CLOCKIFY_REFUSAL = {
    message: "Too many requests!",
    code: 429,
    rateLimitCode: null,
    customMessage: "You have reached limit of 20 requests per second allowed on Trial plan.",
};

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

function reply(status: number, body: unknown = {}): Response {
    return new Response(typeof body === "string" ? body : JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
    });
}

function retrying(fetch: typeof globalThis.fetch, policy: RetryPolicy = {}): typeof globalThis.fetch {
    return composedFetch({
        fetch,
        retryPolicy: { maxRetries: 2, initialDelayMs: 0, jitter: 0, retryableMethods: ["GET", "PUT", "DELETE"], ...policy },
    });
}

describe("isClockifyRateLimitBody", () => {
    it.each([
        ["the body that production sent", CLOCKIFY_REFUSAL, true],
        ["the documented spelling", { message: "Too many requests" }, true],
        ["a proxy's JSON", { message: "Rate exceeded" }, false],
        ["another letter case", { message: "too many requests!" }, false],
        ["a longer sentence", { message: "Too many requests! Try later." }, false],
        ["plain text", "Too many requests!", false],
        ["no body", undefined, false],
        ["null", null, false],
        ["an array", [CLOCKIFY_REFUSAL], false],
        ["an inherited message", Object.create(CLOCKIFY_REFUSAL), false],
        ["a nested message", { error: CLOCKIFY_REFUSAL }, false],
    ])("reads %s", (_label, body, expected) => {
        expect(isClockifyRateLimitBody(body)).toBe(expected);
    });
});

describe("a write that a retry policy includes", () => {
    it.each(["PUT", "DELETE"])("sends a %s again after Clockify refused it for the rate limit", async (method) => {
        const fetch = vi.fn<typeof globalThis.fetch>()
            .mockResolvedValueOnce(reply(429, CLOCKIFY_REFUSAL))
            .mockResolvedValueOnce(reply(200));

        await expect(retrying(fetch)(URL_UNDER_TEST, { method })).resolves.toHaveProperty("status", 200);
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    it("stops at the retry limit when Clockify keeps refusing it", async () => {
        const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => reply(429, CLOCKIFY_REFUSAL));

        const response = await retrying(fetch)(URL_UNDER_TEST, { method: "PUT" });

        expect(fetch).toHaveBeenCalledTimes(3);
        await expect(response.json()).resolves.toEqual(CLOCKIFY_REFUSAL);
    });

    it("is refused, not uncertain, when a 404 follows Clockify's own 429", async () => {
        const fetch = vi.fn<typeof globalThis.fetch>()
            .mockResolvedValueOnce(reply(429, CLOCKIFY_REFUSAL))
            .mockResolvedValueOnce(reply(404));

        const response = await retrying(fetch)(URL_UNDER_TEST, { method: "DELETE" });

        expect(classifyWriteOutcome(new ClockifyApiError({ statusCode: response.status, rawResponse: response })))
            .toBe("definitely-failed");
    });

    it.each([
        ["a 429 from a proxy", () => reply(429, { message: "Rate exceeded" })],
        ["a 429 with an HTML body", () => reply(429, "<html></html>")],
        ["a 429 without a body", () => new Response(null, { status: 429 })],
        ["a 408", () => reply(408)],
        ["a 500", () => reply(500)],
        ["a 502", () => reply(502)],
        ["a 503", () => reply(503)],
        ["a 504", () => reply(504)],
    ])("sends it once when the answer is %s", async (_label, answer) => {
        const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => answer());
        const expected = await answer().text();

        const response = await retrying(fetch)(URL_UNDER_TEST, { method: "PUT", body: "{}" });

        expect(fetch).toHaveBeenCalledTimes(1);
        await expect(response.text()).resolves.toBe(expected);
    });

    it("sends it once when the transport fails", async () => {
        const failure = new TypeError("fetch failed");
        const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(failure);

        await expect(retrying(fetch)(URL_UNDER_TEST, { method: "PUT" })).rejects.toBe(failure);
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it("sends it once when a hook consumed the 429 body, because the refusal cannot be proved", async () => {
        const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => reply(429, CLOCKIFY_REFUSAL));
        const send = composedFetch({
            fetch,
            retryPolicy: { maxRetries: 1, initialDelayMs: 0, retryableMethods: ["PUT"] },
            hooks: { afterResponse: async ({ response }) => { await response.text(); } },
        });

        await expect(send(URL_UNDER_TEST, { method: "PUT" })).resolves.toHaveProperty("status", 429);
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it.each([201, 409, 503])("a custom status list cannot enable a PUT retry on HTTP %i", async (status) => {
        const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => reply(status, CLOCKIFY_REFUSAL));
        const send = retrying(fetch, { retryableStatusCodes: [status] });
        expect((await send(URL_UNDER_TEST, { method: "PUT" })).status).toBe(status);
        expect(fetch).toHaveBeenCalledOnce();
    });

    it("obeys retryableStatusCodes without 429", async () => {
        const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => reply(429, CLOCKIFY_REFUSAL));

        await retrying(fetch, { retryableStatusCodes: [503] })(URL_UNDER_TEST, { method: "PUT" });

        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it("stops on an abort while the 429 body is still open", async () => {
        const controller = new AbortController();
        vi.useFakeTimers();
        const reason = new Error("stop");
        const cancel = vi.fn();
        const original = new Response(new ReadableStream({
            start(stream) { stream.enqueue(new TextEncoder().encode('{"message":')); },
            cancel,
        }), { status: 429 });
        const cancelReader = vi.spyOn(ReadableStreamDefaultReader.prototype, "cancel");
        const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(original);
        const response = retrying(fetch)(URL_UNDER_TEST, { method: "PUT", signal: controller.signal });
        await vi.advanceTimersByTimeAsync(0);
        controller.abort(reason);

        await expect(response).rejects.toBe(reason);
        await vi.advanceTimersByTimeAsync(0);
        expect(cancelReader).toHaveBeenCalledWith(reason);
        expect(cancel).toHaveBeenCalledExactlyOnceWith([reason, reason]);
        expect(fetch).toHaveBeenCalledTimes(1);
    });
});

describe.each(["generated", "composed"])("%s refusal inspection", (layer) => {
    const send = (fetch: typeof globalThis.fetch) => layer === "composed"
        ? retrying(fetch)(URL_UNDER_TEST, { method: "PUT" })
        : new ClockifyApiClient({ apiKey: "test", baseUrl: "https://api.clockify.me/api/v1", fetch, ...mutationOptions })
            .fetch("/tags/t", { method: "PUT" });
    const limit = 65_536;
    const overflow = { name: "ResponseTooLargeError", maxResponseBytes: limit, statusCode: 429 };

    it("cancels the inspection of an endless 429 and leaves the first chunk for the caller", async () => {
        const cancel = vi.fn();
        let chunks = 0;
        const bytes = new Uint8Array(8192).fill(32);
        const original = new Response(new ReadableStream({
            pull(stream) {
                if (++chunks > 14) throw new Error("Read past the refusal limit");
                stream.enqueue(bytes);
            },
            cancel,
        }), { status: 429 });
        const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(original);
        const response = await send(fetch);
        expect(response).toBe(original);
        expect(response.bodyUsed).toBe(false);
        expect(chunks).toBeLessThan(14);
        const reader = response.body!.getReader();
        expect((await reader.read()).value).toEqual(bytes);
        const reason = new Error("caller finished");
        await reader.cancel(reason);
        expect(cancel).toHaveBeenCalledExactlyOnceWith([reason, expect.objectContaining(overflow)]);
        expect(fetch).toHaveBeenCalledOnce();
    });

    it("never resends an oversized 429 even if the full JSON names Clockify's refusal", async () => {
        const body = JSON.stringify({ ...CLOCKIFY_REFUSAL, detail: "€".repeat(22_000) });
        const bytes = new TextEncoder().encode(body);
        const cancel = vi.spyOn(ReadableStreamDefaultReader.prototype, "cancel");
        const original = new Response(new ReadableStream({
            start(stream) {
                stream.enqueue(bytes.subarray(0, limit));
                stream.enqueue(bytes.subarray(limit));
                stream.close();
            },
        }), { status: 429 });
        const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(original);
        const response = await send(fetch);
        expect(cancel).toHaveBeenCalledWith(expect.objectContaining(overflow));
        expect(response).toBe(original);
        await expect(response.text()).resolves.toBe(body);
        expect(fetch).toHaveBeenCalledOnce();
    });

    it("cancels a clone on invalid UTF-8 and preserves the original bytes", async () => {
        const prefix = new TextEncoder().encode('{"message":"Too many requests!","more":"');
        const bytes = Uint8Array.of(...prefix, 255, 34, 125);
        const cancel = vi.spyOn(ReadableStreamDefaultReader.prototype, "cancel");
        const original = new Response(bytes, { status: 429 });
        const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(original);
        const response = await send(fetch);
        expect(cancel).toHaveBeenCalledWith(expect.any(TypeError));
        expect(response).toBe(original);
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
        expect(fetch).toHaveBeenCalledOnce();
    });

    it("recognizes a complete 64 KiB refusal split within a UTF-8 character", async () => {
        const prefix = '{"extra":"';
        const bytes = new TextEncoder().encode((prefix + '€","message":"Too many requests!"}').padEnd(limit - 2));
        const original = new Response(new ReadableStream({
            start(controller) {
                controller.enqueue(bytes.slice(0, prefix.length + 1));
                controller.enqueue(bytes.slice(prefix.length + 1));
                controller.close();
            },
        }), { status: 429, headers: { "Retry-After": "0" } });
        const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(original).mockResolvedValueOnce(reply(200));
        expect(bytes).toHaveLength(limit);
        expect((await send(fetch)).status).toBe(200);
        expect(fetch).toHaveBeenCalledTimes(2);
    });
});

describe("a read", () => {
    it.each([429, 500, 503])("is still repeated after a %i, whatever the body is", async (status) => {
        const fetch = vi.fn<typeof globalThis.fetch>()
            .mockResolvedValueOnce(reply(status, "busy"))
            .mockResolvedValueOnce(reply(200));

        await expect(retrying(fetch)(URL_UNDER_TEST)).resolves.toHaveProperty("status", 200);
        expect(fetch).toHaveBeenCalledTimes(2);
    });
});

const update = { workspaceId: "workspace", tagId: "tag", name: "example", archived: false };
const policy = { retryableMethods: ["PUT", "DELETE"], initialDelayMs: 0, maxRetries: 1 };
const mutationOptions = { retryMutationMethods: true, maxRetries: 2 };

function refused() {
    return Response.json(CLOCKIFY_REFUSAL, { status: 429, headers: { "Retry-After": "0" } });
}

describe("the generated retry loop", () => {
    it.each(["PUT", "DELETE"])("honours a verified 429 for %s and preserves the final refusal", async (method) => {
        const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => refused());
        const client = new ClockifyApiClient({ apiKey: "k", fetch, ...mutationOptions });
        const response = await client.fetch("/example", { method, body: "same bytes" });
        expect(fetch).toHaveBeenCalledTimes(1 + mutationOptions.maxRetries);
        expect(response.status).toBe(429);
        await expect(response.json()).resolves.toEqual(CLOCKIFY_REFUSAL);
    });

    it.each(["POST", "PATCH", "PROPFIND"])("never retries %s, even after a verified refusal", async (method) => {
        const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => refused());
        const client = new ClockifyApiClient({ apiKey: "k", fetch, ...mutationOptions });
        expect((await client.fetch("/example", { method })).status).toBe(429);
        expect(fetch).toHaveBeenCalledOnce();
    });

    it.each([
        ["a redirect", () => new Response(null, { status: 308 })],
        ["a proxy 429", () => reply(429, { message: "Wait" })],
        ["a malformed 429", () => reply(429, "{")],
        ["a bodyless 429", () => new Response(null, { status: 429 })],
        ["a 408", () => reply(408)],
        ["a 500", () => reply(500)],
        ["a 502", () => reply(502)],
        ["a 503", () => reply(503)],
        ["a 504", () => reply(504)],
    ])("preserves the raw DELETE response after %s", async (_, answer) => {
        const original = answer();
        const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(original).mockResolvedValueOnce(reply(200));
        const client = new ClockifyApiClient({ apiKey: "k", fetch, ...mutationOptions });
        const response = await client.fetch("/example", { method: "DELETE" });
        expect(response).toBe(original);
        expect(fetch).toHaveBeenCalledOnce();
        await expect(response.text()).resolves.toBe(await answer().text());
    });

    it("keeps a 429 JSON refusal classifiable without a content-type", async () => {
        const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(JSON.stringify(CLOCKIFY_REFUSAL), { status: 429 }));
        const client = new ClockifyApiClient({ apiKey: "k", fetch, maxRetries: 0 });
        const outcome = await runWrite(() => client.tags.update(update));
        expect(outcome).toMatchObject({ status: "refused", reason: { kind: "rate-limited" } });
        expect(fetch).toHaveBeenCalledOnce();
    });
});

describe("nested generated and composed budgets", () => {
    it("uses both retry budgets only for verified refusals and preserves the bytes", async () => {
        const bodies: string[] = [];
        const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
            if (!(input instanceof Request)) throw new Error("Expected a Request");
            bodies.push(await input.text());
            return refused();
        });
        const client = createClockifyClient({ apiKey: "k", fetch, retryPolicy: policy });
        const outcome = await runWrite(() => client.tags.update(update, mutationOptions));
        expect(outcome).toMatchObject({ status: "refused", statusCode: 429, reason: { kind: "rate-limited" } });
        expect(fetch).toHaveBeenCalledTimes((mutationOptions.maxRetries + 1) * (policy.maxRetries + 1));
        expect(new Set(bodies).size).toBe(1);
        expect(bodies[0]).toContain(update.name);
    });

    it.each([
        ["a server error", async () => reply(503), "server-error"],
        ["a proxy limit", async () => reply(429, "proxy"), "proxy-rate-limit"],
        ["a network error", async () => { throw new TypeError("lost"); }, "io"],
        ["a redirect", async () => new Response(null, { status: 307 }), "redirect"],
    ] as const)("stops on %s after one safe retry", async (_, last, cause) => {
        const fetch = vi.fn<typeof globalThis.fetch>()
            .mockResolvedValueOnce(refused()).mockImplementationOnce(last).mockResolvedValueOnce(reply(200));
        const client = createClockifyClient({ apiKey: "k", fetch, retryPolicy: policy });
        const result = await runWrite(() => client.tags.update(update, mutationOptions));
        expect(result).toMatchObject({ status: "possibly-committed", cause });
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    it.each(["headers", "rate limit body"] as const)("ends a write that times out waiting for %s", async (stage) => {
        vi.useFakeTimers();
        const cancel = vi.fn();
        const fetch = vi.fn<typeof globalThis.fetch>(async () => stage === "headers"
            ? new Promise<Response>(() => {})
            : new Response(new ReadableStream({ cancel }), { status: 429 }));
        const client = createClockifyClient({ apiKey: "k", fetch, retryPolicy: policy });
        const result = runWrite(() => client.tags.update(update, { ...mutationOptions, timeoutInSeconds: 1 }));
        await vi.runAllTimersAsync();
        await expect(result).resolves.toMatchObject({ status: "possibly-committed", cause: "timeout" });
        expect(fetch).toHaveBeenCalledOnce();
        if (stage === "rate limit body") expect(cancel).toHaveBeenCalledOnce();
    });

    it.each([400, 429, 503])("keeps a response deadline that expires while reading HTTP %i", async (status) => {
        vi.useFakeTimers();
        const cancel = vi.fn();
        const upstream = vi.fn<typeof fetch>(async () => new Response(new ReadableStream({ cancel }), { status }));
        const client = createClockifyClient({
            apiKey: "k", retryPolicy: policy, fetch: boundedFetch({ fetch: upstream, deadlineMs: 20 }),
        });
        const result = runWrite(() => client.tags.update(update, mutationOptions));
        await vi.advanceTimersByTimeAsync(20);
        await expect(result).resolves.toMatchObject({ status: "possibly-committed", cause: "timeout", statusCode: status });
        expect(upstream).toHaveBeenCalledOnce();
        expect(cancel).toHaveBeenCalledOnce();
    });

    it.each([new TypeError("stream interrupted"), undefined])("keeps an interrupted 400 reply uncertain (%s)", async (lost) => {
        const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(
            new ReadableStream({ start: (stream) => stream.error(lost) }), { status: 400 },
        ));
        const client = createClockifyClient({ apiKey: "k", fetch, retryPolicy: policy });
        const result = await runWrite(() => client.tags.update(update, mutationOptions));
        expect(result).toMatchObject({ status: "possibly-committed", cause: "io", statusCode: 400 });
        expect(fetch).toHaveBeenCalledOnce();
    });

    it("keeps an oversized typed refusal uncertain even without an opt-in retry policy", async () => {
        const fetch = vi.fn<typeof globalThis.fetch>(async () => reply(429, { ...CLOCKIFY_REFUSAL, padding: "x".repeat(65_536) }));
        const client = createClockifyClient({ apiKey: "k", fetch });
        const outcome = await runWrite(() => client.tags.create({ workspaceId: "w", name: "once" }));
        expect(outcome).toMatchObject({ status: "possibly-committed", cause: "body-too-large", statusCode: 429 });
        if (outcome.status === "possibly-committed") expect(outcome.error).toBeInstanceOf(ResponseTooLargeError);
        expect(fetch).toHaveBeenCalledOnce();
    });

    it("cannot verify a 429 that exceeds the decoded limit", async () => {
        const upstream = vi.fn<typeof fetch>().mockImplementation(async () => refused());
        const client = createClockifyClient({
            apiKey: "k", retryPolicy: policy, fetch: boundedFetch({ fetch: upstream, maxResponseBytes: 10 }),
        });
        const result = await runWrite(() => client.tags.update(update, mutationOptions));
        expect(result).toMatchObject({ status: "possibly-committed", cause: "body-too-large", statusCode: 429 });
        expect(upstream).toHaveBeenCalledOnce();
    });
});

it.each(["PUT", "DELETE", "POST", "PATCH"])("prevents fetch from following a %s redirect automatically", async (method) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response(null, { status: 307 }));
    const input = new Request(URL_UNDER_TEST, { method, redirect: "follow" });
    await expect(retrying(fetch)(input)).rejects.toMatchObject({ name: "RedirectNotAllowedError", status: 307 });
    expect(fetch.mock.calls[0]?.[0]).toMatchObject({ redirect: "manual" });
    expect(fetch).toHaveBeenCalledOnce();
});

describe("request ownership", () => {
    it("uses a prototype method override on an authenticated passthrough request", async () => {
        const fetch = vi.fn<typeof globalThis.fetch>(async () => reply(200));
        const client = new ClockifyApiClient({ apiKey: "k", fetch });
        const request = new Request("https://api.clockify.me/api/v1/user", { method: "POST", redirect: "manual" });
        const init: RequestInit = Object.create({ method: "GET" });
        await client.fetch(request, init);
        expect(fetch.mock.calls[0]?.[0]).toMatchObject({ method: "GET", redirect: "manual" });
    });

    it("cancels the unused upload on an early 201", async () => {
        const fetch = vi.fn<typeof globalThis.fetch>(async () => reply(201, { id: "created" }));
        const client = createClockifyClient({ apiKey: "k", maxRetries: 1, fetch });
        await client.tags.create({ workspaceId: "w", name: "tag" });
        const sent = fetch.mock.calls[0]?.[0];
        if (!(sent instanceof Request) || !sent.body) throw new Error("Expected an upload");
        expect(sent.bodyUsed).toBe(true);
        await expect(sent.body.getReader().read()).resolves.toMatchObject({ done: true });
    });
});
