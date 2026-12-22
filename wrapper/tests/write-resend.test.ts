import { afterEach, describe, expect, it, vi } from "vitest";

import { boundedFetch, ResponseTooLargeError } from "../bounded-fetch.js";
import { composedFetch, isClockifyRateLimitBody, type RetryPolicy } from "../composed-fetch.js";
import { createClockifyClient } from "../create-client.js";
import { classifyWriteOutcome } from "../errors.js";
import { request, repeatClass, type OperationSpec, type RepeatEvidence } from "../src/core/request.js";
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

describe("a raw write under a retry policy that names its method (AM-4)", () => {
    it.each([
        ["PUT", CLOCKIFY_REFUSAL],
        ["PUT", { message: "Too many requests" }],
        ["DELETE", CLOCKIFY_REFUSAL],
        ["DELETE", { message: "Too many requests" }],
    ] as const)("sends a %s once after Clockify's own 429 %j", async (method, body) => {
        const fetch = vi.fn<typeof globalThis.fetch>()
            .mockResolvedValueOnce(reply(429, body))
            .mockResolvedValueOnce(reply(200));

        const response = await retrying(fetch)(URL_UNDER_TEST, { method });
        expect(response.status).toBe(429);
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(classifyWriteOutcome(new ClockifyApiError({ statusCode: response.status, rawResponse: response, body })))
            .toBe("possibly-committed");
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

    it.each([201, 409, 503])("a custom status list cannot enable a PUT retry on HTTP %i", async (status) => {
        const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => reply(status, CLOCKIFY_REFUSAL));
        const send = retrying(fetch, { retryableStatusCodes: [status] });
        expect((await send(URL_UNDER_TEST, { method: "PUT" })).status).toBe(status);
        expect(fetch).toHaveBeenCalledOnce();
    });

    it("returns the 429 untouched without reading its body", async () => {
        let pulls = 0;
        const original = new Response(new ReadableStream({
            pull(stream) { pulls++; stream.enqueue(new TextEncoder().encode(" ")); },
        }), { status: 429 });
        const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(original);
        const response = await retrying(fetch)(URL_UNDER_TEST, { method: "PUT" });
        expect(response).toBe(original);
        expect(response.bodyUsed).toBe(false);
        expect(pulls).toBeLessThanOrEqual(1);
        expect(fetch).toHaveBeenCalledOnce();
        await response.body?.cancel();
    });
});

describe.each(["generated", "composed"])("%s layer and a raw write's 429 body", (layer) => {
    const send = (fetch: typeof globalThis.fetch) => layer === "composed"
        ? retrying(fetch)(URL_UNDER_TEST, { method: "PUT" })
        : new ClockifyApiClient({ apiKey: "test", baseUrl: "https://api.clockify.me/api/v1", fetch, ...mutationOptions })
            .fetch("/tags/t", { method: "PUT" });

    it("never resends a 64 KiB 429 that names Clockify's refusal, and keeps its bytes", async () => {
        const prefix = '{"extra":"';
        const bytes = new TextEncoder().encode((prefix + '€","message":"Too many requests!"}').padEnd(65_534));
        const original = new Response(bytes, { status: 429, headers: { "Retry-After": "0" } });
        const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(original).mockResolvedValueOnce(reply(200));
        const response = await send(fetch);
        expect(response).toBe(original);
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
        expect(fetch).toHaveBeenCalledOnce();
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
/** A PUT the model observed applying its change again on a repeat (repeats-timeoff.json): never sent twice. */
const unsafeUpdate = { workspaceId: "workspace", balanceAssignmentId: "a", userId: "u", policyId: "p", balanceChange: 2, note: "example" } as never;
const policy = { retryableMethods: ["PUT", "DELETE"], initialDelayMs: 0, maxRetries: 1 };
const mutationOptions = { retryMutationMethods: true, maxRetries: 2 };

function refused() {
    return Response.json(CLOCKIFY_REFUSAL, { status: 429, headers: { "Retry-After": "0" } });
}

/** An isolated operation with observed evidence that repeating it is harmless for API keys. Not a model claim. */
function harmlessPut(evidence: Partial<RepeatEvidence> & { operationId?: string | undefined } = {}): OperationSpec {
    const { operationId, ...claim } = "operationId" in evidence ? evidence : { ...evidence, operationId: "isolatedHarmlessPut" };
    return {
        method: "PUT",
        path: "/workspaces/{workspaceId}/tags/{tagId}",
        pathParams: { workspaceId: "w", tagId: "t" },
        body: { name: "same bytes" },
        responseType: "json",
        ...(operationId === undefined ? {} : { operationId }),
        effect: "update",
        repeatEvidence: [{ repeat: "safe", label: "observed", tokenType: "apiKey", ...claim }],
    };
}

describe("repeatClass", () => {
    it.each([
        [{ method: "GET" }, "apiKey", "read"],
        [{ method: "POST", operationId: "generateDetailedReport", effect: "read" }, "apiKey", "read"],
        [{ method: "POST", operationId: "generateDetailedReport", effect: "read" }, undefined, "read"],
        [{ method: "PUT" }, "apiKey", "write"],
        [{ method: "PUT", operationId: "updateTag", effect: "update" }, "apiKey", "write"],
        [harmlessPut(), "apiKey", "harmless-write"],
        [harmlessPut(), "addon", "write"],
        [harmlessPut(), undefined, "write"],
        [harmlessPut({ operationId: undefined }), "apiKey", "write"],
        [harmlessPut({ label: "inferred", rule: "same-route-family", from: "observed" }), "apiKey", "harmless-write"],
        [harmlessPut({ label: "inferred", rule: "same-route-family", from: "other" }), "apiKey", "write"],
        [harmlessPut({ label: "inferred", rule: "http-method", from: "observed" }), "apiKey", "write"],
        [harmlessPut({ repeat: "unsafe" }), "apiKey", "write"],
        [{ ...harmlessPut(), repeatEvidence: [...harmlessPut().repeatEvidence!, { repeat: "unsafe", label: "observed", tokenType: "apiKey" }] }, "apiKey", "write"],
        [{ ...harmlessPut(), repeatEvidence: [...harmlessPut().repeatEvidence!, { repeat: "unsafe", label: "observed", tokenType: "addon" }] }, "apiKey", "harmless-write"],
    ] as const)("classifies %j with %s as %s", (operation, token, expected) => {
        expect(repeatClass(operation, token)).toBe(expected);
    });
});

describe("the generated retry loop", () => {
    it.each(["PUT", "DELETE"])("sends an opted-in raw %s once on Clockify's 429 and keeps the reply", async (method) => {
        const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => refused());
        const client = new ClockifyApiClient({ apiKey: "k", fetch, ...mutationOptions });
        const response = await client.fetch("/example", { method, body: "same bytes" });
        expect(fetch).toHaveBeenCalledOnce();
        expect(response.status).toBe(429);
        await expect(response.json()).resolves.toEqual(CLOCKIFY_REFUSAL);
    });

    it("sends an opted-in tag update again: the model observed that repeating it changes nothing", async () => {
        const fetch = vi.fn<typeof globalThis.fetch>()
            .mockImplementationOnce(async () => refused())
            .mockImplementationOnce(async () => reply(200, { id: "tag", name: "example" }));
        const client = new ClockifyApiClient({ apiKey: "k", fetch, ...mutationOptions });
        await expect(client.tags.update(update)).resolves.toMatchObject({ id: "tag" });
        expect(fetch).toHaveBeenCalledTimes(2);
        // Without the opt-in the transport sends it once; runWrite's own resend after Clockify's refusal is off here.
        const once = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => refused());
        const outcome = await runWrite(() => new ClockifyApiClient({ apiKey: "k", fetch: once, maxRetries: 2 }).tags.update(update), { rateLimitRetries: 0 });
        expect(outcome).toMatchObject({ status: "refused", reason: { kind: "rate-limited", sends: 1 }, statusCode: 429 });
        expect(once).toHaveBeenCalledOnce();
    });

    it("never sends a write again that the model observed changing the state on a repeat", async () => {
        const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => refused());
        const client = new ClockifyApiClient({ apiKey: "k", fetch, ...mutationOptions });
        // DELETE by order removes the next item when repeated; PUT balanceChange applies the change again.
        // The transport never repeats them; runWrite's own resend after Clockify's refusal is off here.
        const once = { rateLimitRetries: 0 };
        await runWrite(() => client.invoiceItems.delete({ workspaceId: "w", invoiceId: "i", order: "1" } as never), once);
        await runWrite(() => client.balanceAssignment.updateBalanceAssignment(
            { workspaceId: "w", balanceAssignmentId: "a", userId: "u", policyId: "p", balanceChange: 2 } as never), once);
        await runWrite(() => client.timeEntries.create({ workspaceId: "w", start: "2026-01-01T00:00:00Z" } as never), once);
        expect(fetch).toHaveBeenCalledTimes(3);
    });

    it.each([
        ["possibly-committed", "the first attempt may have applied it", () => reply(503, { message: "Service unavailable." })],
        ["refused", "Clockify refused the first attempt", () => refused()],
    ])("reads a repeated write as %s when the repeat never connects and %s", async (status, _why, answer) => {
        const refusedConnection = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
        const fetch = vi.fn<typeof globalThis.fetch>()
            .mockImplementationOnce(async () => answer())
            .mockImplementationOnce(async () => { throw new TypeError("fetch failed", { cause: refusedConnection }); });
        const client = new ClockifyApiClient({ apiKey: "k", fetch, maxRetries: 1, retryMutationMethods: true });
        const outcome = await runWrite(() => client.tags.update(update));
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(outcome.status).toBe(status);
        const first = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => { throw new TypeError("fetch failed", { cause: refusedConnection }); });
        const never = await runWrite(() => new ClockifyApiClient({ apiKey: "k", fetch: first, maxRetries: 0, retryMutationMethods: true }).tags.update(update));
        expect(never.status).toBe("refused");
    });

    it("sends an isolated observed-safe PUT twice with the matching token, once with any other", async () => {
        const sent = async (token: "apiKey" | "addon", spec: OperationSpec, optIn = true) => {
            const bodies: string[] = [];
            const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
                bodies.push(await (input as Request).text());
                return bodies.length === 1 ? refused() : reply(200, { id: "t" });
            });
            const options = { baseUrl: "https://api.clockify.me/api/v1", fetch, ...(token === "apiKey" ? { apiKey: "k" } : { addonToken: "a" }) };
            const client = new ClockifyApiClient(options);
            await request(Reflect.get(client, "_options"), spec, { retryMutationMethods: optIn, maxRetries: 2 }).catch(() => undefined);
            expect(new Set(bodies).size).toBe(1);
            return fetch.mock.calls.length;
        };
        expect(await sent("apiKey", harmlessPut())).toBe(2);
        expect(await sent("apiKey", harmlessPut(), false)).toBe(1);
        expect(await sent("addon", harmlessPut())).toBe(1);
        expect(await sent("apiKey", harmlessPut({ operationId: undefined }))).toBe(1);
        expect(await sent("apiKey", harmlessPut({ repeat: "unsafe" }))).toBe(1);
        expect(await sent("apiKey", { ...harmlessPut(), method: "POST", effect: "create" })).toBe(1);
    });

    it.each(["POST", "PATCH", "PROPFIND"])("never retries %s after a rate-limit reply", async (method) => {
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

    it("keeps a 429 JSON reply classifiable without a content-type, as Clockify's refusal", async () => {
        const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(JSON.stringify(CLOCKIFY_REFUSAL), { status: 429 }));
        const client = new ClockifyApiClient({ apiKey: "k", fetch, maxRetries: 0 });
        const outcome = await runWrite(() => client.tags.update(update), { rateLimitRetries: 0 });
        expect(outcome).toMatchObject({ status: "refused", reason: { kind: "rate-limited" }, statusCode: 429 });
        expect(fetch).toHaveBeenCalledOnce();
    });
});

