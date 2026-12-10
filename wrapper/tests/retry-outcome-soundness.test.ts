import { afterEach, describe, expect, it, vi } from "vitest";

import { composedFetch } from "../composed-fetch.js";
import { ClockifyApiError, classifyWriteOutcome, createClockifyClient, mapAddonTokenRestriction, promoteApiError } from "../index.js";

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

describe("F2: classifyWriteOutcome remembers an ambiguous earlier attempt", () => {
    it("generated loop: DELETE 502 then 404 with retryMutationMethods is possibly-committed", async () => {
        vi.useFakeTimers();
        const fetchImpl = scripted(json(502), json(404, { message: "Tag not found", code: 404 }));
        const client = createClockifyClient({ apiKey: "k", fetch: fetchImpl as typeof fetch });

        const settled = rejection(
            client.tags.delete(
                { workspaceId: WORKSPACE, tagId: TAG },
                { retryMutationMethods: true },
            ),
        );
        await vi.runAllTimersAsync();
        const error = await settled;

        expect(fetchImpl).toHaveBeenCalledTimes(2);
        expect((error as { statusCode?: number }).statusCode).toBe(404);
        expect(classifyWriteOutcome(error)).toBe("possibly-committed");
        expect(classifyWriteOutcome(promoteApiError(error))).toBe("possibly-committed");
    });

    it("generated loop: a network failure after dispatch, then 404, is possibly-committed", async () => {
        vi.useFakeTimers();
        const fetchImpl = scripted(
            new TypeError("fetch failed: connection reset"),
            json(404, { message: "Tag not found", code: 404 }),
        );
        const client = createClockifyClient({ apiKey: "k", fetch: fetchImpl as typeof fetch });

        const settled = rejection(
            client.tags.delete(
                { workspaceId: WORKSPACE, tagId: TAG },
                { retryMutationMethods: true },
            ),
        );
        await vi.runAllTimersAsync();
        const error = await settled;

        expect(fetchImpl).toHaveBeenCalledTimes(2);
        expect(classifyWriteOutcome(error)).toBe("possibly-committed");
    });

    it("composed retry layer: DELETE 502 then 404 via retryPolicy.retryableMethods is possibly-committed", async () => {
        vi.useFakeTimers();
        const fetchImpl = scripted(json(502), json(404, { message: "Tag not found", code: 404 }));
        const client = createClockifyClient({
            apiKey: "k",
            fetch: fetchImpl as typeof fetch,
            retryPolicy: { maxRetries: 1, retryableMethods: ["GET", "DELETE"] },
        });

        const settled = rejection(client.tags.delete({ workspaceId: WORKSPACE, tagId: TAG }));
        await vi.runAllTimersAsync();
        const error = await settled;

        expect(fetchImpl).toHaveBeenCalledTimes(2);
        expect((error as { statusCode?: number }).statusCode).toBe(404);
        expect(classifyWriteOutcome(error)).toBe("possibly-committed");
    });

    it("composed retry layer: a network failure then 404 is possibly-committed", async () => {
        vi.useFakeTimers();
        const fetchImpl = scripted(
            new TypeError("fetch failed: socket hang up"),
            json(404, { message: "Tag not found", code: 404 }),
        );
        const client = createClockifyClient({
            apiKey: "k",
            fetch: fetchImpl as typeof fetch,
            retryPolicy: { maxRetries: 1, retryableMethods: ["GET", "DELETE"] },
        });

        const settled = rejection(client.tags.delete({ workspaceId: WORKSPACE, tagId: TAG }));
        await vi.runAllTimersAsync();
        const error = await settled;

        expect(fetchImpl).toHaveBeenCalledTimes(2);
        expect(classifyWriteOutcome(error)).toBe("possibly-committed");
    });

    it("keeps a single-attempt 404 definitely-failed", async () => {
        const fetchImpl = scripted(json(404, { message: "Tag not found", code: 404 }));
        const client = createClockifyClient({ apiKey: "k", fetch: fetchImpl as typeof fetch });

        const error = await rejection(
            client.tags.delete({ workspaceId: WORKSPACE, tagId: TAG }, { retryMutationMethods: true }),
        );

        expect(fetchImpl).toHaveBeenCalledTimes(1);
        expect(classifyWriteOutcome(error)).toBe("definitely-failed");
    });

    it("keeps a GET retried 502 then 404 definitely-failed (reads are not writes)", async () => {
        vi.useFakeTimers();
        const fetchImpl = scripted(json(502), json(404, { message: "Tag not found", code: 404 }));
        const client = createClockifyClient({ apiKey: "k", fetch: fetchImpl as typeof fetch });

        const settled = rejection(client.tags.get({ workspaceId: WORKSPACE, tagId: TAG }));
        await vi.runAllTimersAsync();
        const error = await settled;

        expect(fetchImpl).toHaveBeenCalledTimes(2);
        expect(classifyWriteOutcome(error)).toBe("definitely-failed");
    });
});

