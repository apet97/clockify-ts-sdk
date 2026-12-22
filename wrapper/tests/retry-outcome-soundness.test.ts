import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { composedFetch } from "../composed-fetch.js";
import { isClockifyRateLimitRefusal } from "../errors.js";
import { ClockifyApiError, classifyWriteOutcome, createClockifyClient, mapAddonTokenRestriction, promoteApiError } from "../index.js";
import { runWrite } from "../write-outcome.js";

const WORKSPACE = "000000000000000000000001";
const TAG = "000000000000000000000002";

function json(status: number, body: unknown = {}): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
    });
}

function redirect(status = 302): Response {
    return new Response(null, { status, headers: { Location: "https://evil.example/steal" } });
}

function scripted(...replies: Array<Response | Error>) {
    const fetchImpl = vi.fn(async (_input: Parameters<typeof fetch>[0], _init?: RequestInit) => {
        const reply = replies.shift();
        if (reply === undefined) throw new Error("unexpected extra dispatch");
        if (reply instanceof Error) throw reply;
        return reply;
    });
    return fetchImpl;
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
    return await promise.then(
        () => {
            throw new Error("expected a rejection");
        },
        (reason: unknown) => reason,
    );
}

afterEach(() => {
    vi.useRealTimers();
});

describe("F1: a blocked redirect is terminal in the generated retry loop", () => {
    it("dispatches a GET answered 302 exactly once and throws RedirectNotAllowedError unwrapped", async () => {
        vi.useFakeTimers();
        const fetchImpl = scripted(redirect(302), json(200), json(200));
        const client = createClockifyClient({ apiKey: "k", fetch: fetchImpl as typeof fetch });

        const settled = rejection(client.tags.get({ workspaceId: WORKSPACE, tagId: TAG }));
        await vi.runAllTimersAsync();
        const error = await settled;

        expect(fetchImpl).toHaveBeenCalledTimes(1);
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).name).toBe("RedirectNotAllowedError");
        expect((error as { status?: number }).status).toBe(302);
    });

    it("never re-sends an opted-in DELETE answered with a 3xx", async () => {
        vi.useFakeTimers();
        const fetchImpl = scripted(redirect(307), new Response(null, { status: 204 }), new Response(null, { status: 204 }));
        const client = createClockifyClient({ apiKey: "k", fetch: fetchImpl as typeof fetch });

        const settled = rejection(
            client.tags.delete(
                { workspaceId: WORKSPACE, tagId: TAG },
                { retryMutationMethods: true },
            ),
        );
        await vi.runAllTimersAsync();
        const error = await settled;

        expect(fetchImpl).toHaveBeenCalledTimes(1);
        expect((error as Error).name).toBe("RedirectNotAllowedError");
        expect(classifyWriteOutcome(error)).toBe("possibly-committed");
    });

    it("does not retry the passthrough fetch on a blocked redirect either", async () => {
        vi.useFakeTimers();
        const fetchImpl = scripted(redirect(301), json(200), json(200));
        const client = createClockifyClient({ apiKey: "k", fetch: fetchImpl as typeof fetch });

        const settled = rejection(client.fetch(`workspaces/${WORKSPACE}/tags`));
        await vi.runAllTimersAsync();
        const error = await settled;

        expect(fetchImpl).toHaveBeenCalledTimes(1);
        expect((error as Error).name).toBe("RedirectNotAllowedError");
    });

    it.each([
        ["single-shot composed path", {}],
        ["composed retry path", { retryPolicy: { maxRetries: 1 }, maxRetries: 1 }],
    ])(
        "does not re-send when timeoutInSeconds fires while an async onError hook runs after the 3xx (%s)",
        async (_label, extra) => {
            vi.useFakeTimers();
            const fetchImpl = scripted(redirect(302), json(200), json(200));
            const onError = vi.fn(
                () => new Promise<void>((resolve) => setTimeout(resolve, 5_000)),
            );
            const client = createClockifyClient({
                apiKey: "k",
                fetch: fetchImpl as typeof fetch,
                hooks: { onError },
                ...extra,
            });

            const settled = rejection(
                client.tags.get(
                    { workspaceId: WORKSPACE, tagId: TAG },
                    { timeoutInSeconds: 1, maxRetries: 2 },
                ),
            );
            await vi.runAllTimersAsync();
            const error = await settled;

            expect(onError).toHaveBeenCalled();
            expect(fetchImpl).toHaveBeenCalledTimes(1);
            expect((error as Error).name).toBe("RedirectNotAllowedError");
        },
    );
});

