import { describe, expect, expectTypeOf, it, vi } from "vitest";

import { policy } from "../behavior.js";
import { boundedFetch, ResponseTooLargeError } from "../bounded-fetch.js";
import { createClockifyClient } from "../create-client.js";
import { ensureTag } from "../ensure.js";
import { classifyWriteOutcome, ClockifyResponseDecodeError, RateLimitError } from "../errors.js";
import { RedirectNotAllowedError } from "../internal/redirect-not-allowed-error.js";
import { createClockifyLag } from "../lag.js";
import { toOperationErrorReceipt } from "../operation-receipt.js";
import { callOperation } from "../operations.js";
import { planGuard } from "../plan-guard.js";
import { createRequestPacer } from "../rate-limit.js";
import { ClockifyApiError, ClockifyApiTimeoutError } from "../src/errors/index.js";
import { resendRefusedWrite, resolveUncertainWrite, runWrite, type ReadbackOutcome, type WriteOutcome } from "../write-outcome.js";

const tag = { id: "tag-1", name: "marker" };
const request = { workspaceId: "workspace", name: tag.name };
const absent = { status: "absent" } as const;
const found = { status: "found", value: tag } as const;
const lost = new TypeError("connection lost");
const incomplete = { status: "unreadable", reason: "repeated page", error: lost } as const;

function markerSearch() {
    const waits: number[] = [];
    const lag = createClockifyLag({ sleep: async (ms) => { waits.push(ms); } });
    const write = vi.fn<() => Promise<typeof tag>>().mockRejectedValue(lost);
    const readBack = vi.fn<() => Promise<ReadbackOutcome<typeof tag>>>();
    return { waits, lag, write, readBack };
}