it.each([false, true])("preserves the DELETE outcome through add-on mapping (retry %s)", async (retry) => {
    vi.useFakeTimers();
    const denied = json(401, { message: "API is not accessible for add-ons" });
    const fetchImpl = retry ? scripted(json(503), denied) : scripted(denied);
    const client = createClockifyClient({ addonToken: crypto.randomUUID(), fetch: fetchImpl });
    const settled = rejection(client.tags.delete({ workspaceId: WORKSPACE, tagId: TAG }, { retryMutationMethods: true }));
    await vi.runAllTimersAsync();
    const mapped = mapAddonTokenRestriction(await settled, { authScheme: "addonToken" });
    expect(mapped).toMatchObject({ name: "AddonTokenRestrictionError", statusCode: 401 });
    expect(fetchImpl).toHaveBeenCalledTimes(retry ? 2 : 1);
    expect(classifyWriteOutcome(mapped)).toBe(retry ? "possibly-committed" : "definitely-failed");
});

it("classifies an error built from a retried raw DELETE response", async () => {
    const fetch = scripted(new Response(null, { status: 502, headers: { "Retry-After": "0" } }), json(404));
    const client = createClockifyClient({ apiKey: crypto.randomUUID(), fetch, retryMutationMethods: true });
    const response = await client.fetch("/example", { method: "DELETE" });
    expect(fetch).toHaveBeenCalledTimes(2);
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

        expect(fetch).toHaveBeenCalledTimes(2);
        expect(Object.isFrozen(response)).toBe(true);
        expect(classifyWriteOutcome(error)).toBe("possibly-committed");
        expect(classifyWriteOutcome(promoteApiError(error))).toBe("possibly-committed");
    });

    it.each(Object.keys(layers))("stays definitely failed for a 404 on the first attempt, with %s", async (layer) => {
        const fetch = scripted(json(404));
        const client = createClockifyClient({ apiKey: crypto.randomUUID(), fetch, hooks, ...layers[layer] } as Parameters<typeof createClockifyClient>[0]);
        const response = await client.fetch("/example", { method: "DELETE" });
        const error = new ClockifyApiError({ statusCode: response.status, rawResponse: response });

        expect(fetch).toHaveBeenCalledTimes(1);
        expect(Object.isFrozen(response)).toBe(true);
        expect(classifyWriteOutcome(error)).toBe("definitely-failed");
        expect(classifyWriteOutcome(promoteApiError(error))).toBe("definitely-failed");
    });
});

describe("the latches composed-fetch leaves for the generated loop", () => {
    const AMBIGUOUS_WRITE = Symbol.for("@apet97/clockify115-sdk.ambiguousWrite");
    const BLOCKED_REDIRECT = Symbol.for("@apet97/clockify115-sdk.blockedRedirect");
    const url = "https://example.test/resource";

    function latched(target: unknown, key: symbol): unknown {
        return (target as Record<symbol, unknown>)[key];
    }

    // The ambiguity mark lives in a WeakSet shared through the global symbol registry; the property is still read.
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

    it.each(["PUT", "DELETE"])("marks a re-sent %s ambiguous", async (method) => {
        const response = await retrying(json(502), json(404))(url, { method });
        expect(response.status).toBe(404);
        expect(markedAmbiguous(response)).toBe(true);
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