describe("an uncertain write ends both retry loops", () => {
    // deleteRecurringAssignment has no evidence that a repeat is harmless, so neither loop may send it again.
    const policies = {
        generated: { retryMutationMethods: true },
        composed: { retryPolicy: { retryableMethods: ["DELETE"], initialDelayMs: 0 } },
    };

    it.each(Object.entries(policies))("%s stops on the first DELETE 502 and never reaches a later 404", async (_, policy) => {
        const fetch = scripted(json(502), json(404));
        const client = createClockifyClient({ apiKey: "k", fetch, ...policy });
        const error = await rejection(client.scheduling.deleteRecurring({ workspaceId: WORKSPACE, assignmentId: TAG }));

        expect(fetch).toHaveBeenCalledTimes(1);
        expect(error).toMatchObject({ statusCode: 502 });
        expect(classifyWriteOutcome(error)).toBe("possibly-committed");
        expect(classifyWriteOutcome(promoteApiError(error))).toBe("possibly-committed");
    });

    it.each(Object.entries(policies))("%s stops on a connection reset after DELETE dispatch", async (_, policy) => {
        const reset = new TypeError("fetch failed: connection reset");
        const fetch = scripted(reset, json(404));
        const client = createClockifyClient({ apiKey: "k", fetch, ...policy });
        const error = await rejection(client.scheduling.deleteRecurring({ workspaceId: WORKSPACE, assignmentId: TAG }));

        expect(fetch).toHaveBeenCalledTimes(1);
        expect(error).toMatchObject({ cause: reset });
        expect(classifyWriteOutcome(error)).toBe("possibly-committed");
    });

    it("keeps a single-attempt 404 uncertain: no applied claim proves non-application (AM-4)", async () => {
        const fetchImpl = scripted(json(404, { message: "Tag not found", code: 404 }));
        const client = createClockifyClient({ apiKey: "k", fetch: fetchImpl as typeof fetch });

        const error = await rejection(
            client.tags.delete({ workspaceId: WORKSPACE, tagId: TAG }, { retryMutationMethods: true }),
        );

        expect(fetchImpl).toHaveBeenCalledTimes(1);
        expect(classifyWriteOutcome(error)).toBe("possibly-committed");
    });

    it("repeats a GET after a 502 and ends with the 404 reply (reads are not writes)", async () => {
        vi.useFakeTimers();
        const fetchImpl = scripted(json(502), json(404, { message: "Tag not found", code: 404 }));
        const client = createClockifyClient({ apiKey: "k", fetch: fetchImpl as typeof fetch });

        const settled = rejection(client.tags.get({ workspaceId: WORKSPACE, tagId: TAG }));
        await vi.runAllTimersAsync();
        const error = await settled;

        expect(fetchImpl).toHaveBeenCalledTimes(2);
        expect(error).toMatchObject({ statusCode: 404 });
    });
});