describe("runWrite", () => {
    it("returns the original record without a search on success", async () => {
        const { waits, lag, write, readBack } = markerSearch();
        write.mockResolvedValue(tag);
        const outcome = await runWrite(write, { readBack, lag });
        expectTypeOf(outcome).toEqualTypeOf<
            Exclude<WriteOutcome<typeof tag>, { status: "possibly-committed" }> | ReadbackOutcome<typeof tag>
        >();
        expect(outcome).toEqual({ status: "created", value: tag });
        expect(readBack).not.toHaveBeenCalled();
        expect(waits).toEqual([]);
        expect(write).toHaveBeenCalledOnce();
    });

    it("accepts a custom ID or an explicitly ID-less operation", async () => {
        const value = { tagId: "nested" };
        const result = await runWrite(async () => value, { extractId: (v) => v.tagId });
        expectTypeOf(result).toEqualTypeOf<WriteOutcome<typeof value>>();
        expect(result).toEqual({ status: "created", value });
        await expect(runWrite(async () => undefined, { extractId: false }))
            .resolves.toEqual({ status: "created", value: undefined });
    });

    it.each([{}, { id: "" }, { id: "   " }, { id: 17 }, { id: null }])(
        "treats a 201 without a usable ID as uncertain (%j)", async (record) => {
            const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(record, { status: 201 }));
            const client = createClockifyClient({ apiKey: "k", fetch });
            const create = () => client.tags.create(request);
            const result = await runWrite(create);
            expectTypeOf(result).toEqualTypeOf<WriteOutcome<Awaited<ReturnType<typeof create>>>>();
            expect(result).toMatchObject({ status: "possibly-committed", cause: "missing-id", statusCode: 201 });
            expect(fetch).toHaveBeenCalledOnce();
        },
    );

    it("keeps an ID extractor failure separate from a refused create", async () => {
        const error = new Error("invalid shape");
        const outcome = await runWrite(async () => tag, { extractId: () => { throw error; } });
        expect(outcome).toEqual({ status: "possibly-committed", cause: "unreadable-response", error });
    });

    it.each([null, undefined, "", "{malformed"])("treats an unreadable result (%j) as uncertain", async (value) => {
        await expect(runWrite(async () => value)).resolves.toMatchObject({
            status: "possibly-committed", cause: "unreadable-response",
        });
    });

    it.each([
        [400, "invalid_request"],
        [401, "auth_or_permission"],
        [403, "auth_or_permission"],
        [404, "not_found"],
        [409, "conflict"],
    ] as const)("keeps the SDK code and Clockify's reason after HTTP %i, but no proof of non-application (AM-4)", async (statusCode, code) => {
        const error = new ClockifyApiError({ statusCode, body: { code: 501, message: "refused" } });
        const write = vi.fn<() => Promise<typeof tag>>().mockRejectedValue(error);
        await expect(runWrite(write)).resolves.toEqual({
            status: "possibly-committed", cause: "error-reply", statusCode, code, serverCode: "501", error,
        });
        const { waits, lag, readBack } = markerSearch();
        readBack.mockResolvedValue({ status: "absent" });
        await expect(runWrite(write, { lag, readBack })).resolves.toEqual({ status: "absent" });
        expect(readBack).toHaveBeenCalled();
        expect(waits.length).toBeGreaterThan(0);
        expect(write).toHaveBeenCalledTimes(2);
    });

    it.each(["Too many requests!", "Too many requests"])("reports Clockify's own 429 (%s) and its delay as a refusal when no resend is allowed", async (message) => {
        const error = new RateLimitError({
            statusCode: 429, body: { message }, rawResponse: new Response(null, { headers: { "Retry-After": "3" } }),
        });
        const write = vi.fn<() => Promise<typeof tag>>().mockRejectedValue(error);
        await expect(runWrite(write, { rateLimitRetries: 0 })).resolves.toEqual({
            status: "refused", reason: { kind: "rate-limited", sends: 1, retryAfterMs: 3000 }, statusCode: 429, error,
        });
        expect(write).toHaveBeenCalledOnce();
    });

    it.each(["Too many requests!", "Too many requests"])("sends a write Clockify refused for its rate limit (%s) again, checking before each resend", async (message) => {
        vi.useFakeTimers();
        try {
            const refusal = () => new ClockifyApiError({ statusCode: 429, body: { message, code: 429 } });
            const write = vi.fn<() => Promise<typeof tag>>()
                .mockRejectedValueOnce(refusal()).mockRejectedValueOnce(refusal()).mockResolvedValueOnce(tag);
            const beforeResend = vi.fn();
            const pending = runWrite(write, { beforeResend, random: () => 0 });
            await vi.advanceTimersByTimeAsync(999);
            expect(write).toHaveBeenCalledOnce();
            await vi.advanceTimersByTimeAsync(1);
            expect(write).toHaveBeenCalledTimes(2);
            await vi.advanceTimersByTimeAsync(2_000);
            await expect(pending).resolves.toEqual({ status: "created", value: tag });
            expect(write).toHaveBeenCalledTimes(3);
            expect(beforeResend).toHaveBeenCalledTimes(2);
        } finally {
            vi.useRealTimers();
        }
    });

    it("doubles the pause up to ten times its base, honours Retry-After up to the cap and stops after ten resends", async () => {
        const { refusalPauseMs } = await import("../write-outcome.js");
        const none = () => 0;
        expect([0, 1, 2, 3, 4, 9].map((n) => refusalPauseMs(n, undefined, none))).toEqual([1_000, 2_000, 4_000, 8_000, 10_000, 10_000]);
        expect(refusalPauseMs(5, 3_000, none)).toBe(3_000);
        expect(refusalPauseMs(0, 600_000, none)).toBe(60_000);
        vi.useFakeTimers();
        try {
            const error = new ClockifyApiError({ statusCode: 429, body: { message: "Too many requests!" } });
            const write = vi.fn<() => Promise<typeof tag>>().mockRejectedValue(error);
            const pending = runWrite(write);
            await vi.runAllTimersAsync();
            await expect(pending).resolves.toEqual({
                status: "refused", reason: { kind: "rate-limited", sends: 11 }, statusCode: 429, error,
            });
            expect(write).toHaveBeenCalledTimes(11);
        } finally {
            vi.useRealTimers();
        }
    });

    it("adds a jitter of up to half the base pause, drawn from the injected random source", async () => {
        const { refusalPauseMs } = await import("../write-outcome.js");
        expect(refusalPauseMs(0, undefined, () => 0.5)).toBe(1_250);
        expect(refusalPauseMs(0, undefined, () => 0.999)).toBe(1_499);
        expect(refusalPauseMs(4, undefined, () => 0.5)).toBe(12_500);
        expect(refusalPauseMs(0, 3_000, () => 0.5)).toBe(3_750);
        expect(refusalPauseMs(0, 600_000, () => 0.5)).toBe(75_000);
        // An out-of-range draw is held to 0..1, so the pause never shrinks below its base nor passes 1.5 times it.
        expect([-1, 7, Number.NaN].map((draw) => refusalPauseMs(1, undefined, () => draw))).toEqual([2_000, 3_000, 2_000]);
        for (let i = 0; i < 50; i++) {
            const pause = refusalPauseMs(2);
            expect(pause).toBeGreaterThanOrEqual(4_000);
            expect(pause).toBeLessThanOrEqual(6_000);
        }
        vi.useFakeTimers();
        try {
            const write = vi.fn<() => Promise<typeof tag>>()
                .mockRejectedValueOnce(new ClockifyApiError({ statusCode: 429, body: { message: "Too many requests!" } }))
                .mockResolvedValueOnce(tag);
            const pending = runWrite(write, { random: () => 0.5 });
            await vi.advanceTimersByTimeAsync(1_249);
            expect(write).toHaveBeenCalledOnce();
            await vi.advanceTimersByTimeAsync(1);
            await expect(pending).resolves.toEqual({ status: "created", value: tag });
        } finally {
            vi.useRealTimers();
        }
    });

    it("resendRefusedWrite is the same loop for any writer: it resolves, or rejects with the last error", async () => {
        vi.useFakeTimers();
        try {
            const refusal = new ClockifyApiError({ statusCode: 429, body: { message: "Too many requests" } });
            const send = vi.fn<() => Promise<string>>().mockRejectedValueOnce(refusal).mockResolvedValueOnce("ok");
            const beforeResend = vi.fn();
            const sent = resendRefusedWrite(send, { beforeResend, random: () => 0 });
            await vi.advanceTimersByTimeAsync(1_000);
            await expect(sent).resolves.toBe("ok");
            expect([send.mock.calls.length, beforeResend.mock.calls.length]).toEqual([2, 1]);

            const other = new ClockifyApiError({ statusCode: 429, body: { message: "Rate exceeded" } });
            const once = vi.fn<() => Promise<string>>().mockRejectedValue(other);
            await expect(resendRefusedWrite(once)).rejects.toBe(other);
            expect(once).toHaveBeenCalledOnce();

            // A caller's own refusal test, and a deadline the pause would pass: the refusal stands, unsent again.
            const own = new Error("own refusal");
            const custom = vi.fn<() => Promise<string>>().mockRejectedValue(own);
            const refusalOf = (error: unknown) => error === own ? { retryAfterMs: 5_000 } : undefined;
            await expect(resendRefusedWrite(custom, { refusal: refusalOf, deadline: Date.now() + 4_000, random: () => 0 })).rejects.toBe(own);
            expect(custom).toHaveBeenCalledOnce();
            const bounded = resendRefusedWrite(custom, { refusal: refusalOf, rateLimitRetries: 2, random: () => 0 });
            const settled = expect(bounded).rejects.toBe(own);
            await vi.advanceTimersByTimeAsync(10_000);
            await settled;
            expect(custom).toHaveBeenCalledTimes(4);
        } finally {
            vi.useRealTimers();
        }
    });

    it("stops at the fence: what beforeResend throws ends the write without another send", async () => {
        const fenced = new Error("lease lost");
        const write = vi.fn<() => Promise<typeof tag>>()
            .mockRejectedValue(new ClockifyApiError({ statusCode: 429, body: { message: "Too many requests" } }));
        const ac = new AbortController();
        await expect(runWrite(write, { beforeResend: () => { throw fenced; }, rateLimitRetries: 1, signal: ac.signal, random: () => 0, readBack: async () => absent }))
            .rejects.toBe(fenced);
        expect(write).toHaveBeenCalledOnce();
        ac.abort();
        await expect(runWrite(write, { signal: ac.signal })).resolves.toMatchObject({ status: "refused", reason: { kind: "rate-limited", sends: 1 } });
        expect(write).toHaveBeenCalledTimes(2);
        await expect(runWrite(write, { rateLimitRetries: -1 })).rejects.toThrow(RangeError);
    });

    it.each([
        ["the call is cancelled", (stop: AbortController) => { stop.abort(); }],
        ["the deadline passes", () => { vi.setSystemTime(Date.now() + 5_000); }],
    ])("sends nothing more when %s while beforeResend runs, and the refusal stands", async (_name, meanwhile) => {
        vi.useFakeTimers();
        try {
            const write = vi.fn<() => Promise<typeof tag>>()
                .mockRejectedValue(new ClockifyApiError({ statusCode: 429, body: { message: "Too many requests" } }));
            const stop = new AbortController();
            const outcome = runWrite(write, {
                beforeResend: async () => { meanwhile(stop); }, signal: stop.signal, deadline: Date.now() + 5_000, random: () => 0,
            });
            await vi.advanceTimersByTimeAsync(1_000);
            await expect(outcome).resolves.toMatchObject({ status: "refused", reason: { kind: "rate-limited", sends: 1 } });
            expect(write).toHaveBeenCalledOnce();
        } finally {
            vi.useRealTimers();
        }
    });

    it.each([
        ["a 429 with another message", new ClockifyApiError({ statusCode: 429, body: { message: "Rate exceeded" } })],
        ["a 429 without a body", new RateLimitError({ statusCode: 429 })],
        ["a 429 with Clockify's text as plain text", new ClockifyApiError({ statusCode: 429, body: "Too many requests!" })],
        ["a 503", new ClockifyApiError({ statusCode: 503, body: { message: "Too many requests!" } })],
        ["a timeout", new ClockifyApiTimeoutError("timeout", { statusCode: 429 })],
    ] as const)("never resends after %s", async (_name, error) => {
        const write = vi.fn<() => Promise<typeof tag>>().mockRejectedValue(error);
        await expect(runWrite(write)).resolves.toMatchObject({ status: "possibly-committed" });
        expect(write).toHaveBeenCalledOnce();
    });

    it("records a failure before dispatch with status zero", async () => {
        const error = RedirectNotAllowedError.followNotAllowed();
        await expect(runWrite(() => { throw error; })).resolves.toEqual({
            status: "refused", reason: { kind: "not-sent" }, statusCode: 0, error,
        });
    });

    it.each([
        [new ClockifyApiTimeoutError("timeout", { statusCode: 201 }), "timeout", 201],
        [new DOMException("timeout", "TimeoutError"), "timeout", undefined],
        [new ClockifyApiError({ cause: lost }), "io", undefined],
        [lost, "io", undefined],
        [new ClockifyApiError({ statusCode: 503 }), "server-error", 503],
        [RedirectNotAllowedError.blockedResponse(307), "redirect", 307],
        [new ClockifyApiError({ statusCode: 302 }), "redirect", 302],
        [new ResponseTooLargeError(20), "body-too-large", undefined],
        [new ClockifyApiError({ statusCode: 429, body: { message: "Proxy" } }), "rate-limited", 429],
        [new RateLimitError({ statusCode: 429 }), "rate-limited", 429],
        [new ClockifyResponseDecodeError({ statusCode: 201 }), "unreadable-response", 201],
    ] as const)("returns the original error (%s) as %s without replay", async (error, cause, statusCode) => {
        const write = vi.fn<() => Promise<typeof tag>>().mockRejectedValue(error);
        const outcome = await runWrite(write);
        expect(outcome).toEqual({
            status: "possibly-committed", cause, error, ...(statusCode === undefined ? {} : { statusCode }),
        });
        expect(write).toHaveBeenCalledOnce();
    });

    it.each([true, false])("preserves a bounded response failure through the typed client (declared length %s)", async (declared) => {
        const headers = new Headers({ "content-type": "application/json" });
        if (declared) headers.set("content-length", "42");
        const upstream = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(tag), { status: 200, headers }));
        const client = createClockifyClient({
            apiKey: "k", fetch: boundedFetch({ fetch: upstream, maxResponseBytes: 2 }), retryMutationMethods: true,
        });
        const result = await runWrite(() => client.tags.update({ ...request, tagId: tag.id, archived: false }));
        expect(result).toMatchObject({ status: "possibly-committed", cause: "body-too-large", statusCode: 200 });
        if (result.status !== "possibly-committed") throw new Error("Expected an uncertain write");
        expect(result.error).toBeInstanceOf(ResponseTooLargeError);
        expect(classifyWriteOutcome(result.error)).toBe("possibly-committed");
        expect(toOperationErrorReceipt("tags.update", result.error, [], { write: true }).replaySafe).toBe(false);
        expect(upstream).toHaveBeenCalledOnce();
    });
});