describe("runWrite above the loops", () => {
    it("resends a typed write after Clockify's own 429 only, with the same bytes, and never after a proxy 429", async () => {
        const bodies: string[] = [];
        const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
            bodies.push(await (input as Request).text());
            return bodies.length === 1 ? refused() : reply(200, { id: "t", name: update.name });
        });
        const client = new ClockifyApiClient({ apiKey: "k", fetch });
        await expect(runWrite(() => client.tags.create({ workspaceId: "w", name: update.name })))
            .resolves.toMatchObject({ status: "created" });
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(new Set(bodies).size).toBe(1);
        const proxy = vi.fn<typeof globalThis.fetch>(async () => reply(429, { message: "Rate exceeded" }));
        const behind = new ClockifyApiClient({ apiKey: "k", fetch: proxy });
        await expect(runWrite(() => behind.tags.create({ workspaceId: "w", name: update.name })))
            .resolves.toMatchObject({ status: "possibly-committed", cause: "rate-limited" });
        expect(proxy).toHaveBeenCalledOnce();
    });
});

describe("nested generated and composed budgets", () => {
    it("sends an opted-in write once under both loops and keeps the bytes", async () => {
        const bodies: string[] = [];
        const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
            if (!(input instanceof Request)) throw new Error("Expected a Request");
            bodies.push(await input.text());
            return refused();
        });
        const client = createClockifyClient({ apiKey: "k", fetch, retryPolicy: policy });
        // The transport never repeats an unsafe write; runWrite's own resend after Clockify's refusal is off here.
        const outcome = await runWrite(() => client.balanceAssignment.updateBalanceAssignment(unsafeUpdate, mutationOptions), { rateLimitRetries: 0 });
        expect(outcome).toMatchObject({ status: "refused", statusCode: 429, reason: { kind: "rate-limited", sends: 1 } });
        expect(fetch).toHaveBeenCalledOnce();
        expect(bodies[0]).toContain('"balanceChange":2');
    });

    it.each([
        [{ maxRetries: 1 }, { maxRetries: 1 }, 2],
        [{ maxRetries: 3 }, { maxRetries: 1 }, 2],
        [{ maxRetries: 1 }, {}, 2],
        [{ maxRetries: 3 }, {}, 4],
        [{ maxRetries: 0 }, { maxRetries: 0 }, 1],
    ] as const)("spends one budget for a read: inner %j, per call %j", async (inner, call, sends) => {
        const fetch = vi.fn<typeof globalThis.fetch>(async () => reply(503));
        const client = createClockifyClient({ apiKey: "k", fetch, retryPolicy: { ...policy, retryableMethods: ["GET"], ...inner } });
        await expect(client.tags.list({ workspaceId: "w" }, call)).rejects.toMatchObject({ statusCode: 503 });
        expect(fetch).toHaveBeenCalledTimes(sends);
    });

    it("spends one budget for a report POST, which is a read", async () => {
        const fetch = vi.fn<typeof globalThis.fetch>(async () => refused());
        const client = createClockifyClient({ apiKey: "k", fetch, retryPolicy: { ...policy, retryableMethods: ["GET"], maxRetries: 1 } });
        await expect(client.reports.detailed({ workspaceId: "w", dateRangeStart: "2026-01-01T00:00:00Z", dateRangeEnd: "2026-01-02T00:00:00Z" } as never, { maxRetries: 1 }))
            .rejects.toMatchObject({ statusCode: 429 });
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    it.each([
        ["a server error", async () => reply(503), "server-error"],
        ["a proxy limit", async () => reply(429, "proxy"), "rate-limited"],
        ["a network error", async () => { throw new TypeError("lost"); }, "io"],
        ["a redirect", async () => new Response(null, { status: 307 }), "redirect"],
    ] as const)("sends a write once when %s is the only answer", async (_, last, cause) => {
        const fetch = vi.fn<typeof globalThis.fetch>().mockImplementationOnce(last).mockResolvedValueOnce(reply(200));
        const client = createClockifyClient({ apiKey: "k", fetch, retryPolicy: policy });
        const result = await runWrite(() => client.balanceAssignment.updateBalanceAssignment(unsafeUpdate, mutationOptions));
        expect(result).toMatchObject({ status: "possibly-committed", cause });
        expect(fetch).toHaveBeenCalledOnce();
    });

    it.each(["headers", "rate limit body"] as const)("ends a write that times out waiting for %s", async (stage) => {
        vi.useFakeTimers();
        const cancel = vi.fn();
        const fetch = vi.fn<typeof globalThis.fetch>(async () => stage === "headers"
            ? new Promise<Response>(() => {})
            : new Response(new ReadableStream({ cancel }), { status: 429 }));
        const client = createClockifyClient({ apiKey: "k", fetch, retryPolicy: policy });
        const result = runWrite(() => client.balanceAssignment.updateBalanceAssignment(unsafeUpdate, { ...mutationOptions, timeoutInSeconds: 1 }));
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
        const result = runWrite(() => client.balanceAssignment.updateBalanceAssignment(unsafeUpdate, mutationOptions));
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
        const result = await runWrite(() => client.balanceAssignment.updateBalanceAssignment(unsafeUpdate, mutationOptions));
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
        const result = await runWrite(() => client.balanceAssignment.updateBalanceAssignment(unsafeUpdate, mutationOptions));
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