it.each([false, true])("preserves the DELETE outcome through add-on mapping (retry %s)", async (retry) => {
    vi.useFakeTimers();
    const denied = json(401, { message: "API is not accessible for add-ons" });
    const fetchImpl = retry ? scripted(json(429, { message: "Too many requests!" }), denied) : scripted(denied);
    const client = createClockifyClient({ addonToken: crypto.randomUUID(), fetch: fetchImpl });
    const settled = rejection(client.tags.delete({ workspaceId: WORKSPACE, tagId: TAG }, { retryMutationMethods: true }));
    await vi.runAllTimersAsync();
    const mapped = mapAddonTokenRestriction(await settled, { authScheme: "addonToken" });
    // AM-4: the 429 ends the DELETE. It is never sent again to reach the 401.
    expect(mapped).toMatchObject(retry ? { statusCode: 429 } : { name: "AddonTokenRestrictionError", statusCode: 401 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(classifyWriteOutcome(mapped)).toBe("possibly-committed");
});

describe("a harmless write that repeats by opt-in", () => {
    const loops: Record<string, Partial<Parameters<typeof createClockifyClient>[0]>> = {
        "the generated loop": { maxRetries: 1, retryMutationMethods: true },
        "the composed loop": { retryPolicy: { maxRetries: 1, initialDelayMs: 0, jitter: 0, retryableMethods: ["GET", "PUT"] } },
    };
    const answered = (status: number, message: string) => Response.json({ message, code: status }, { status, headers: { "Retry-After": "0" } });
    const refused = () => answered(429, "Too many requests!");
    const failed = (code: string) => new TypeError("fetch failed", { cause: Object.assign(new Error(code), { code }) });
    const neverConnected = () => failed("ECONNREFUSED");
    const mayHaveApplied: Record<string, () => Response | Error> = {
        "a 503": () => answered(503, "Service unavailable."),
        "a 429 of something in front of Clockify": () => answered(429, "Slow down."),
        "a connection that broke after the send": () => failed("ECONNRESET"),
    };
    const call = (loop: string, ...replies: Array<Response | Error>) => {
        const fetch = scripted(...replies);
        const client = createClockifyClient({ apiKey: crypto.randomUUID(), fetch, ...loops[loop] } as Parameters<typeof createClockifyClient>[0]);
        return { fetch, update: () => client.tags.update({ workspaceId: WORKSPACE, tagId: TAG, name: "new", archived: false }) };
    };
    const settle = async <T>(started: Promise<T>): Promise<T> => {
        started.catch(() => undefined);
        await vi.runAllTimersAsync();
        return started;
    };
    beforeEach(() => { vi.useFakeTimers(); });

    describe.each(Object.keys(loops))("%s", (loop) => {
        it.each(Object.keys(mayHaveApplied))("does not read a last refusal as proof after %s", async (first) => {
            const direct = call(loop, mayHaveApplied[first]!(), refused());
            const error = await rejection(settle(direct.update()));
            expect(direct.fetch).toHaveBeenCalledTimes(2);
            expect(error).toMatchObject({ statusCode: 429 });
            expect(isClockifyRateLimitRefusal(error)).toBe(false);
            expect(classifyWriteOutcome(error)).toBe("possibly-committed");

            const { fetch, update } = call(loop, mayHaveApplied[first]!(), refused());
            const readBack = vi.fn(async () => ({ status: "found", value: { id: TAG } }) as const);
            const lag = { pause: async () => undefined, confirmedAbsent: (read: () => unknown) => read() } as never;
            expect(await settle(runWrite<{ id?: string }>(update, { readBack, lag }))).toMatchObject({ status: "found" });
            expect(readBack).toHaveBeenCalledTimes(1);
            expect(fetch).toHaveBeenCalledTimes(2);
        });

        it("does not read a last attempt that never connected as proof after a 503", async () => {
            const error = await rejection(settle(call(loop, mayHaveApplied["a 503"]!(), neverConnected()).update()));
            expect(classifyWriteOutcome(error)).toBe("possibly-committed");
        });

        it.each([
            ["Clockify refused every attempt", refused],
            ["the attempt before it never connected", neverConnected],
        ])("reads a last refusal as proof when %s", async (_name, first) => {
            const { fetch, update } = call(loop, first(), refused());
            expect(isClockifyRateLimitRefusal(await rejection(settle(update())))).toBe(true);
            expect(fetch).toHaveBeenCalledTimes(2);
        });

        it.each([
            ["refused", refused],
            ["never connected either", neverConnected],
        ])("proves that a write whose last attempt never connected was not applied when the one before it was %s", async (_name, first) => {
            const { fetch, update } = call(loop, first(), neverConnected());
            expect(classifyWriteOutcome(await rejection(settle(update())))).toBe("definitely-failed");
            expect(fetch).toHaveBeenCalledTimes(2);
        });
    });
});

it("keeps a raw DELETE 502 and never requests the next response", async () => {
    const fetch = scripted(new Response(null, { status: 502, headers: { "Retry-After": "0" } }), json(404));
    const client = createClockifyClient({ apiKey: crypto.randomUUID(), fetch, retryMutationMethods: true });
    const response = await client.fetch("/example", { method: "DELETE" });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(502);
    expect(classifyWriteOutcome(new ClockifyApiError({ statusCode: response.status, rawResponse: response })))
        .toBe("possibly-committed");
});

describe("an error built from a raw response that a hook froze", () => {
    const layers: Record<string, Partial<Parameters<typeof createClockifyClient>[0]>> = {
        "default retries": { retryMutationMethods: true },
        "a retry policy": { retryPolicy: { maxRetries: 1, initialDelayMs: 0, jitter: 0, retryableMethods: ["DELETE"] } },
    };
    const hooks = { afterResponse: ({ response }: { response: Response }) => { Object.freeze(response); } };
    const unavailable = () => new Response(null, { status: 503, headers: { "Retry-After": "0" } });

    it.each(Object.keys(layers))("stays possibly committed after a 503 the DELETE may have applied, with %s", async (layer) => {
        const fetch = scripted(unavailable(), json(404));
        const client = createClockifyClient({ apiKey: crypto.randomUUID(), fetch, hooks, ...layers[layer] } as Parameters<typeof createClockifyClient>[0]);
        const response = await client.fetch("/example", { method: "DELETE" });
        const error = new ClockifyApiError({ statusCode: response.status, rawResponse: response });

        expect(fetch).toHaveBeenCalledTimes(1);
        expect(response.status).toBe(503);
        expect(Object.isFrozen(response)).toBe(true);
        expect(classifyWriteOutcome(error)).toBe("possibly-committed");
        expect(classifyWriteOutcome(promoteApiError(error))).toBe("possibly-committed");
    });

    it.each(Object.keys(layers))("stays possibly committed for a 404 on the first attempt, with %s", async (layer) => {
        const fetch = scripted(json(404));
        const client = createClockifyClient({ apiKey: crypto.randomUUID(), fetch, hooks, ...layers[layer] } as Parameters<typeof createClockifyClient>[0]);
        const response = await client.fetch("/example", { method: "DELETE" });
        const error = new ClockifyApiError({ statusCode: response.status, rawResponse: response });

        expect(fetch).toHaveBeenCalledTimes(1);
        expect(Object.isFrozen(response)).toBe(true);
        expect(classifyWriteOutcome(error)).toBe("possibly-committed");
        expect(classifyWriteOutcome(promoteApiError(error))).toBe("possibly-committed");
    });
});

describe("the latches composed-fetch leaves for the generated loop", () => {
    const AMBIGUOUS_WRITE = Symbol.for("@apet97/clockify115-sdk.ambiguousWrite");
    const BLOCKED_REDIRECT = Symbol.for("@apet97/clockify115-sdk.blockedRedirect");
    const url = "https://example.test/resource";

    function latched(target: unknown, key: symbol): unknown {
        return (target as Record<symbol, unknown>)[key];
    }

    function markedAmbiguous(target: unknown): boolean {
        const marks = (globalThis as Record<symbol, unknown>)[Symbol.for("@apet97/clockify115-sdk.ambiguousWrites")] as
            | WeakSet<object>
            | undefined;
        return typeof target === "object" && target !== null &&
            (marks?.has(target) === true || latched(target, AMBIGUOUS_WRITE) === true);
    }

    function retrying(...replies: Array<Response | Error>) {
        return composedFetch({
            fetch: scripted(...replies) as typeof fetch,
            retryPolicy: {
                maxRetries: 1,
                initialDelayMs: 0,
                jitter: 0,
                retryableMethods: ["GET", "HEAD", "OPTIONS", "PUT", "DELETE"],
            },
        });
    }

    it.each(["GET", "HEAD", "OPTIONS"])("never marks a re-sent %s ambiguous", async (method) => {
        const response = await retrying(json(502), json(404))(url, { method });
        expect(response.status).toBe(404);
        expect(markedAmbiguous(response)).toBe(false);
    });

    it.each(["PUT", "DELETE"])("sends a raw %s once after Clockify's 429 and leaves the reply unmarked", async (method) => {
        const response = await retrying(json(429, { message: "Too many requests!" }), json(404))(url, { method });
        expect(response.status).toBe(429);
        expect(markedAmbiguous(response)).toBe(false);
    });

    it.each([
        ["response", json(404)],
        ["failure", Object.assign(new Error("stop"), { name: "AbortError" })],
    ])("does not mark a write whose first %s was final", async (_label, reply) => {
        const settled = await retrying(reply)(url, { method: "DELETE" }).then(
            (value: unknown) => value,
            (reason: unknown) => reason,
        );
        expect(markedAmbiguous(settled)).toBe(false);
    });

    it.each([
        ["single-shot", undefined],
        ["retry", { maxRetries: 1 }],
    ])("records only a blocked redirect on the request (%s path)", async (_label, retryPolicy) => {
        const request = new Request(url, { method: "POST", body: "{}" });
        const f = composedFetch({
            fetch: scripted(new TypeError("fetch failed")) as typeof fetch,
            ...(retryPolicy === undefined ? {} : { retryPolicy }),
        });
        await rejection(f(request));
        expect(latched(request, BLOCKED_REDIRECT)).toBeUndefined();
    });

    it("records the latest blocked redirect when one request is sent twice", async () => {
        const request = new Request(url, { redirect: "manual" });
        const f = composedFetch({ fetch: scripted(redirect(302), redirect(307)) as typeof fetch });
        const first = await rejection(f(request));
        expect(latched(request, BLOCKED_REDIRECT)).toBe(first);
        const second = await rejection(f(request));
        expect(second).not.toBe(first);
        expect(latched(request, BLOCKED_REDIRECT)).toBe(second);
    });

    it("reports how long a failed attempt took", async () => {
        vi.useFakeTimers();
        const durations: number[] = [];
        const f = composedFetch({
            fetch: () =>
                new Promise<Response>((_resolve, reject) => {
                    setTimeout(() => {
                        reject(new TypeError("fetch failed"));
                    }, 40);
                }),
            retryPolicy: { maxRetries: 1, initialDelayMs: 0, jitter: 0 },
            hooks: {
                onError: ({ durationMs }) => {
                    durations.push(durationMs);
                },
            },
        });
        const settled = rejection(f(url));
        await vi.runAllTimersAsync();
        await settled;
        expect(durations).toEqual([40, 40]);
    });

    it("rejects with the error a fetch threw before it returned a promise", async () => {
        const thrown = new RangeError("thrown synchronously");
        const f = composedFetch({
            fetch: () => {
                throw thrown;
            },
            retryPolicy: { maxRetries: 1 },
        });
        await expect(f(url, { method: "POST", body: "{}" })).rejects.toBe(thrown);
    });

    it("leaves no abort listener behind after a retry delay", async () => {
        const pending = new Set<unknown>();
        const ours = (type: string, listener: unknown): boolean =>
            type === "abort" && typeof listener === "function" && listener.name === "onAbort";
        const add = vi.spyOn(EventTarget.prototype, "addEventListener");
        const remove = vi.spyOn(EventTarget.prototype, "removeEventListener");
        try {
            await retrying(json(502), json(200))(url);
            for (const [type, listener] of add.mock.calls) if (ours(type, listener)) pending.add(listener);
            expect(pending.size).toBeGreaterThan(0);
            for (const [type, listener] of remove.mock.calls) if (ours(type, listener)) pending.delete(listener);
            expect(pending.size).toBe(0);
        } finally {
            add.mockRestore();
            remove.mockRestore();
        }
    });

    it("hands back whatever a non-conforming fetch resolved when redirects are followed", async () => {
        const f = composedFetch({ fetch: (async () => undefined) as unknown as typeof fetch });
        await expect(f(new Request(url, { redirect: "follow" }), { redirect: "follow" })).resolves.toBeUndefined();
    });
});