type Client = ReturnType<typeof createClockifyClient>;

describe("a write that the SDK rejects before it sends anything", () => {
    const outcomeOf = async (write: (client: Client) => PromiseLike<unknown>, options: Parameters<typeof createClockifyClient>[0]) => {
        const { waits, lag, readBack } = markerSearch();
        const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json(tag, { status: 201 }));
        const client = createClockifyClient({ fetch, ...options } as Parameters<typeof createClockifyClient>[0]);
        const outcome = await runWrite(async () => await write(client) as typeof tag, { readBack, lag });
        expect(fetch).not.toHaveBeenCalled();
        expect(readBack).not.toHaveBeenCalled();
        expect(waits).toEqual([]);
        expect(outcome).toMatchObject({ status: "refused", reason: { kind: "not-sent" }, statusCode: 0 });
        const { error } = outcome as { error: unknown };
        expect(classifyWriteOutcome(error)).toBe("definitely-failed");
        expect(toOperationErrorReceipt("write", error, [], { write: true })).toMatchObject({ replaySafe: true });
        return error;
    };
    const raw = { method: "POST", body: "{}" };

    it.each<[string, (client: Client) => PromiseLike<unknown>, string]>([
        ["a missing path parameter", (c) => c.tags.create({ workspaceId: undefined as never, name: "a" }), "workspaceId"],
        ["an empty path parameter", (c) => c.tasks.create({ workspaceId: "w", projectId: "", name: "a" }), "projectId"],
        ["a bad timeout", (c) => c.tags.create(request, { timeoutInSeconds: NaN }), "timeoutInSeconds"],
        ["a bad retry count", (c) => c.tags.create(request, { maxRetries: -1 }), "maxRetries"],
        ["a header that HTTP does not allow", (c) => c.tags.create(request, { headers: { "X-A": "a\nb" } }), "X-A"],
        ["a body that is not JSON", (c) => c.tags.create({ ...request, name: 1n as never }), "BigInt"],
        ["a raw write to another host", (c) => c.fetch("https://example.com/x", raw), "cross-origin"],
        ["a raw write with a bad timeout", (c) => c.fetch("/workspaces/w/tags", raw, { timeoutInSeconds: 0 }), "timeoutInSeconds"],
    ])("is refused at once for %s", async (_name, write, text) => {
        expect(String(await outcomeOf(write, { apiKey: "k" }))).toContain(text);
    });

    it("is refused at once when the add-on token cannot be supplied", async () => {
        const down = new Error("token store is down");
        const addonToken = () => Promise.reject(down);
        expect(await outcomeOf((c) => c.tags.create(request), { addonToken })).toBe(down);
    });

    it.each<[string, (client: Client) => PromiseLike<unknown>]>([
        ["callOperation", async (c) => callOperation(c, "tags.create", { workspaceId: "w", body: { nam: "a" } })],
        ["callOperation with an unknown name", async (c) => callOperation(c, "tags.creat" as never, { workspaceId: "w" })],
    ])("is refused at once by %s", async (_name, write) => {
        await outcomeOf(write, { apiKey: "k" });
    });

    it("is refused by planGuard.call for a body that does not fit the operation", async () => {
        const sent: string[] = [];
        const client = createClockifyClient({ apiKey: "k", fetch: async (input, init) => {
            sent.push(new Request(input, init).method);
            return Response.json({ id: "w", featureSubscriptionType: "ENTERPRISE_2026", features: [], workspaceSettings: {} });
        } });
        const outcome = await runWrite(async () => planGuard(client, "w").call("tags.create", { body: { nam: "a" } }));
        expect(outcome).toMatchObject({ status: "refused", reason: { kind: "not-sent" }, statusCode: 0 });
        expect(sent).toEqual(["GET"]);
    });

    it.each<[string, (client: Client) => PromiseLike<unknown>]>([
        ["a typed write", (c) => c.tags.create(request)],
        ["a raw write", (c) => c.fetch("/workspaces/w/tags", raw)],
    ])("is refused when the queue of the pacer is full (%s)", async (_name, write) => {
        const sent = vi.fn<typeof fetch>(() => new Promise(() => undefined));
        const pacer = createRequestPacer({ requestsPerSecond: 0.001, fetch: sent });
        for (let i = 0; i <= policy.retry.queue; i++) void pacer.fetch("https://example.com/").catch(() => undefined);
        expect(pacer.stats().waiting).toBe(policy.retry.queue);
        const outcome = await runWrite(async () => await write(createClockifyClient({ apiKey: "k", maxRetries: 0, fetch: pacer.fetch })));
        expect(outcome).toMatchObject({ status: "refused", reason: { kind: "not-sent" }, statusCode: 0 });
        expect(String((outcome as { error: unknown }).error)).toContain("Pacer queue full");
        expect(sent).toHaveBeenCalledOnce();
    });

    it("stays uncertain when the queue is full only for the repeat of a write that got a 503", async () => {
        const pacer = createRequestPacer({ requestsPerSecond: 0.001, fetch: () => new Promise(() => undefined) });
        for (let i = 0; i <= policy.retry.queue; i++) void pacer.fetch("https://example.com/").catch(() => undefined);
        const answers = [new Response(null, { status: 503, headers: { "Retry-After": "0" } })];
        const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => answers.shift() ?? await pacer.fetch(input, init));
        const client = createClockifyClient({ apiKey: "k", maxRetries: 1, retryMutationMethods: true, fetch });
        const outcome = await runWrite(async () => await client.tags.delete({ workspaceId: "w", tagId: "t" }), { extractId: false });
        expect(outcome).toMatchObject({ status: "possibly-committed" });
        expect(String((outcome as { error: unknown }).error)).toContain("Pacer queue full");
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    it("stays uncertain when a transport sends the write itself after the pacer refused it", async () => {
        const pacer = createRequestPacer({ requestsPerSecond: 0.001, fetch: () => new Promise(() => undefined) });
        for (let i = 0; i <= policy.retry.queue; i++) void pacer.fetch("https://example.com/").catch(() => undefined);
        const client = createClockifyClient({ apiKey: "k", maxRetries: 0, fetch: async (input, init) => {
            await pacer.fetch(input, init).catch(() => undefined);
            throw lost;
        } });
        await expect(runWrite(() => client.tags.create(request))).resolves.toMatchObject({ status: "possibly-committed" });
    });

    it("does not take an abort as proof, because one reason can belong to a call that was sent", async () => {
        const client = createClockifyClient({ apiKey: "k", fetch: async () => Response.json(tag) });
        const abortSignal = AbortSignal.abort(new Error("stop everything"));
        const outcome = await runWrite(() => client.tags.create(request, { abortSignal }));
        expect(outcome).toMatchObject({ status: "possibly-committed" });
    });
});

describe("a raw write with client.fetch", () => {
    const post = { method: "POST", body: "{}" };
    const refusal = () => Response.json({ message: "Too many requests!" }, { status: 429, headers: { "Retry-After": "0" } });
    const rawClient = (...answers: Response[]) => {
        const fetch = vi.fn<typeof globalThis.fetch>(async () => answers.shift()!);
        return { fetch, send: () => createClockifyClient({ apiKey: "k", fetch }).fetch("/workspaces/w/tags", post) };
    };

    it("is created when the answer is ok, and the caller reads the body", async () => {
        const { send } = rawClient(Response.json(tag, { status: 201 }));
        const outcome = await runWrite(send);
        expect(outcome.status).toBe("created");
        await expect((outcome as { value: Response }).value.json()).resolves.toEqual(tag);
    });

    it("is found by a search that answers with a raw response, and still checks one that failed", async () => {
        const { lag } = markerSearch();
        const readBack = async () => ({ status: "found", value: Response.json(tag) }) as const;
        await expect(runWrite(rawClient(new Response(null, { status: 503 })).send, { readBack, lag })).resolves.toMatchObject({ status: "found" });
        const failed = async () => ({ status: "found", value: new Response(null, { status: 503 }) }) as const;
        await expect(runWrite(rawClient(new Response(null, { status: 503 })).send, { readBack: failed, lag })).resolves.toMatchObject({ status: "unreadable" });
    });

    it("is sent again by resendRefusedWrite while Clockify refuses it for its rate limit", async () => {
        const { fetch, send } = rawClient(refusal(), Response.json(tag, { status: 201 }));
        await expect(resendRefusedWrite(send)).resolves.toMatchObject({ status: 201 });
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    it("resolves with the last refusal, still readable, and does not resend another 429", async () => {
        const refused = rawClient(refusal(), refusal());
        const last = await resendRefusedWrite(refused.send, { rateLimitRetries: 1 });
        expect(refused.fetch).toHaveBeenCalledTimes(2);
        await expect(last.json()).resolves.toEqual({ message: "Too many requests!" });
        const other = rawClient(Response.json({ message: "slow down" }, { status: 429 }));
        await expect(resendRefusedWrite(other.send)).resolves.toMatchObject({ status: 429 });
        expect(other.fetch).toHaveBeenCalledOnce();
    });
});

describe("readback by marker", () => {
    it.each([found, incomplete])("ends after the first $status result", async (first) => {
        const { waits, lag, write, readBack } = markerSearch();
        readBack.mockResolvedValueOnce(first);
        await expect(runWrite(write, { readBack, lag })).resolves.toBe(first);
        expect(waits).toEqual([policy.lag.uncertainCreate]);
        expect(readBack).toHaveBeenCalledOnce();
        expect(write).toHaveBeenCalledOnce();
    });

    it.each([absent, found, incomplete])("never sends a second write after an empty search followed by $status", async (second) => {
        const { waits, lag, write, readBack } = markerSearch();
        readBack.mockResolvedValueOnce(absent).mockResolvedValueOnce(second);
        await expect(runWrite(write, { readBack, lag })).resolves.toBe(second);
        expect(waits).toEqual([policy.lag.uncertainCreate, policy.lag.absence]);
        expect(readBack).toHaveBeenCalledTimes(2);
        expect(write).toHaveBeenCalledOnce();
    });

    it("reads a successful create with an empty ID back by marker", async () => {
        const { lag, write, readBack } = markerSearch();
        write.mockResolvedValueOnce({ ...tag, id: "  " });
        readBack.mockResolvedValueOnce(found);
        await expect(runWrite(write, { lag, readBack })).resolves.toBe(found);
        expect(write).toHaveBeenCalledOnce();
    });

    it("keeps a failed second search unreadable", async () => {
        const { lag, readBack } = markerSearch();
        readBack.mockResolvedValueOnce(absent).mockRejectedValueOnce(lost);
        await expect(resolveUncertainWrite(readBack, { lag })).resolves.toMatchObject({ status: "unreadable", error: lost });
        expect(readBack).toHaveBeenCalledTimes(2);
    });

    it("never adopts a marker on a record without a usable ID", async () => {
        const { lag, readBack } = markerSearch();
        readBack.mockResolvedValueOnce({ status: "found", value: { ...tag, id: "" } });
        await expect(resolveUncertainWrite(readBack, { lag })).resolves.toMatchObject({ status: "unreadable", reason: "missing-id" });
        expect(readBack).toHaveBeenCalledOnce();
    });

    it("returns unreadable on an interrupted wait without a second search or a new write", async () => {
        const controller = new AbortController();
        const { write, readBack } = markerSearch();
        readBack.mockResolvedValue(absent);
        const lag = createClockifyLag({ signal: controller.signal, sleep: async (ms) => {
            if (ms === policy.lag.absence) controller.abort("stop");
        } });
        await expect(runWrite(write, { lag, readBack })).resolves.toMatchObject({ status: "unreadable", error: "stop" });
        expect(write).toHaveBeenCalledOnce();
        expect(readBack).toHaveBeenCalledOnce();
    });

    it("does not turn an uncertain ensureTag create into another create", async () => {
        const create = vi.fn<() => Promise<typeof tag>>().mockRejectedValue(new ClockifyApiError({ statusCode: 503 }));
        const list = vi.fn().mockResolvedValue([]);
        const { lag, readBack } = markerSearch();
        readBack.mockResolvedValue(absent);
        const result = await runWrite(async () => (await ensureTag({ name: tag.name, list, create })).entity, { lag, readBack });
        expect(result).toBe(absent);
        expect(list).toHaveBeenCalledOnce();
        expect(create).toHaveBeenCalledOnce();
    });
});

describe("response evidence for a write", () => {
    it.each([
        new ClockifyApiError({ statusCode: 429, body: { message: "Too many requests!" } }),
        new ClockifyResponseDecodeError({ statusCode: 400 }),
        new ClockifyApiTimeoutError("other attempt", { statusCode: 400 }),
        new ResponseTooLargeError(1, 400),
    ])("keeps the 201 when the stream supplies a different SDK error (%s)", async (cause) => {
        const fetch = vi.fn(async () => new Response(new ReadableStream({
            start(stream) { stream.error(cause); },
        }), { status: 201 }));
        const client = createClockifyClient({ apiKey: "k", fetch });
        const result = await runWrite(() => client.tags.create(request));
        expect(result).toMatchObject({
            status: "possibly-committed", statusCode: 201,
            error: { statusCode: 201, rawResponse: { status: 201 }, cause },
        });
        expect(fetch).toHaveBeenCalledOnce();
    });

    it("keeps the outer 201 when inspecting a stream chunk throws a refusal", async () => {
        const cause = new ClockifyApiError({ statusCode: 429, body: { message: "Too many requests!" } });
        const chunk = Object.defineProperty(Uint8Array.of(1), "byteLength", { get() { throw cause; } });
        const fetch = async () => new Response(new ReadableStream({
            start(stream) { stream.enqueue(chunk); stream.close(); },
        }), { status: 201 });
        const client = createClockifyClient({ apiKey: "k", fetch });
        await expect(runWrite(() => client.tags.create(request))).resolves.toMatchObject({
            status: "possibly-committed", statusCode: 201, error: { rawResponse: { status: 201 }, cause },
        });
    });

    it.each(["strict", "tolerant"] as const)("rejects corrupt UTF-8 in a %s 201 response", async (jsonDecoding) => {
        const bytes = Uint8Array.of(...new TextEncoder().encode('{"id":"abc'), 255, 34, 125);
        const fetch = async () => new Response(bytes, { status: 201, headers: { "content-type": "application/json" } });
        const client = createClockifyClient({ apiKey: "k", fetch });
        const result = await runWrite(() => client.tags.create(request, { jsonDecoding }));
        expect(result).toMatchObject({
            status: "possibly-committed", cause: "unreadable-response", statusCode: 201,
            error: expect.any(ClockifyResponseDecodeError),
        });
    });

    it("uses a custom ID extractor on a typed create", async () => {
        const client = createClockifyClient({ apiKey: "k", fetch: async () => Response.json({ name: "custom" }) });
        expect((await runWrite(() => client.tags.create(request), { extractId: row => row.name })).status).toBe("created");
    });

    it("uses the schema for typed creates and accepts ID-less updates", async () => {
        const client = createClockifyClient({ apiKey: "k", fetch: async () => Response.json({}) });
        await expect(runWrite(() => client.tags.create(request), { extractId: false }))
            .resolves.toMatchObject({ status: "possibly-committed", cause: "missing-id" });
        await expect(runWrite(() => client.tags.update({ ...request, tagId: "t", archived: false })))
            .resolves.toMatchObject({ status: "created" });
    });

    it("reads back an empty limited-users 404 without repeating the POST", async () => {
        const fetch = vi.fn(async () => new Response(null, { status: 404 }));
        const client = createClockifyClient({ apiKey: "k", fetch });
        const post = () => client.workspaces.addLimitedUsersWithInfo({ workspaceId: "w", users: [{ name: "Helen" }] });
        const result = await runWrite(post);
        if (result.status !== "possibly-committed") throw new Error("Expected an uncertain limited user");
        expect(result.statusCode).toBe(404);
        expect(toOperationErrorReceipt("workspaces.addLimitedUsersWithInfo", result.error, [], { write: true }))
            .toMatchObject({ replaySafe: false, retryable: false });
        const readBack = vi.fn(async () => found);
        await expect(runWrite(post, { lag: createClockifyLag({ scale: 0 }), readBack })).resolves.toBe(found);
        expect(readBack).toHaveBeenCalledOnce();
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    it("keeps ordinary empty 404s and explicit limited user refusals uncertain, as error replies", async () => {
        const fetch = vi.fn<typeof globalThis.fetch>()
            .mockResolvedValueOnce(new Response(null, { status: 404 }))
            .mockResolvedValueOnce(Response.json({ message: "Workspace missing" }, { status: 404 }));
        const client = createClockifyClient({ apiKey: "k", fetch });
        await expect(runWrite(() => client.tags.create(request))).resolves.toMatchObject({ status: "possibly-committed", cause: "error-reply" });
        await expect(runWrite(() => client.workspaces.addLimitedUsersWithInfo({ workspaceId: "w", users: [] })))
            .resolves.toMatchObject({ status: "possibly-committed", cause: "error-reply" });
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    it.each([
        [503, "busy", "possibly-committed"],
        [429, '{"message":"proxy"}', "possibly-committed"],
        [429, '{"message":"Too many requests!"}'.padEnd(65_537), "possibly-committed"],
        [429, '{"message":"Too many requests!"}', "refused"],
        [400, "invalid", "possibly-committed"],
    ] as const)("classifies a raw HTTP %i using bounded evidence", async (status, body, expected) => {
        const response = new Response(body, { status });
        const client = createClockifyClient({ apiKey: "k", fetch: async () => response });
        const result = await runWrite(() => client.fetch("/sample", { method: "DELETE" }), { extractId: false, rateLimitRetries: 0 });
        expect(result).toMatchObject({ status: expected, statusCode: status });
        expect(response.bodyUsed).toBe(false);
        await response.body?.cancel();
    });

    it("reads back a raw 503 only once after a match", async () => {
        const write = vi.fn(async () => new Response(null, { status: 503 }));
        const readBack = vi.fn(async () => ({ status: "found", value: new Response(null, { status: 204 }) } as const));
        await expect(runWrite(write, { extractId: false, readBack, lag: createClockifyLag({ scale: 0 }) }))
            .resolves.toMatchObject({ status: "found" });
        expect(write).toHaveBeenCalledOnce();
        expect(readBack).toHaveBeenCalledOnce();
    });

    it("uses the elapsed time since the current run's uncertain answer and never resends", async () => {
        const now = vi.spyOn(Date, "now").mockReturnValue(40_000);
        try {
            const { waits, lag, write, readBack } = markerSearch();
            readBack.mockResolvedValue(absent);
            const settlement = { kind: "current-run-time-entry", writtenAt: 37_000, writeDeadlineMs: 30_000 } as const;
            await expect(runWrite(write, { lag, readBack, settlement })).resolves.toBe(absent);
            expect(waits).toEqual([57_000, policy.lag.absence]);
            expect(readBack).toHaveBeenCalledTimes(2);
            expect(write).toHaveBeenCalledOnce();
        } finally {
            now.mockRestore();
        }
    });
});
