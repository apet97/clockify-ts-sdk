import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
    composedFetch,
    defaultUserAgent,
    generateRequestId,
    getRequestIdFromError,
    REQUEST_ID_HEADER,
    USER_AGENT_HEADER,
    type RequestContext,
    type ResponseContext,
    type RetryPolicy,
} from "../composed-fetch.js";
import { authenticatedBoundaryFetch } from "../internal/authenticated-boundary-fetch.js";

import { untilCalled } from "./until-called.js";

function mockFetch(
    behavior: (call: {
        input: RequestInfo | URL;
        init?: RequestInit;
    }) => Response | Promise<Response> | Error | Promise<Error>,
): { fn: typeof fetch; calls: Array<{ input: RequestInfo | URL; init?: RequestInit }> } {
    const calls: Array<{ input: RequestInfo | URL; init?: RequestInit }> = [];
    const fn = (async (input, init) => {
        calls.push(init === undefined ? { input } : { input, init });
        const result = await behavior(init === undefined ? { input } : { input, init });
        if (result instanceof Error) throw result;
        return result;
    }) as typeof fetch;
    return { fn, calls };
}

type FetchOutcome =
    | { status: "fulfilled"; value: Response }
    | { status: "rejected"; reason: unknown };

function observeFetch(promise: Promise<Response>): Promise<FetchOutcome> {
    return promise.then(
        (value) => ({ status: "fulfilled", value }),
        (reason: unknown) => ({ status: "rejected", reason }),
    );
}

function deferredVoid(): { promise: Promise<void>; resolve(): void } {
    let resolve!: () => void;
    const promise = new Promise<void>((accept) => {
        resolve = accept;
    });
    return { promise, resolve };
}

async function fetchOutcomeWithin(
    outcome: Promise<FetchOutcome>,
    timeoutMs = 25,
): Promise<FetchOutcome | { status: "timed_out" }> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            outcome,
            new Promise<{ status: "timed_out" }>((resolve) => {
                timer = setTimeout(() => resolve({ status: "timed_out" }), timeoutMs);
            }),
        ]);
    } finally {
        if (timer !== undefined) clearTimeout(timer);
    }
}

describe("defaultUserAgent", () => {
    it("starts with the package name + version", () => {
        expect(defaultUserAgent()).toMatch(/^clockify115-sdk\/[\d.]+/);
    });

    it("uses the product token alone without a Node runtime", () => {
        const product = defaultUserAgent().split(" ")[0];
        vi.stubGlobal("process", undefined);
        try {
            expect(defaultUserAgent()).toBe(product);
            expect(composedFetch({ fetch: vi.fn() })).toBeTypeOf("function");
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it("includes Node.js runtime, platform, and arch", () => {
        const ua = defaultUserAgent();
        expect(ua).toContain("Node.js");
        expect(ua).toMatch(/\(Node\.js v[\d.]+; [a-z]+ [a-z0-9_]+\)/);
    });
});

describe("generateRequestId", () => {
    it("returns a UUID-like string", () => {
        expect(generateRequestId()).toMatch(
            /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
        );
    });

    it("returns a unique value per call", () => {
        const ids = new Set<string>();
        for (let i = 0; i < 100; i++) ids.add(generateRequestId());
        expect(ids.size).toBe(100);
    });
});

describe("composedFetch — header injection", () => {
    it("injects the default User-Agent header on every request", async () => {
        const { fn, calls } = mockFetch(() => new Response("ok"));
        const f = composedFetch({ fetch: fn });
        await f("https://example.test/x");
        const headers = new Headers(calls[0]!.init?.headers);
        expect(headers.get(USER_AGENT_HEADER)).toMatch(/^clockify115-sdk\//);
    });

    it("respects a string userAgent override", async () => {
        const { fn, calls } = mockFetch(() => new Response("ok"));
        const f = composedFetch({ fetch: fn, userAgent: "my-app/1.0" });
        await f("https://example.test/x");
        expect(new Headers(calls[0]!.init?.headers).get(USER_AGENT_HEADER)).toBe("my-app/1.0");
    });

    it("does not touch the User-Agent header when userAgent: false", async () => {
        const { fn, calls } = mockFetch(() => new Response("ok"));
        const f = composedFetch({ fetch: fn, userAgent: false });
        await f("https://example.test/x", { headers: { "User-Agent": "caller-set" } });
        expect(new Headers(calls[0]!.init?.headers).get(USER_AGENT_HEADER)).toBe("caller-set");
    });

    it("does not override a caller-set User-Agent header", async () => {
        const { fn, calls } = mockFetch(() => new Response("ok"));
        const f = composedFetch({ fetch: fn });
        await f("https://example.test/x", { headers: { "User-Agent": "caller-priority" } });
        expect(new Headers(calls[0]!.init?.headers).get(USER_AGENT_HEADER)).toBe("caller-priority");
    });

    it("injects an X-Request-Id UUID per request by default", async () => {
        const { fn, calls } = mockFetch(() => new Response("ok"));
        const f = composedFetch({ fetch: fn });
        await f("https://example.test/x");
        await f("https://example.test/y");
        const id1 = new Headers(calls[0]!.init?.headers).get(REQUEST_ID_HEADER);
        const id2 = new Headers(calls[1]!.init?.headers).get(REQUEST_ID_HEADER);
        expect(id1).toMatch(/^[0-9a-f-]{36}$/);
        expect(id2).toMatch(/^[0-9a-f-]{36}$/);
        expect(id1).not.toBe(id2);
    });

    it("accepts a custom requestId generator", async () => {
        const { fn, calls } = mockFetch(() => new Response("ok"));
        let counter = 0;
        const f = composedFetch({ fetch: fn, requestId: () => `req-${++counter}` });
        await f("https://example.test/x");
        await f("https://example.test/y");
        expect(new Headers(calls[0]!.init?.headers).get(REQUEST_ID_HEADER)).toBe("req-1");
        expect(new Headers(calls[1]!.init?.headers).get(REQUEST_ID_HEADER)).toBe("req-2");
    });

    it("does not inject X-Request-Id when requestId: false", async () => {
        const { fn, calls } = mockFetch(() => new Response("ok"));
        const f = composedFetch({ fetch: fn, requestId: false });
        await f("https://example.test/x");
        expect(new Headers(calls[0]!.init?.headers).get(REQUEST_ID_HEADER)).toBeNull();
    });

    it("respects a caller-set X-Request-Id", async () => {
        const { fn, calls } = mockFetch(() => new Response("ok"));
        const f = composedFetch({ fetch: fn });
        await f("https://example.test/x", { headers: { "X-Request-Id": "caller-id-99" } });
        expect(new Headers(calls[0]!.init?.headers).get(REQUEST_ID_HEADER)).toBe("caller-id-99");
    });
});

describe("composedFetch — lifecycle hooks (no retry)", () => {
    it("invokes beforeRequest then afterResponse on success", async () => {
        const events: string[] = [];
        const ctxs: Array<RequestContext | ResponseContext> = [];
        const { fn } = mockFetch(() => new Response("ok", { status: 200 }));
        const f = composedFetch({
            fetch: fn,
            hooks: {
                beforeRequest: (ctx) => {
                    events.push("before");
                    ctxs.push(ctx);
                },
                afterResponse: (ctx) => {
                    events.push("after");
                    ctxs.push(ctx);
                },
            },
        });
        await f("https://example.test/x", { method: "POST" });
        expect(events).toEqual(["before", "after"]);
        expect(ctxs[0]!.method).toBe("POST");
        expect((ctxs[1]! as ResponseContext).response.status).toBe(200);
        expect((ctxs[1]! as ResponseContext).durationMs).toBeGreaterThanOrEqual(0);
    });

    it("invokes onError on a network failure", async () => {
        const onError = vi.fn();
        const { fn } = mockFetch(() => new Error("DNS fail"));
        const f = composedFetch({ fetch: fn, hooks: { onError } });
        await expect(f("https://example.test/x")).rejects.toThrow("DNS fail");
        expect(onError).toHaveBeenCalledOnce();
        expect(onError.mock.calls[0]![0].error).toBeInstanceOf(Error);
    });

    it("hook rejections do NOT block the request (best-effort)", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const { fn } = mockFetch(() => new Response("ok"));
        const f = composedFetch({
            fetch: fn,
            hooks: {
                beforeRequest: () => {
                    throw new Error("hook boom");
                },
            },
        });
        const res = await f("https://example.test/x");
        expect(res.status).toBe(200);
        expect(warn).toHaveBeenCalled();
        warn.mockRestore();
    });
});

function rateLimitRefusal(): Response {
    return Response.json({ message: "Too many requests!" }, { status: 429 });
}

describe("composedFetch — retry policy", () => {
    it.each(["PUT", "DELETE"] as const)(
        "replays a fresh %s Request with identical bytes after Clockify's 429",
        async (method) => {
            const requests: Request[] = [];
            const bodies: string[] = [];
            const f = composedFetch({
                fetch: vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
                    expect(init).toBeUndefined();
                    expect(input).toBeInstanceOf(Request);
                    const request = input as Request;
                    requests.push(request);
                    bodies.push(await request.text());
                    return requests.length === 1 ? rateLimitRefusal() : new Response(null, { status: 204 });
                }),
                retryPolicy: {
                    maxRetries: 1,
                    initialDelayMs: 0,
                    jitter: 0,
                    retryableMethods: [method],
                },
            });

            await expect(
                f("https://example.test/x", { method, body: "replay me" }),
            ).resolves.toHaveProperty("status", 204);
            expect(requests).toHaveLength(2);
            expect(new Set(requests).size).toBe(2);
            expect(bodies).toEqual(["replay me", "replay me"]);
        },
    );

    it("rejects a used retryable Request body before the first dispatch", async () => {
        const dispatch = vi.fn<typeof fetch>();
        const f = composedFetch({
            fetch: dispatch,
            retryPolicy: {
                maxRetries: 1,
                initialDelayMs: 0,
                jitter: 0,
                retryableMethods: ["PUT"],
            },
        });
        const input = new Request("https://example.test/x", {
            method: "PUT",
            body: "already used",
        });
        await input.text();

        await expect(f(input)).rejects.toBeDefined();
        expect(dispatch).not.toHaveBeenCalled();
    });

    it("rejects a locked retryable Request body before the first dispatch", async () => {
        const dispatch = vi.fn<typeof fetch>();
        const f = composedFetch({ fetch: dispatch, retryPolicy: { maxRetries: 1 } });
        const input = new Request("https://example.test/x", {
            method: "PUT",
            body: "locked",
        });
        const reader = input.body?.getReader();
        try {
            await expect(f(input)).rejects.toBeDefined();
            expect(dispatch).not.toHaveBeenCalled();
        } finally {
            reader?.releaseLock();
        }
    });

    it.each(["used", "locked"] as const)(
        "replays the replacement for a %s Request body after Clockify's 429",
        async (state) => {
            const input = new Request("https://example.test/x", {
                method: "PUT",
                body: "stale original body",
            });
            const reader = state === "locked" ? input.body?.getReader() : undefined;
            if (state === "used") await input.text();

            const requests: Request[] = [];
            const bodies: string[] = [];
            const dispatch = vi.fn<typeof fetch>().mockImplementation(async (request, init) => {
                expect(request).toBeInstanceOf(Request);
                expect(init).toBeUndefined();
                const actual = request as Request;
                requests.push(actual);
                bodies.push(await actual.text());
                return requests.length === 1 ? rateLimitRefusal() : new Response(null, { status: 204 });
            });
            const f = composedFetch({
                fetch: dispatch,
                retryPolicy: {
                    maxRetries: 1,
                    initialDelayMs: 0,
                    jitter: 0,
                    retryableMethods: ["PUT"],
                },
            });

            try {
                await expect(f(input, { body: "fresh replacement body" })).resolves.toHaveProperty(
                    "status",
                    204,
                );
                expect(requests).toHaveLength(2);
                expect(new Set(requests).size).toBe(2);
                expect(bodies).toEqual(["fresh replacement body", "fresh replacement body"]);
            } finally {
                reader?.releaseLock();
            }
        },
    );

    it("rejects a non-cloneable finalized retryable body before the first dispatch", async () => {
        const dispatch = vi.fn<typeof fetch>();
        const f = composedFetch({ fetch: dispatch, retryPolicy: { maxRetries: 1 } });
        const stream = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(new TextEncoder().encode("stream"));
                controller.close();
            },
        });
        const descriptor = Object.getOwnPropertyDescriptor(Request.prototype, "clone");
        const nativeClone = descriptor?.value as ((this: Request) => Request) | undefined;
        const cloneSpy = vi
            .spyOn(Request.prototype, "clone")
            .mockImplementation(function (this: Request) {
                if (this.body === stream) {
                    throw new TypeError("cannot clone body");
                }
                if (nativeClone === undefined) {
                    throw new TypeError("Request.prototype.clone unavailable");
                }
                return nativeClone.call(this);
            });

        try {
            await expect(
                f("https://example.test/x", {
                    method: "PUT",
                    body: stream,
                    duplex: "half",
                } as RequestInit),
            ).rejects.toThrow(/cannot clone body/i);
        } finally {
            cloneSpy.mockRestore();
        }
        expect(dispatch).not.toHaveBeenCalled();
    });

    it("checks for abort after beforeRequest even with retries disabled", async () => {
        const controller = new AbortController();
        const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response());
        const send = composedFetch({ fetch, hooks: { beforeRequest: () => controller.abort("stop") } });
        await expect(send("https://example.test", { method: "POST", signal: controller.signal })).rejects.toBe("stop");
        expect(fetch).not.toHaveBeenCalled();
    });

    it("preserves an already-aborted primitive reason with zero dispatches", async () => {
        const controller = new AbortController();
        controller.abort("composed-stop");
        const dispatch = vi.fn<typeof fetch>();
        const f = composedFetch({ fetch: dispatch, retryPolicy: { maxRetries: 1 } });

        await expect(
            f("https://example.test/x", { signal: controller.signal }),
        ).rejects.toBe("composed-stop");
        expect(dispatch).not.toHaveBeenCalled();
    });

    it("retries after an afterResponse hook consumed the retryable body", async () => {
        const dispatch = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(
                new Response('{"retry":true}', {
                    status: 503,
                    headers: { "content-type": "application/json" },
                }),
            )
            .mockResolvedValueOnce(new Response('{"ok":true}', { status: 200 }));
        const f = composedFetch({
            fetch: dispatch,
            retryPolicy: { maxRetries: 1, initialDelayMs: 0, jitter: 0 },
            hooks: {
                afterResponse: async (ctx: ResponseContext) => {
                    await ctx.response.json();
                },
            },
        });

        await expect(f("https://example.test/x")).resolves.toHaveProperty("status", 200);
        expect(dispatch).toHaveBeenCalledTimes(2);
    });

    it("fires onError when an abort lands inside an async beforeRequest hook on the retry path", async () => {
        const sentinel = new Error("composed-abort-in-hook");
        const controller = new AbortController();
        const dispatch = vi.fn<typeof fetch>();
        const onError = vi.fn();
        const f = composedFetch({
            fetch: dispatch,
            retryPolicy: { maxRetries: 1, initialDelayMs: 0, jitter: 0 },
            hooks: {
                beforeRequest: async () => {
                    await Promise.resolve();
                    controller.abort(sentinel);
                },
                onError,
            },
        });

        await expect(
            f("https://example.test/x", { signal: controller.signal }),
        ).rejects.toBe(sentinel);
        expect(onError).toHaveBeenCalledTimes(1);
        expect(dispatch).not.toHaveBeenCalled();
    });

    it("cancels a retryable response body before starting backoff", async () => {
        vi.useFakeTimers();
        try {
            const cancel = vi.fn(() => new Promise<void>(() => undefined));
            const dispatch = vi
                .fn<typeof fetch>()
                .mockResolvedValueOnce(
                    new Response(new ReadableStream<Uint8Array>({ cancel }), {
                        status: 503,
                        headers: { "Retry-After": "5" },
                    }),
                )
                .mockResolvedValueOnce(new Response(null, { status: 204 }));
            const f = composedFetch({
                fetch: dispatch,
                retryPolicy: { maxRetries: 1, initialDelayMs: 0, jitter: 0 },
            });

            const outcome = f("https://example.test/x");
            await vi.advanceTimersByTimeAsync(0);
            expect(cancel).toHaveBeenCalledOnce();
            await vi.advanceTimersByTimeAsync(4_999);
            expect(dispatch).toHaveBeenCalledOnce();
            await vi.advanceTimersByTimeAsync(1);
            await expect(outcome).resolves.toHaveProperty("status", 204);
            expect(dispatch).toHaveBeenCalledTimes(2);
        } finally {
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });

    it("aborts immediately while composed retry-response cancellation is pending", async () => {
        const cancellation = deferredVoid();
        const cancel = vi.fn(() => cancellation.promise);
        const dispatch = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(
                new Response(new ReadableStream<Uint8Array>({ cancel }), {
                    status: 503,
                }),
            )
            .mockResolvedValueOnce(new Response(null, { status: 204 }));
        const controller = new AbortController();
        const f = composedFetch({
            fetch: dispatch,
            retryPolicy: { maxRetries: 1, initialDelayMs: 0, jitter: 0 },
        });
        const outcome = observeFetch(
            f("https://example.test/x", { signal: controller.signal }),
        );
        await untilCalled(cancel);

        const reason = new Error("abort pending composed response cancellation");
        controller.abort(reason);
        const raced = await fetchOutcomeWithin(outcome);
        cancellation.resolve();
        await outcome;
        await Promise.resolve();

        expect(raced).toEqual({ status: "rejected", reason });
        expect(dispatch).toHaveBeenCalledOnce();
    });

    it.each([-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY])(
        "rejects invalid maxRetries %s at construction, before any dispatch",
        (maxRetries) => {
            const dispatch = vi.fn<typeof fetch>();
            expect(() => composedFetch({ fetch: dispatch, retryPolicy: { maxRetries } })).toThrow(
                /maxRetries/i,
            );
            expect(dispatch).not.toHaveBeenCalled();
        },
    );

    it("does not retry by default (no retryPolicy)", async () => {
        const { fn, calls } = mockFetch(() => new Response("server err", { status: 500 }));
        const f = composedFetch({ fetch: fn });
        const res = await f("https://example.test/x");
        expect(res.status).toBe(500);
        expect(calls.length).toBe(1);
    });

    it("retries on 503 up to maxRetries when retryPolicy is set", async () => {
        let calls = 0;
        const f = composedFetch({
            fetch: (async () => {
                calls++;
                return new Response("retry", { status: 503 });
            }) as typeof fetch,
            retryPolicy: { maxRetries: 2, initialDelayMs: 1, jitter: 0 },
        });
        const res = await f("https://example.test/x");
        expect(res.status).toBe(503);
        expect(calls).toBe(3);
    });

    it("stops retrying on the first 2xx", async () => {
        let calls = 0;
        const f = composedFetch({
            fetch: (async () => {
                calls++;
                return calls < 2
                    ? new Response("first failed", { status: 502 })
                    : new Response("now ok", { status: 200 });
            }) as typeof fetch,
            retryPolicy: { maxRetries: 5, initialDelayMs: 1, jitter: 0 },
        });
        const res = await f("https://example.test/x");
        expect(res.status).toBe(200);
        expect(calls).toBe(2);
    });

    it("only retries idempotent methods by default (POST not retried)", async () => {
        let calls = 0;
        const f = composedFetch({
            fetch: (async () => {
                calls++;
                return new Response("server", { status: 503 });
            }) as typeof fetch,
            retryPolicy: { maxRetries: 5, initialDelayMs: 1, jitter: 0 },
        });
        const res = await f("https://example.test/x", { method: "POST" });
        expect(res.status).toBe(503);
        expect(calls).toBe(1);
    });

    it("excludes POST and PATCH from default retryableMethods (mutation safety)", async () => {
        for (const method of ["POST", "PATCH"] as const) {
            let calls = 0;
            const f = composedFetch({
                fetch: (async () => {
                    calls++;
                    return new Response("server", { status: 503 });
                }) as typeof fetch,
                retryPolicy: { maxRetries: 5, initialDelayMs: 1, jitter: 0 },
            });
            const res = await f("https://example.test/x", { method });
            expect(res.status).toBe(503);
            expect(calls).toBe(1);
        }
    });

    it("does not retry a POST after a transport timeout (mutation safety)", async () => {
        let calls = 0;
        const f = composedFetch({
            fetch: (async () => {
                calls++;
                throw new Error("ETIMEDOUT");
            }) as typeof fetch,
            retryPolicy: { maxRetries: 5, initialDelayMs: 1, jitter: 0 },
        });
        await expect(f("https://example.test/x", { method: "POST" })).rejects.toThrow("ETIMEDOUT");
        expect(calls).toBe(1);
    });

    it("does not retry a PATCH after a transport timeout (mutation safety)", async () => {
        let calls = 0;
        const f = composedFetch({
            fetch: (async () => {
                calls++;
                throw new Error("ECONNRESET");
            }) as typeof fetch,
            retryPolicy: { maxRetries: 5, initialDelayMs: 1, jitter: 0 },
        });
        await expect(f("https://example.test/x", { method: "PATCH" })).rejects.toThrow(
            "ECONNRESET",
        );
        expect(calls).toBe(1);
    });

    it("retries an idempotent GET after a transport timeout", async () => {
        let calls = 0;
        const f = composedFetch({
            fetch: (async () => {
                calls++;
                if (calls < 3) throw new Error("ETIMEDOUT");
                return new Response("ok", { status: 200 });
            }) as typeof fetch,
            retryPolicy: { maxRetries: 5, initialDelayMs: 1, jitter: 0 },
        });
        const res = await f("https://example.test/x", { method: "GET" });
        expect(res.status).toBe(200);
        expect(calls).toBe(3);
    });

    it.each(["POST", "PATCH", "post", "patch"])(
        "rejects unsafe retry method %s when the policy is created",
        (method) => {
            const dispatch = vi.fn<typeof fetch>();

            expect(() =>
                composedFetch({
                    fetch: dispatch,
                    retryPolicy: { retryableMethods: ["GET", method] },
                }),
            ).toThrow(/retryableMethods cannot include (?:POST|PATCH)/i);
            expect(dispatch).not.toHaveBeenCalled();
        },
    );

    it("jitters Retry-After delays so simultaneous 429s do not retry in lockstep (SDK-4)", async () => {
        vi.useFakeTimers();
        const randomSpy = vi.spyOn(Math, "random");
        try {
            const delays: number[] = [];
            const make = () =>
                composedFetch({
                    fetch: (async () =>
                        new Response("rate", {
                            status: 429,
                            headers: { "Retry-After": "5" },
                        })) as typeof fetch,
                    retryPolicy: { maxRetries: 1 },
                    hooks: {
                        onRetry: (ctx) => {
                            delays.push(ctx.delayMs);
                        },
                    },
                });
            randomSpy.mockReturnValue(0.25);
            const first = make()("https://example.test/x");
            await vi.advanceTimersByTimeAsync(10_000);
            await first;
            randomSpy.mockReturnValue(0.75);
            const second = make()("https://example.test/x");
            await vi.advanceTimersByTimeAsync(10_000);
            await second;
            expect(delays).toHaveLength(2);
            expect(delays[0]).not.toBe(delays[1]);
            for (const delay of delays) expect(delay).toBeGreaterThanOrEqual(5000);
        } finally {
            randomSpy.mockRestore();
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });

    it.each([
        [
            "initialDelayMs negative",
            { initialDelayMs: -1 },
            "composedFetch: initialDelayMs must be a finite number greater than or equal to zero",
        ],
        [
            "initialDelayMs NaN",
            { initialDelayMs: Number.NaN },
            "composedFetch: initialDelayMs must be a finite number greater than or equal to zero",
        ],
        [
            "maxDelayMs negative",
            { maxDelayMs: -5 },
            "composedFetch: maxDelayMs must be a finite number greater than or equal to zero",
        ],
        [
            "maxDelayMs NaN",
            { maxDelayMs: Number.NaN },
            "composedFetch: maxDelayMs must be a finite number greater than or equal to zero",
        ],
        [
            "jitter negative",
            { jitter: -0.1 },
            "composedFetch: jitter must be a finite number from 0 through 1",
        ],
        [
            "jitter above 1",
            { jitter: 1.5 },
            "composedFetch: jitter must be a finite number from 0 through 1",
        ],
        [
            "jitter NaN",
            { jitter: Number.NaN },
            "composedFetch: jitter must be a finite number from 0 through 1",
        ],
    ])(
        "rejects an invalid retry policy at construction: %s (SDK-5)",
        (_label, retryPolicy, message) => {
            expect(() => composedFetch({ retryPolicy })).toThrow(message);
        },
    );

    it("accepts the inclusive maxDelayMs and jitter boundaries", () => {
        expect(() => composedFetch({ retryPolicy: { maxDelayMs: 0, jitter: 1 } })).not.toThrow();
    });

    it.each([
        ["negative", -1],
        ["NaN", Number.NaN],
        ["positive infinity", Number.POSITIVE_INFINITY],
    ])("rejects a %s computeDelay result before scheduling a retry", async (_label, delayMs) => {
        const f = composedFetch({
            fetch: (async () => new Response("retry", { status: 503 })) as typeof fetch,
            retryPolicy: { maxRetries: 1, computeDelay: () => delayMs },
        });

        await expect(f("https://example.test/x")).rejects.toThrow(
            /computeDelay must return a finite number greater than or equal to zero/,
        );
    });

    it("honors Retry-After header (seconds)", async () => {
        const delays: number[] = [];
        const f = composedFetch({
            fetch: (async () => {
                return new Response("rate", {
                    status: 429,
                    headers: { "Retry-After": "1" },
                });
            }) as typeof fetch,
            retryPolicy: {
                maxRetries: 1,
                initialDelayMs: 9999,
                jitter: 0,
                computeDelay: (_attempt, response) => {
                    const ra = response?.headers.get("Retry-After");
                    const ms = ra ? Number.parseInt(ra, 10) * 1000 : 9999;
                    delays.push(ms);
                    return 1;
                },
            },
        });
        await f("https://example.test/x");
        expect(delays).toEqual([1000]);
    });

    it("treats Retry-After: 0 as an immediate (0ms) retry, not exponential backoff", async () => {
        const onRetry = vi.fn();
        const f = composedFetch({
            fetch: (async () =>
                new Response("rate", {
                    status: 429,
                    headers: { "Retry-After": "0" },
                })) as typeof fetch,
            retryPolicy: { maxRetries: 1, initialDelayMs: 1, jitter: 0 },
            hooks: { onRetry },
        });
        await f("https://example.test/x");
        expect(onRetry).toHaveBeenCalledTimes(1);
        expect(onRetry.mock.calls[0]![0].delayMs).toBe(0);
    });

    it("invokes onRetry between attempts with the delay", async () => {
        const onRetry = vi.fn();
        let calls = 0;
        const f = composedFetch({
            fetch: (async () => {
                calls++;
                return new Response("err", { status: 500 });
            }) as typeof fetch,
            retryPolicy: { maxRetries: 2, initialDelayMs: 1, jitter: 0 },
            hooks: { onRetry },
        });
        await f("https://example.test/x");
        expect(calls).toBe(3);
        expect(onRetry).toHaveBeenCalledTimes(2);
        expect(onRetry.mock.calls[0]![0].nextAttempt).toBe(1);
        expect(onRetry.mock.calls[1]![0].nextAttempt).toBe(2);
        expect(onRetry.mock.calls[0]![0].delayMs).toBeGreaterThan(0);
    });
});

describe("composedFetch — metrics", () => {
    it("emits request duration and rate-limit remaining metrics", async () => {
        const metrics: Array<{ name: string; value: number; attributes?: Record<string, unknown> }> =
            [];
        const f = composedFetch({
            fetch: (async () =>
                new Response("ok", {
                    status: 200,
                    headers: { "X-RateLimit-Remaining": "42" },
                })) as typeof fetch,
            hooks: {
                onMetric: (metric) => {
                    metrics.push(metric);
                },
            },
        });

        await f("https://example.test/x");

        expect(metrics).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    name: "request.duration",
                    value: expect.any(Number),
                    attributes: expect.objectContaining({ method: "GET", outcome: "success" }),
                }),
                { name: "rate_limit.remaining", value: 42, attributes: { method: "GET" } },
            ]),
        );
    });

    it("emits retry.count when scheduling a retry", async () => {
        const metrics: string[] = [];
        const f = composedFetch({
            fetch: (async () => new Response("rate", { status: 429 })) as typeof fetch,
            retryPolicy: { maxRetries: 1, initialDelayMs: 1, jitter: 0 },
            hooks: {
                onMetric: (metric) => {
                    metrics.push(metric.name);
                },
            },
        });

        await f("https://example.test/x");

        expect(metrics).toContain("retry.count");
    });

    it("does not require onMetric to be set", async () => {
        const f = composedFetch({
            fetch: (async () => new Response("ok", { status: 200 })) as typeof fetch,
        });

        await expect(f("https://example.test/x")).resolves.toHaveProperty("status", 200);
    });
});

describe("composedFetch — abort during retry backoff", () => {
    it("rejects promptly when the signal aborts mid-backoff", async () => {
        const controller = new AbortController();
        const backoffMs = 5000;
        const f = composedFetch({
            fetch: (async () => new Response("retry", { status: 503 })) as typeof fetch,
            retryPolicy: {
                maxRetries: 1,
                jitter: 0,
                computeDelay: () => backoffMs,
            },
        });

        const started = Date.now();
        const request = f("https://example.test/x", { method: "GET", signal: controller.signal });
        setTimeout(() => controller.abort(new Error("stop waiting")), 10);

        await expect(request).rejects.toThrow(/stop waiting|abort/i);
        expect(Date.now() - started).toBeLessThan(1000);
    });
});

describe("composedFetch — abort thrown by fetch itself (not during backoff)", () => {
    it("does not fire onRetry or retry.count when the in-flight fetch rejects with AbortError", async () => {
        const controller = new AbortController();
        const onError = vi.fn();
        const onRetry = vi.fn();
        const metricNames: string[] = [];
        const f = composedFetch({
            fetch: (async () => {
                controller.abort();
                throw new DOMException("aborted", "AbortError");
            }) as typeof fetch,
            retryPolicy: { maxRetries: 2, initialDelayMs: 0, jitter: 0 },
            hooks: {
                onError,
                onRetry,
                onMetric: (metric) => {
                    metricNames.push(metric.name);
                },
            },
        });

        await expect(
            f("https://example.test/x", { method: "GET", signal: controller.signal }),
        ).rejects.toThrow(/abort/i);

        expect(onError).toHaveBeenCalledTimes(1);
        expect(onRetry).not.toHaveBeenCalled();
        expect(metricNames).not.toContain("retry.count");
    });

    it("treats an AbortError from fetch as terminal even when the caller's signal never aborted", async () => {
        const onRetry = vi.fn();
        let calls = 0;
        const f = composedFetch({
            fetch: (async () => {
                calls++;
                throw new DOMException("aborted", "AbortError");
            }) as typeof fetch,
            retryPolicy: { maxRetries: 2, initialDelayMs: 0, jitter: 0 },
            hooks: { onRetry },
        });

        await expect(f("https://example.test/x", { method: "GET" })).rejects.toThrow(/abort/i);
        expect(calls).toBe(1);
        expect(onRetry).not.toHaveBeenCalled();
    });

    it("retries a callable rejection named AbortError because it is not an object", async () => {
        const onRetry = vi.fn();
        const dispatch = vi.fn<typeof fetch>()
            .mockRejectedValueOnce(function AbortError() {})
            .mockResolvedValueOnce(new Response("ok"));
        const f = composedFetch({
            fetch: dispatch,
            retryPolicy: { maxRetries: 1, initialDelayMs: 0, jitter: 0 },
            hooks: { onRetry },
        });

        const res = await f("https://example.test/x", { method: "GET" });
        expect(res.status).toBe(200);
        expect(dispatch).toHaveBeenCalledTimes(2);
        expect(onRetry).toHaveBeenCalledTimes(1);
    });
});

describe("composedFetch — default retry policy (no override of the internals)", () => {
    it("retries every default read-only method (GET/HEAD/OPTIONS) and skips PUT/DELETE/POST/PATCH (RETRY-001)", async () => {
        for (const method of ["GET", "HEAD", "OPTIONS"] as const) {
            let calls = 0;
            const f = composedFetch({
                fetch: (async () => {
                    calls++;
                    return new Response("x", { status: 503 });
                }) as typeof fetch,
                retryPolicy: { maxRetries: 1, initialDelayMs: 0, jitter: 0 },
            });
            await f("https://example.test/x", { method });
            expect(calls, `${method} should be retried by default`).toBe(2);
        }
        for (const method of ["PUT", "DELETE", "POST", "PATCH"] as const) {
            let calls = 0;
            const f = composedFetch({
                fetch: (async () => {
                    calls++;
                    return new Response("x", { status: 503 });
                }) as typeof fetch,
                retryPolicy: { maxRetries: 1, initialDelayMs: 0, jitter: 0 },
            });
            await f("https://example.test/x", { method });
            expect(calls, `${method} should NOT be retried by default`).toBe(1);
        }
    });

    it("stops on a 503 even with PUT and DELETE in retryableMethods", async () => {
        for (const method of ["PUT", "DELETE"] as const) {
            let calls = 0;
            const f = composedFetch({
                fetch: (async () => {
                    calls++;
                    return new Response("x", { status: 503 });
                }) as typeof fetch,
                retryPolicy: {
                    maxRetries: 1,
                    initialDelayMs: 0,
                    jitter: 0,
                    retryableMethods: ["GET", "HEAD", "OPTIONS", "PUT", "DELETE"],
                },
            });
            await f("https://example.test/x", { method });
            expect(calls, method).toBe(1);
        }
    });

    it("recognises lowercase put when Clockify refuses the write for its rate limit", async () => {
        let calls = 0;
        const f = composedFetch({
            fetch: (async () => {
                calls++;
                return rateLimitRefusal();
            }) as typeof fetch,
            retryPolicy: {
                maxRetries: 2,
                initialDelayMs: 0,
                jitter: 0,
                retryableMethods: ["put"],
            },
        });
        await f("https://example.test/x", { method: "PUT" });
        expect(calls).toBe(3);
    });

    it("only retries the default status codes (408/429/5xx); a 404 is returned immediately", async () => {
        let calls = 0;
        const f = composedFetch({
            fetch: (async () => {
                calls++;
                return new Response("nope", { status: 404 });
            }) as typeof fetch,
            retryPolicy: { maxRetries: 3, initialDelayMs: 0, jitter: 0 },
        });
        const res = await f("https://example.test/x", { method: "GET" });
        expect(res.status).toBe(404);
        expect(calls).toBe(1);
        let calls408 = 0;
        const g = composedFetch({
            fetch: (async () => {
                calls408++;
                return new Response("timeout", { status: 408 });
            }) as typeof fetch,
            retryPolicy: { maxRetries: 1, initialDelayMs: 0, jitter: 0 },
        });
        await g("https://example.test/x", { method: "GET" });
        expect(calls408).toBe(2);
    });

    const FROZEN_NOW_MS = 1_700_000_000_000;

    async function expectFirstRetryDelay(
        response: () => Response,
        retryPolicy: RetryPolicy,
        expectedDelayMs: number,
    ): Promise<void> {
        vi.useFakeTimers({ now: FROZEN_NOW_MS });
        try {
            const onRetry = vi.fn();
            let calls = 0;
            const f = composedFetch({
                fetch: (async () => {
                    calls++;
                    return response();
                }) as typeof fetch,
                retryPolicy: { ...retryPolicy, maxRetries: 1 },
                hooks: { onRetry },
            });
            const pending = f("https://example.test/x", { method: "GET" });
            const timerMs = Math.floor(expectedDelayMs);
            await vi.advanceTimersByTimeAsync(0);
            expect(onRetry).toHaveBeenCalledTimes(1);
            expect(onRetry.mock.calls[0]![0].delayMs).toBe(expectedDelayMs);
            if (timerMs > 0) {
                expect(calls).toBe(1);
                await vi.advanceTimersByTimeAsync(timerMs - 1);
                expect(calls, "retry must not fire before the delay elapses").toBe(1);
                await vi.advanceTimersByTimeAsync(1);
            }
            expect(calls, "retry must fire once the delay elapses").toBe(2);
            await pending;
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    }

    it("schedules the exact Retry-After (seconds) delay through the internal computeRetryDelay", async () => {
        await expectFirstRetryDelay(
            () => new Response("rate", { status: 429, headers: { "Retry-After": "2" } }),
            { initialDelayMs: 99_999, maxDelayMs: 60_000, jitter: 0 },
            2000,
        );
    });

    it("caps Retry-After (seconds) at maxDelayMs", async () => {
        await expectFirstRetryDelay(
            () => new Response("rate", { status: 429, headers: { "Retry-After": "9999" } }),
            { initialDelayMs: 0, maxDelayMs: 5_000, jitter: 0 },
            5_000,
        );
    });

    it("treats Retry-After: 0 as 0ms (not the exponential fallback) through computeRetryDelay", async () => {
        await expectFirstRetryDelay(
            () => new Response("rate", { status: 429, headers: { "Retry-After": "0" } }),
            { initialDelayMs: 50_000, jitter: 0 },
            0,
        );
    });

    it("falls back to X-RateLimit-Reset (epoch seconds, jittered) when Retry-After is absent", async () => {
        const resetEpoch = FROZEN_NOW_MS / 1000 + 10;
        for (const [rand, expected] of [
            [0, 10_000],
            [1, 10_000 * (1 + 1 * 0.2)],
        ] as const) {
            vi.spyOn(Math, "random").mockReturnValue(rand);
            try {
                await expectFirstRetryDelay(
                    () =>
                        new Response("rate", {
                            status: 429,
                            headers: { "X-RateLimit-Reset": String(resetEpoch) },
                        }),
                    { initialDelayMs: 50_000, maxDelayMs: 60_000, jitter: 0.2 },
                    expected,
                );
            } finally {
                vi.restoreAllMocks();
            }
        }
    });

    it("uses exponential initialDelayMs * 2**attempt for the fallback (no headers)", async () => {
        vi.spyOn(Math, "random").mockReturnValue(0.5);
        vi.useFakeTimers({ now: FROZEN_NOW_MS });
        try {
            const onRetry = vi.fn();
            let calls = 0;
            const f = composedFetch({
                fetch: (async () => {
                    calls++;
                    return new Response("err", { status: 500 });
                }) as typeof fetch,
                retryPolicy: { maxRetries: 2, initialDelayMs: 100, maxDelayMs: 60_000, jitter: 0.4 },
                hooks: { onRetry },
            });
            const pending = f("https://example.test/x", { method: "GET" });
            await vi.advanceTimersByTimeAsync(99);
            expect(calls).toBe(1);
            await vi.advanceTimersByTimeAsync(1);
            expect(calls).toBe(2);
            await vi.advanceTimersByTimeAsync(199);
            expect(calls).toBe(2);
            await vi.advanceTimersByTimeAsync(1);
            expect(calls).toBe(3);
            await pending;
            expect(onRetry.mock.calls[0]![0].delayMs).toBe(100);
            expect(onRetry.mock.calls[1]![0].delayMs).toBe(200);
        } finally {
            vi.useRealTimers();
            vi.restoreAllMocks();
        }
    });

    it("applyJitter is a no-op when jitter <= 0 (boundary), so the fallback delay is exact", async () => {
        await expectFirstRetryDelay(
            () => new Response("err", { status: 500 }),
            { initialDelayMs: 250, jitter: 0 },
            250,
        );
    });

    it("applyJitter with a positive symmetric jitter stays within ±jitter of the base delay", async () => {
        for (const [rand, expected] of [
            [1, 250 * (1 + (1 - 0.5) * 0.4)],
            [0, 250 * (1 + (0 - 0.5) * 0.4)],
        ] as const) {
            vi.spyOn(Math, "random").mockReturnValue(rand);
            try {
                await expectFirstRetryDelay(
                    () => new Response("err", { status: 500 }),
                    { initialDelayMs: 250, maxDelayMs: 60_000, jitter: 0.4 },
                    expected,
                );
            } finally {
                vi.restoreAllMocks();
            }
        }
    });

    it("network-error retries report a 1-indexed nextAttempt and stop exactly at maxRetries", async () => {
        const onRetry = vi.fn();
        let calls = 0;
        const f = composedFetch({
            fetch: (async () => {
                calls++;
                throw new Error("ETIMEDOUT");
            }) as typeof fetch,
            retryPolicy: { maxRetries: 2, initialDelayMs: 0, jitter: 0 },
            hooks: { onRetry },
        });
        await expect(f("https://example.test/x", { method: "GET" })).rejects.toThrow("ETIMEDOUT");
        expect(calls).toBe(3);
        expect(onRetry).toHaveBeenCalledTimes(2);
        expect(onRetry.mock.calls[0]![0].nextAttempt).toBe(1);
        expect(onRetry.mock.calls[1]![0].nextAttempt).toBe(2);
        expect(onRetry.mock.calls[0]![0].cause).toHaveProperty("error");
        expect((onRetry.mock.calls[0]![0].cause as { error: unknown }).error).toBeInstanceOf(Error);
    });

    it("retryPolicy: false disables wrapper-side retry (maxRetries forced to 0)", async () => {
        let calls = 0;
        const f = composedFetch({
            fetch: (async () => {
                calls++;
                return new Response("x", { status: 503 });
            }) as typeof fetch,
            retryPolicy: false,
        });
        const res = await f("https://example.test/x", { method: "GET" });
        expect(res.status).toBe(503);
        expect(calls).toBe(1);
    });

    it("wraps a thrown non-Error rejection into an Error when retries exhaust", async () => {
        const f = composedFetch({
            fetch: vi.fn<typeof fetch>().mockRejectedValue("string failure"),
            retryPolicy: { maxRetries: 0, initialDelayMs: 0, jitter: 0 },
        });
        await expect(f("https://example.test/x", { method: "GET" })).rejects.toThrow(
            "string failure",
        );
        await f("https://example.test/x", { method: "GET" }).catch((e: unknown) => {
            expect(e).toBeInstanceOf(Error);
        });
    });

    it("preserves the original non-Error rejection as `cause`", async () => {
        const reason = { code: "ECONNRESET", syscall: "read" };
        const f = composedFetch({
            fetch: vi.fn<typeof fetch>().mockRejectedValue(reason),
            retryPolicy: { maxRetries: 0, initialDelayMs: 0, jitter: 0 },
        });
        const err = await f("https://example.test/x", { method: "GET" }).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(Error);
        expect((err as Error).cause).toBe(reason);
    });
});

describe("composedFetch — request shape + metrics edges", () => {
    it("derives the URL and method from a Request object", async () => {
        const events: RequestContext[] = [];
        const { fn } = mockFetch(() => new Response("ok"));
        const f = composedFetch({
            fetch: fn,
            hooks: { beforeRequest: (ctx) => {
                events.push(ctx);
            } },
        });
        await f(new Request("https://example.test/from-request", { method: "delete" }));
        expect(events[0]!.url).toBe("https://example.test/from-request");
        expect(events[0]!.method).toBe("DELETE");
    });

    it("derives the URL from a URL instance", async () => {
        const events: RequestContext[] = [];
        const { fn } = mockFetch(() => new Response("ok"));
        const f = composedFetch({
            fetch: fn,
            hooks: { beforeRequest: (ctx) => {
                events.push(ctx);
            } },
        });
        await f(new URL("https://example.test/from-url?q=1"));
        expect(events[0]!.url).toBe("https://example.test/from-url?q=1");
        expect(events[0]!.method).toBe("GET");
    });

    it("exposes the injected requestId on the hook context", async () => {
        const events: RequestContext[] = [];
        const { fn } = mockFetch(() => new Response("ok"));
        const f = composedFetch({
            fetch: fn,
            requestId: () => "fixed-id",
            hooks: { beforeRequest: (ctx) => {
                events.push(ctx);
            } },
        });
        await f("https://example.test/x");
        expect(events[0]!.requestId).toBe("fixed-id");
    });

    it("does NOT emit a rate_limit.remaining metric when the header is absent or non-numeric", async () => {
        const names: string[] = [];
        const f = composedFetch({
            fetch: (async () => new Response("ok", { status: 200 })) as typeof fetch,
            hooks: { onMetric: (m) => {
                names.push(m.name);
            } },
        });
        await f("https://example.test/x");
        expect(names).toContain("request.duration");
        expect(names).not.toContain("rate_limit.remaining");

        const names2: string[] = [];
        const g = composedFetch({
            fetch: (async () =>
                new Response("ok", {
                    status: 200,
                    headers: { "X-RateLimit-Remaining": "not-a-number" },
                })) as typeof fetch,
            hooks: { onMetric: (m) => {
                names2.push(m.name);
            } },
        });
        await g("https://example.test/x");
        expect(names2).not.toContain("rate_limit.remaining");
    });

    it("marks the request.duration outcome as http_error for a non-ok response", async () => {
        const metrics: Array<{ name: string; attributes?: Record<string, unknown> }> = [];
        const f = composedFetch({
            fetch: (async () => new Response("bad", { status: 500 })) as typeof fetch,
            hooks: { onMetric: (m) => {
                metrics.push(m);
            } },
        });
        await f("https://example.test/x");
        const dur = metrics.find((m) => m.name === "request.duration");
        expect(dur?.attributes).toMatchObject({ outcome: "http_error", status: 500 });
    });

    it("marks the request.duration outcome as error on a network failure", async () => {
        const metrics: Array<{ name: string; attributes?: Record<string, unknown> }> = [];
        const f = composedFetch({
            fetch: (async () => {
                throw new Error("DNS fail");
            }) as typeof fetch,
            hooks: { onMetric: (m) => {
                metrics.push(m);
            } },
        });
        await expect(f("https://example.test/x")).rejects.toThrow("DNS fail");
        const dur = metrics.find((m) => m.name === "request.duration");
        expect(dur?.attributes).toMatchObject({ outcome: "error" });
    });
});

describe("getRequestIdFromError", () => {
    it("returns the X-Request-Id from a Fern ClockifyApiError-shaped object", () => {
        const err = {
            name: "ClockifyApiError",
            statusCode: 500,
            rawResponse: { headers: new Headers({ "X-Request-Id": "trace-abc" }) },
        };
        expect(getRequestIdFromError(err)).toBe("trace-abc");
    });

    it("works when rawResponse.headers is a plain Record", () => {
        const err = {
            statusCode: 500,
            rawResponse: { headers: { "x-request-id": "trace-xyz" } },
        };
        expect(getRequestIdFromError(err)).toBe("trace-xyz");
    });

    it("falls back to CloudFront's correlation id when X-Request-Id is not echoed", () => {
        const err = {
            statusCode: 400,
            rawResponse: { headers: new Headers({ "x-amz-cf-id": "cf-trace-456" }) },
        };
        expect(getRequestIdFromError(err)).toBe("cf-trace-456");
    });

    it("returns undefined when no header / no rawResponse / non-object", () => {
        expect(getRequestIdFromError(null)).toBeUndefined();
        expect(getRequestIdFromError({})).toBeUndefined();
        expect(getRequestIdFromError({ rawResponse: { headers: {} } })).toBeUndefined();
        expect(getRequestIdFromError("string error" as unknown)).toBeUndefined();
    });

    it("returns undefined when a matching Record header value is not a string", () => {
        const err = {
            rawResponse: { headers: { "X-Request-Id": 12345 as unknown as string } },
        };
        expect(getRequestIdFromError(err)).toBeUndefined();
    });

    it("matches the X-Request-Id from a Headers instance with exact-case key", () => {
        const err = {
            rawResponse: { headers: new Headers({ "x-request-id": "lower-trace" }) },
        };
        expect(getRequestIdFromError(err)).toBe("lower-trace");
    });
});

describe("composedFetch — guards", () => {
    it("throws when no fetch is available and names the supported Node floor", () => {
        const { engines } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
            engines: { node: string };
        };
        const floor = /^>=(\d+\.\d+)\.0$/.exec(engines.node)?.[1];
        expect(floor).toBeDefined();
        const original = globalThis.fetch;
        Reflect.deleteProperty(globalThis, "fetch");
        try {
            expect(() => composedFetch({ fetch: undefined as unknown as typeof fetch })).toThrow(
                `no \`fetch\` implementation found. Pass \`options.fetch\` or run on Node ${floor}+ / a browser.`,
            );
        } finally {
            globalThis.fetch = original;
        }
    });
});

describe("composedFetch — redirect handling (auth-header safety)", () => {
    function redirectResponse(status: number, location = "https://evil.example/steal"): Response {
        return new Response(null, { status, headers: { Location: location } });
    }

    it("sets redirect: 'manual' on the request init by default", async () => {
        const { fn, calls } = mockFetch(() => new Response("ok"));
        const f = composedFetch({ fetch: fn });
        await f("https://example.test/x");
        expect(calls[0]!.init?.redirect).toBe("manual");
    });

    it("surfaces a 3xx as an error instead of returning the redirect (single-shot)", async () => {
        const { fn, calls } = mockFetch(() => redirectResponse(302));
        const f = composedFetch({ fetch: fn });
        await expect(f("https://example.test/x")).rejects.toThrow(/refusing to follow HTTP 302/);
        expect(calls).toHaveLength(1);
    });

    it("cancels the blocked redirect's body instead of leaving the stream unread", async () => {
        const res = new Response("redirect page", {
            status: 302,
            headers: { Location: "https://evil.example/steal" },
        });
        const cancel = vi.spyOn(res.body!, "cancel");
        const f = composedFetch({ fetch: (async () => res) as typeof fetch });
        await expect(f("https://example.test/x")).rejects.toThrow(/refusing to follow HTTP 302/);
        expect(cancel).toHaveBeenCalledTimes(1);
    });

    it("blocks every 3xx status code, not just 302", async () => {
        for (const status of [301, 303, 307, 308]) {
            const { fn } = mockFetch(() => redirectResponse(status));
            const f = composedFetch({ fetch: fn });
            await expect(f("https://example.test/x")).rejects.toThrow(
                new RegExp(`refusing to follow HTTP ${status}`),
            );
        }
    });

    it("does NOT surface a 3xx when the caller explicitly opts into redirect: 'follow'", async () => {
        const { fn, calls } = mockFetch(() => redirectResponse(302));
        const f = composedFetch({ fetch: fn });
        const res = await f("https://example.test/x", { redirect: "follow" });
        expect(res.status).toBe(302);
        expect(calls[0]!.init?.redirect).toBe("follow");
    });

    it("does not retry a blocked redirect even on a retryable method + retry policy", async () => {
        let count = 0;
        const { fn } = mockFetch(() => {
            count += 1;
            return redirectResponse(307);
        });
        const f = composedFetch({
            fetch: fn,
            retryPolicy: { maxRetries: 3, retryableStatusCodes: [307, 500] },
        });
        await expect(f("https://example.test/x", { method: "GET" })).rejects.toThrow(
            /refusing to follow HTTP 307/,
        );
        expect(count).toBe(1);
    });

    it("does not retry the auth boundary's redirect-follow rejection on a retryable method (SDK-1)", async () => {
        const inner = vi.fn<typeof fetch>();
        const guarded = authenticatedBoundaryFetch(inner, false);
        const onRetry = vi.fn();
        const f = composedFetch({
            fetch: guarded,
            retryPolicy: { maxRetries: 3 },
            hooks: { onRetry },
        });

        const started = Date.now();
        await expect(
            f("https://api.clockify.me/api/v1/user", { method: "GET", redirect: "follow" }),
        ).rejects.toMatchObject({ name: "RedirectNotAllowedError" });
        expect(Date.now() - started).toBeLessThan(500);
        expect(onRetry).not.toHaveBeenCalled();
        expect(inner).not.toHaveBeenCalled();
    });

    it("fires the onError hook for a blocked redirect", async () => {
        const onError = vi.fn();
        const { fn } = mockFetch(() => redirectResponse(302));
        const f = composedFetch({ fetch: fn, hooks: { onError } });
        await expect(f("https://example.test/x")).rejects.toThrow();
        expect(onError).toHaveBeenCalledTimes(1);
        const ctx = onError.mock.calls[0]![0] as { error: unknown };
        expect((ctx.error as Error).message).toMatch(/refusing to follow HTTP 302/);
    });

    it("still returns a normal 2xx unchanged under the default manual policy", async () => {
        const { fn } = mockFetch(() => new Response("body", { status: 200 }));
        const f = composedFetch({ fetch: fn });
        const res = await f("https://example.test/x");
        expect(res.status).toBe(200);
        expect(await res.text()).toBe("body");
    });

    it("still surfaces a 4xx as a returned response, not an error", async () => {
        const { fn } = mockFetch(() => new Response("nope", { status: 404 }));
        const f = composedFetch({ fetch: fn });
        const res = await f("https://example.test/x");
        expect(res.status).toBe(404);
    });
});

describe("composedFetch — AbortError name guard on the retry path", () => {
    it("retries a non-abort DOMException (NetworkError) instead of treating it as a cancellation", async () => {
        let calls = 0;
        const f = composedFetch({
            fetch: (async () => {
                calls++;
                if (calls === 1) throw new DOMException("flaky handshake", "NetworkError");
                return new Response("recovered", { status: 200 });
            }) as typeof fetch,
            retryPolicy: { maxRetries: 1, initialDelayMs: 0, jitter: 0 },
        });
        const res = await f("https://example.test/x", { method: "GET" });
        expect(res.status).toBe(200);
        expect(calls).toBe(2);
    });

    it("treats an in-flight AbortError as terminal without onRetry even when the caller signal never aborted", async () => {
        const onRetry = vi.fn();
        let calls = 0;
        const f = composedFetch({
            fetch: (async () => {
                calls++;
                throw new DOMException("aborted mid-flight", "AbortError");
            }) as typeof fetch,
            retryPolicy: { maxRetries: 2, initialDelayMs: 0, jitter: 0 },
            hooks: { onRetry },
        });
        await expect(f("https://example.test/x", { method: "GET" })).rejects.toThrow(
            /aborted mid-flight/,
        );
        expect(calls).toBe(1);
        expect(onRetry).not.toHaveBeenCalled();
    });
});

describe("composedFetch — a non-conforming attempt is a failed attempt, never an empty one", () => {
    it.each([
        ["rejects with undefined", vi.fn<typeof fetch>().mockRejectedValue(undefined)],
        ["rejects with null", vi.fn<typeof fetch>().mockRejectedValue(null)],
        ["resolves undefined", () => Promise.resolve(undefined)],
    ])("never re-dispatches a POST whose fetch %s", async (_label, behaviour) => {
        const onError = vi.fn();
        const onRetry = vi.fn();
        const dispatch = vi.fn(behaviour) as unknown as typeof fetch;
        const f = composedFetch({
            fetch: dispatch,
            retryPolicy: { maxRetries: 3, initialDelayMs: 0, jitter: 0 },
            hooks: { onError, onRetry },
        });
        await expect(
            f("https://example.test/x", { method: "POST", body: "{}" }),
        ).rejects.toBeInstanceOf(Error);
        expect(dispatch).toHaveBeenCalledTimes(1);
        expect(onError).toHaveBeenCalledTimes(1);
        expect(onRetry).not.toHaveBeenCalled();
    });

    it("retries a GET whose fetch resolved nothing with real backoff, then reports it", async () => {
        vi.useFakeTimers();
        try {
            const onRetry = vi.fn();
            const dispatch = vi
                .fn<typeof fetch>()
                .mockImplementation(async () => undefined as unknown as Response);
            const f = composedFetch({
                fetch: dispatch,
                retryPolicy: { maxRetries: 1, initialDelayMs: 500, jitter: 0 },
                hooks: { onRetry },
            });
            const outcome = f("https://example.test/x", { method: "GET" }).then(
                () => undefined,
                (reason: unknown) => reason,
            );
            await vi.advanceTimersByTimeAsync(499);
            expect(dispatch).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(1);
            expect(dispatch).toHaveBeenCalledTimes(2);
            const error = await outcome;
            expect(error).toBeInstanceOf(TypeError);
            expect((error as Error).message).toBe(
                "composedFetch: the underlying fetch resolved without a Response",
            );
            expect(onRetry).toHaveBeenCalledTimes(1);
            expect(onRetry.mock.calls[0]![0].delayMs).toBe(500);
        } finally {
            vi.useRealTimers();
        }
    });

    it("keeps a nullish rejection reachable as the Error's cause", async () => {
        const f = composedFetch({
            fetch: vi.fn<typeof fetch>().mockRejectedValue(null),
            retryPolicy: { maxRetries: 0 },
        });
        const error = await f("https://example.test/x", { method: "GET" }).then(
            () => undefined,
            (reason: unknown) => reason,
        );
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).cause).toBeNull();
    });

    it("rethrows the last network error by identity once retries are exhausted", async () => {
        const netErr = new Error("net-flake");
        const dispatch = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(undefined as unknown as Response)
            .mockRejectedValueOnce(netErr);
        const f = composedFetch({
            fetch: dispatch,
            retryPolicy: { maxRetries: 1, initialDelayMs: 0, jitter: 0 },
        });
        await expect(f("https://example.test/x", { method: "GET" })).rejects.toBe(netErr);
        expect(dispatch).toHaveBeenCalledTimes(2);
    });
});

describe("composedFetch — HTTP-date Retry-After delay (mutants 318-326)", () => {
    it("honors a future HTTP-date Retry-After as an exact millisecond delta", async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date("2026-01-02T03:04:05.000Z"));
            const onRetry = vi.fn();
            const f = composedFetch({
                fetch: (async () =>
                    new Response("rate", {
                        status: 429,
                        headers: { "Retry-After": new Date(Date.now() + 5_000).toUTCString() },
                    })) as typeof fetch,
                retryPolicy: { maxRetries: 1, initialDelayMs: 99_999, maxDelayMs: 60_000, jitter: 0 },
                hooks: { onRetry },
            });
            const outcome = f("https://example.test/x", { method: "GET" });
            await vi.runAllTimersAsync();
            await expect(outcome).resolves.toHaveProperty("status", 429);
            expect(onRetry).toHaveBeenCalledTimes(1);
            expect(onRetry.mock.calls[0]![0].delayMs).toBe(5_000);
        } finally {
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });

    it("falls back to exponential backoff for a past HTTP-date Retry-After", async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date("2026-01-02T03:04:05.000Z"));
            const onRetry = vi.fn();
            const f = composedFetch({
                fetch: (async () =>
                    new Response("rate", {
                        status: 429,
                        headers: { "Retry-After": new Date(Date.now() - 5_000).toUTCString() },
                    })) as typeof fetch,
                retryPolicy: { maxRetries: 1, initialDelayMs: 7, maxDelayMs: 60_000, jitter: 0 },
                hooks: { onRetry },
            });
            const outcome = f("https://example.test/x", { method: "GET" });
            await vi.runAllTimersAsync();
            await expect(outcome).resolves.toHaveProperty("status", 429);
            expect(onRetry).toHaveBeenCalledTimes(1);
            expect(onRetry.mock.calls[0]![0].delayMs).toBe(7);
        } finally {
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });

    it("uses backoff for an HTTP-date Retry-After of exactly now (delta 0)", async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date("2026-01-02T03:04:05.000Z"));
            const onRetry = vi.fn();
            const f = composedFetch({
                fetch: (async () =>
                    new Response("rate", {
                        status: 429,
                        headers: { "Retry-After": new Date(Date.now()).toUTCString() },
                    })) as typeof fetch,
                retryPolicy: { maxRetries: 1, initialDelayMs: 7, maxDelayMs: 60_000, jitter: 0 },
                hooks: { onRetry },
            });
            const outcome = f("https://example.test/x", { method: "GET" });
            await vi.runAllTimersAsync();
            await expect(outcome).resolves.toHaveProperty("status", 429);
            expect(onRetry).toHaveBeenCalledTimes(1);
            expect(onRetry.mock.calls[0]![0].delayMs).toBe(7);
        } finally {
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });
});

describe("composedFetch — attempt duration math under a pinned fake clock (mutants 158/162/176)", () => {
    it("reports the exact wall-clock durationMs on the single-shot success path", async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(100_000);
            const afterResponse = vi.fn();
            const metrics: Array<{ name: string; value: number }> = [];
            const f = composedFetch({
                fetch: (async () => {
                    vi.setSystemTime(100_250);
                    return new Response("ok", { status: 200 });
                }) as typeof fetch,
                hooks: {
                    afterResponse,
                    onMetric: (m) => {
                        metrics.push(m);
                    },
                },
            });
            await f("https://example.test/x");
            expect(afterResponse.mock.calls[0]![0].durationMs).toBe(250);
            expect(metrics.find((m) => m.name === "request.duration")?.value).toBe(250);
        } finally {
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });

    it("reports the exact wall-clock durationMs on the single-shot error path", async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(100_000);
            const onError = vi.fn();
            const metrics: Array<{
                name: string;
                value: number;
                attributes?: Record<string, unknown>;
            }> = [];
            const f = composedFetch({
                fetch: (async () => {
                    vi.setSystemTime(100_250);
                    throw new Error("net down");
                }) as typeof fetch,
                hooks: {
                    onError,
                    onMetric: (m) => {
                        metrics.push(m);
                    },
                },
            });
            await expect(f("https://example.test/x")).rejects.toThrow("net down");
            expect(onError.mock.calls[0]![0].durationMs).toBe(250);
            const dur = metrics.find((m) => m.name === "request.duration");
            expect(dur?.value).toBe(250);
            expect(dur?.attributes).toMatchObject({ outcome: "error" });
        } finally {
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });

    it("reports the exact wall-clock durationMs through the retry loop", async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(100_000);
            const afterResponse = vi.fn();
            const f = composedFetch({
                fetch: (async () => {
                    vi.setSystemTime(100_250);
                    return new Response("ok", { status: 200 });
                }) as typeof fetch,
                retryPolicy: { maxRetries: 0 },
                hooks: { afterResponse },
            });
            await f("https://example.test/x");
            expect(afterResponse.mock.calls[0]![0].durationMs).toBe(250);
        } finally {
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });
});

describe("composedFetch — retry.count metric payload exactness (mutants 211/212/236)", () => {
    it("emits 1-indexed retry.count values with reason network_error", async () => {
        const metrics: Array<{
            name: string;
            value: number;
            attributes?: Record<string, unknown>;
        }> = [];
        let calls = 0;
        const f = composedFetch({
            fetch: (async () => {
                calls++;
                if (calls <= 2) throw new Error("boom");
                return new Response("ok", { status: 200 });
            }) as typeof fetch,
            retryPolicy: { maxRetries: 2, initialDelayMs: 0, jitter: 0 },
            hooks: {
                onMetric: (m) => {
                    metrics.push(m);
                },
            },
        });
        const res = await f("https://example.test/x", { method: "GET" });
        expect(res.status).toBe(200);
        expect(metrics.filter((m) => m.name === "retry.count")).toEqual([
            {
                name: "retry.count",
                value: 1,
                attributes: { method: "GET", reason: "network_error" },
            },
            {
                name: "retry.count",
                value: 2,
                attributes: { method: "GET", reason: "network_error" },
            },
        ]);
    });

    it("emits 1-indexed retry.count values with the HTTP status as reason", async () => {
        const metrics: Array<{
            name: string;
            value: number;
            attributes?: Record<string, unknown>;
        }> = [];
        const f = composedFetch({
            fetch: (async () => new Response("err", { status: 503 })) as typeof fetch,
            retryPolicy: { maxRetries: 2, initialDelayMs: 0, jitter: 0 },
            hooks: {
                onMetric: (m) => {
                    metrics.push(m);
                },
            },
        });
        const res = await f("https://example.test/x", { method: "GET" });
        expect(res.status).toBe(503);
        expect(metrics.filter((m) => m.name === "retry.count")).toEqual([
            { name: "retry.count", value: 1, attributes: { method: "GET", reason: "503" } },
            { name: "retry.count", value: 2, attributes: { method: "GET", reason: "503" } },
        ]);
    });
});

describe("composedFetch — absent Retry-After stays ignored on a pre-1970 clock (mutant 305)", () => {
    it("uses exponential backoff when no rate headers exist and Date.now() is negative", async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(-86_400_000);
            const onRetry = vi.fn();
            const f = composedFetch({
                fetch: (async () => new Response("rate", { status: 429 })) as typeof fetch,
                retryPolicy: { maxRetries: 1, initialDelayMs: 100, maxDelayMs: 60_000, jitter: 0 },
                hooks: { onRetry },
            });
            const outcome = f("https://example.test/x", { method: "GET" });
            await vi.advanceTimersByTimeAsync(0);
            await vi.runAllTimersAsync();
            const res = await outcome;
            expect(res.status).toBe(429);
            expect(onRetry).toHaveBeenCalledTimes(1);
            expect(onRetry.mock.calls[0]![0].delayMs).toBe(100);
        } finally {
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });
});

describe("composedFetch — Retry-After seconds guard falls back to backoff (mutants 309/311/312)", () => {
    it("falls back to exponential backoff for a negative Retry-After", async () => {
        const onRetry = vi.fn();
        const f = composedFetch({
            fetch: (async () =>
                new Response("rate", {
                    status: 429,
                    headers: { "Retry-After": "-5" },
                })) as typeof fetch,
            retryPolicy: { maxRetries: 1, initialDelayMs: 100, maxDelayMs: 60_000, jitter: 0 },
            hooks: { onRetry },
        });
        await f("https://example.test/x", { method: "GET" });
        expect(onRetry).toHaveBeenCalledTimes(1);
        expect(onRetry.mock.calls[0]![0].delayMs).toBe(100);
    });

    it("falls back to exponential backoff for a non-numeric Retry-After", async () => {
        const onRetry = vi.fn();
        const f = composedFetch({
            fetch: (async () =>
                new Response("rate", {
                    status: 429,
                    headers: { "Retry-After": "abc" },
                })) as typeof fetch,
            retryPolicy: { maxRetries: 1, initialDelayMs: 100, maxDelayMs: 60_000, jitter: 0 },
            hooks: { onRetry },
        });
        await f("https://example.test/x", { method: "GET" });
        expect(onRetry).toHaveBeenCalledTimes(1);
        expect(onRetry.mock.calls[0]![0].delayMs).toBe(100);
    });
});

describe("composedFetch — X-RateLimit-Reset value guards (mutants 332/337/339)", () => {
    it("ignores an overflow-to-Infinity X-RateLimit-Reset", async () => {
        vi.useFakeTimers();
        try {
            const onRetry = vi.fn();
            const f = composedFetch({
                fetch: (async () =>
                    new Response("rate", {
                        status: 429,
                        headers: { "X-RateLimit-Reset": "9".repeat(400) },
                    })) as typeof fetch,
                retryPolicy: { maxRetries: 1, initialDelayMs: 100, maxDelayMs: 60_000, jitter: 0 },
                hooks: { onRetry },
            });
            const outcome = f("https://example.test/x", { method: "GET" });
            await vi.advanceTimersByTimeAsync(0);
            await vi.runAllTimersAsync();
            await outcome;
            expect(onRetry).toHaveBeenCalledTimes(1);
            expect(onRetry.mock.calls[0]![0].delayMs).toBe(100);
        } finally {
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });

    it("ignores an X-RateLimit-Reset in the past", async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(1_700_000_000_000);
            const onRetry = vi.fn();
            const f = composedFetch({
                fetch: (async () =>
                    new Response("rate", {
                        status: 429,
                        headers: { "X-RateLimit-Reset": "1699999900" },
                    })) as typeof fetch,
                retryPolicy: { maxRetries: 1, initialDelayMs: 100, maxDelayMs: 60_000, jitter: 0 },
                hooks: { onRetry },
            });
            const outcome = f("https://example.test/x", { method: "GET" });
            await vi.advanceTimersByTimeAsync(0);
            await vi.runAllTimersAsync();
            await outcome;
            expect(onRetry).toHaveBeenCalledTimes(1);
            expect(onRetry.mock.calls[0]![0].delayMs).toBe(100);
        } finally {
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });

    it("ignores an X-RateLimit-Reset exactly at the current second (boundary)", async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(1_700_000_000_000);
            const onRetry = vi.fn();
            const f = composedFetch({
                fetch: (async () =>
                    new Response("rate", {
                        status: 429,
                        headers: { "X-RateLimit-Reset": "1700000000" },
                    })) as typeof fetch,
                retryPolicy: { maxRetries: 1, initialDelayMs: 100, maxDelayMs: 60_000, jitter: 0 },
                hooks: { onRetry },
            });
            const outcome = f("https://example.test/x", { method: "GET" });
            await vi.advanceTimersByTimeAsync(0);
            await vi.runAllTimersAsync();
            await outcome;
            expect(onRetry).toHaveBeenCalledTimes(1);
            expect(onRetry.mock.calls[0]![0].delayMs).toBe(100);
        } finally {
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });
});

describe("composedFetch — applyJitter zero-jitter fast path", () => {
    it("keeps the backoff delay exact when jitter is 0", async () => {
        vi.spyOn(Math, "random").mockReturnValue(0);
        try {
            const onRetry = vi.fn();
            const f = composedFetch({
                fetch: (async () => new Response("err", { status: 500 })) as typeof fetch,
                retryPolicy: { maxRetries: 1, initialDelayMs: 100, maxDelayMs: 60_000, jitter: 0 },
                hooks: { onRetry },
            });
            await f("https://example.test/x", { method: "GET" });
            expect(onRetry).toHaveBeenCalledTimes(1);
            expect(onRetry.mock.calls[0]![0].delayMs).toBe(100);
        } finally {
            vi.restoreAllMocks();
        }
    });

    it("does not consume Math.random when jitter is 0", async () => {
        const random = vi.spyOn(Math, "random");
        try {
            const onRetry = vi.fn();
            const f = composedFetch({
                fetch: (async () => new Response("err", { status: 503 })) as typeof fetch,
                retryPolicy: { maxRetries: 1, initialDelayMs: 100, maxDelayMs: 60_000, jitter: 0 },
                hooks: { onRetry },
            });
            await f("https://example.test/x", { method: "GET" });
            expect(onRetry.mock.calls[0]![0].delayMs).toBe(100);
            expect(random).not.toHaveBeenCalled();
        } finally {
            vi.restoreAllMocks();
        }
    });
});

describe("composedFetch — abort classification in the retry error path", () => {

    it("preserves a custom abort reason mid-flight without firing onRetry or retry.count", async () => {
        const controller = new AbortController();
        const reason = new Error("custom-stop");
        const onRetry = vi.fn();
        const metricNames: string[] = [];
        let dispatches = 0;
        const f = composedFetch({
            fetch: (async () => {
                dispatches++;
                controller.abort(reason);
                return new Promise<Response>(() => {});
            }) as typeof fetch,
            retryPolicy: { maxRetries: 2, initialDelayMs: 1, jitter: 0 },
            hooks: {
                onRetry,
                onMetric: (metric) => {
                    metricNames.push(metric.name);
                },
            },
        });

        await expect(
            f("https://example.test/x", { method: "GET", signal: controller.signal }),
        ).rejects.toBe(reason);
        expect(dispatches).toBe(1);
        expect(onRetry).not.toHaveBeenCalled();
        expect(metricNames).not.toContain("retry.count");
    });

    it("treats a genuine DOMException AbortError thrown by fetch as terminal (single dispatch, same object)", async () => {
        const abortError = new DOMException("The operation was aborted.", "AbortError");
        const onRetry = vi.fn();
        let dispatches = 0;
        const f = composedFetch({
            fetch: (async () => {
                dispatches++;
                throw abortError;
            }) as typeof fetch,
            retryPolicy: { maxRetries: 2, initialDelayMs: 1, jitter: 0 },
            hooks: { onRetry },
        });

        await expect(f("https://example.test/x", { method: "GET" })).rejects.toBe(abortError);
        expect(dispatches).toBe(1);
        expect(onRetry).not.toHaveBeenCalled();
    });

    it.each([
        {
            label: "DOMException",
            makeError: (): Error => new DOMException("platform abort", "AbortError"),
        },
        {
            label: "plain Error",
            makeError: (): Error =>
                Object.assign(new Error("polyfill abort"), { name: "AbortError" }),
        },
    ])(
        "treats a $label AbortError as terminal for GET and explicitly retryable PUT",
        async ({ makeError }) => {
            vi.useFakeTimers();
            try {
                for (const method of ["GET", "PUT"] as const) {
                    const abortError = makeError();
                    const onRetry = vi.fn();
                    const dispatch = vi.fn<typeof fetch>(async () => {
                        throw abortError;
                    });
                    const f = composedFetch({
                        fetch: dispatch,
                        retryPolicy: {
                            maxRetries: 2,
                            initialDelayMs: 60_000,
                            jitter: 0,
                            retryableMethods:
                                method === "PUT" ? ["GET", "PUT"] : ["GET"],
                        },
                        hooks: { onRetry },
                    });
                    let settled: FetchOutcome | undefined;
                    void observeFetch(f("https://example.test/x", { method })).then(
                        (outcome) => {
                            settled = outcome;
                        },
                    );

                    await vi.advanceTimersByTimeAsync(0);

                    expect(settled).toEqual({ status: "rejected", reason: abortError });
                    expect(dispatch).toHaveBeenCalledOnce();
                    expect(onRetry).not.toHaveBeenCalled();

                    await vi.runAllTimersAsync();
                    expect(dispatch).toHaveBeenCalledOnce();
                }
            } finally {
                vi.clearAllTimers();
                vi.useRealTimers();
            }
        },
    );

    it("retries a genuine DOMException whose name is not AbortError", async () => {
        const dataError = new DOMException("payload mangled", "DataError");
        const onRetry = vi.fn();
        let dispatches = 0;
        const f = composedFetch({
            fetch: (async () => {
                dispatches++;
                throw dataError;
            }) as typeof fetch,
            retryPolicy: { maxRetries: 1, initialDelayMs: 1, jitter: 0 },
            hooks: { onRetry },
        });

        await expect(f("https://example.test/x", { method: "GET" })).rejects.toBe(dataError);
        expect(dispatches).toBe(2);
        expect(onRetry).toHaveBeenCalledTimes(1);
    });

    it("still retries a plain network error when the DOMException global is undefined", async () => {
        vi.stubGlobal("DOMException", undefined);
        try {
            const netErr = new Error("net down");
            let dispatches = 0;
            const f = composedFetch({
                fetch: (async () => {
                    dispatches++;
                    throw netErr;
                }) as typeof fetch,
                retryPolicy: { maxRetries: 1, initialDelayMs: 1, jitter: 0 },
            });

            await expect(f("https://example.test/x", { method: "GET" })).rejects.toBe(netErr);
            expect(dispatches).toBe(2);
        } finally {
            vi.unstubAllGlobals();
        }
    });
});

describe("composedFetch — out-of-contract truthy retryPolicy merges to full defaults (mutant 140)", () => {
    type WrapperRetryPolicy = NonNullable<
        NonNullable<Parameters<typeof composedFetch>[0]>["retryPolicy"]
    >;

    it("merges an out-of-contract truthy retryPolicy into the full defaults (mutant 140)", async () => {
        vi.useFakeTimers();
        vi.spyOn(Math, "random").mockReturnValue(0.5);
        try {
            let calls = 0;
            const f = composedFetch({
                fetch: (async () => {
                    calls++;
                    return new Response("err", { status: 500 });
                }) as typeof fetch,
                retryPolicy: true as unknown as WrapperRetryPolicy,
            });
            const outcome = f("https://example.test/x", { method: "GET" });
            await vi.advanceTimersByTimeAsync(1200);
            await vi.advanceTimersByTimeAsync(2400);
            const res = await outcome;
            expect(res.status).toBe(500);
            expect(calls).toBe(3);
        } finally {
            vi.restoreAllMocks();
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });
});

describe("composedFetch — retry-path hook receipt payloads (mutants 171/182/218/234)", () => {
    it("passes a fully-populated RequestContext to beforeRequest on the retry path (mutant 171)", async () => {
        const beforeRequest = vi.fn();
        const { fn } = mockFetch(() => new Response("ok", { status: 200 }));
        const f = composedFetch({
            fetch: fn,
            retryPolicy: { maxRetries: 0 },
            hooks: { beforeRequest },
        });
        await f("https://example.test/wired", { method: "POST" });
        expect(beforeRequest).toHaveBeenCalledTimes(1);
        const ctx = beforeRequest.mock.calls[0]![0] as RequestContext;
        expect(ctx).toMatchObject({
            url: "https://example.test/wired",
            method: "POST",
            attempt: 0,
        });
        expect(ctx.requestId).toMatch(
            /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
        );
        expect(ctx.headers).toBeInstanceOf(Headers);
    });

    it("passes the error identity and request fields to onError on the retry path (mutant 182)", async () => {
        const boom = new Error("wired boom");
        const onError = vi.fn();
        const f = composedFetch({
            fetch: (async () => {
                throw boom;
            }) as typeof fetch,
            retryPolicy: { maxRetries: 0 },
            hooks: { onError },
        });
        await expect(f("https://example.test/err", { method: "GET" })).rejects.toBe(boom);
        expect(onError).toHaveBeenCalledTimes(1);
        const payload = onError.mock.calls[0]![0] as {
            error: unknown;
            url: string;
            method: string;
            attempt: number;
            durationMs: unknown;
        };
        expect(payload.error).toBe(boom);
        expect(payload).toMatchObject({
            url: "https://example.test/err",
            method: "GET",
            attempt: 0,
        });
        expect(typeof payload.durationMs).toBe("number");
    });

    it("passes the exact Response identity to afterResponse on the retry path (mutant 218)", async () => {
        const held = new Response("held", { status: 200 });
        const afterResponse = vi.fn();
        const f = composedFetch({
            fetch: (async () => held) as typeof fetch,
            retryPolicy: { maxRetries: 0 },
            hooks: { afterResponse },
        });
        const res = await f("https://example.test/after", { method: "GET" });
        expect(res).toBe(held);
        expect(afterResponse).toHaveBeenCalledTimes(1);
        const payload = afterResponse.mock.calls[0]![0] as ResponseContext;
        expect(payload.response).toBe(held);
        expect(payload).toMatchObject({
            url: "https://example.test/after",
            method: "GET",
            attempt: 0,
        });
        expect(typeof payload.durationMs).toBe("number");
    });

    it("reports the failing response as the onRetry cause (mutant 234)", async () => {
        const failed = new Response("first", { status: 500 });
        let calls = 0;
        const onRetry = vi.fn();
        const f = composedFetch({
            fetch: (async () => {
                calls++;
                return calls === 1 ? failed : new Response("ok", { status: 200 });
            }) as typeof fetch,
            retryPolicy: { maxRetries: 1, initialDelayMs: 0, jitter: 0 },
            hooks: { onRetry },
        });
        const res = await f("https://example.test/x", { method: "GET" });
        expect(res.status).toBe(200);
        expect(calls).toBe(2);
        expect(onRetry).toHaveBeenCalledTimes(1);
        const payload = onRetry.mock.calls[0]![0] as { cause: { response?: Response } };
        expect(payload.cause).toHaveProperty("response");
        expect(payload.cause.response).toBe(failed);
        expect(payload.cause.response!.status).toBe(500);
    });
});

describe("composedFetch — nullish rejection never reaches the response hooks", () => {
    it("does not fire afterResponse or resolve when every attempt rejects nullish", async () => {
        const afterResponse = vi.fn();
        const onError = vi.fn();
        const f = composedFetch({
            fetch: vi.fn<typeof fetch>().mockRejectedValue(null),
            retryPolicy: { maxRetries: 0 },
            hooks: { afterResponse, onError },
        });
        await expect(f("https://example.test/x", { method: "GET" })).rejects.toThrow("null");
        expect(afterResponse).not.toHaveBeenCalled();
        expect(onError).toHaveBeenCalledTimes(1);
        expect(onError.mock.calls[0]![0].error).toBeNull();
    });
});

describe("composedFetch — Request template passthrough (mutants 245/246)", () => {
    it("preserves referrer and referrerPolicy of a Request input on the retry path (mutants 245/246)", async () => {
        const dispatched: Request[] = [];
        const f = composedFetch({
            fetch: (async (input: RequestInfo | URL) => {
                dispatched.push(input as Request);
                return new Response("ok", { status: 200 });
            }) as typeof fetch,
            retryPolicy: { maxRetries: 0 },
        });
        const input = new Request("https://example.test/page-with-referrer", {
            referrer: "https://example.test/page",
            referrerPolicy: "no-referrer",
        });
        await f(input);
        expect(dispatched).toHaveLength(1);
        const sent = dispatched[0]!;
        expect(sent).toBeInstanceOf(Request);
        expect(sent.url).toBe("https://example.test/page-with-referrer");
        expect(sent.referrer).toBe("https://example.test/page");
        expect(sent.referrerPolicy).toBe("no-referrer");
    });
});

describe("getRequestIdFromError non-object guard (mutant 66)", () => {
    it("returns undefined for a function error even when it carries rawResponse headers", () => {
        const fnErr = Object.assign(() => undefined, {
            rawResponse: { headers: { "x-request-id": "req_gap66" } },
        });
        expect(getRequestIdFromError(fnErr)).toBeUndefined();
    });
});

describe("composedFetch — pre-aborted signal starves lifecycle hooks (mutants 262/264)", () => {
    it("rejects with the abort reason before beforeRequest or onError ever fire", async () => {
        const controller = new AbortController();
        const reason = new Error("pre-aborted");
        controller.abort(reason);
        const beforeRequest = vi.fn();
        const onError = vi.fn();
        const dispatch = vi.fn<typeof fetch>();
        const f = composedFetch({
            fetch: dispatch,
            retryPolicy: { maxRetries: 1, initialDelayMs: 0, jitter: 0 },
            hooks: { beforeRequest, onError },
        });

        await expect(
            f("https://example.test/x", { method: "GET", signal: controller.signal }),
        ).rejects.toBe(reason);
        expect(beforeRequest).not.toHaveBeenCalled();
        expect(onError).not.toHaveBeenCalled();
        expect(dispatch).not.toHaveBeenCalled();
    });
});

describe("composedFetch — retry.count attributes are populated (mutant 415)", () => {
    it("emits retry.count with the exact { method, reason } attributes", async () => {
        const metrics: Array<{
            name: string;
            value: number;
            attributes?: Record<string, string | number>;
        }> = [];
        let calls = 0;
        const f = composedFetch({
            fetch: (async () => {
                calls++;
                return calls === 1
                    ? new Response("err", { status: 500 })
                    : new Response("ok", { status: 200 });
            }) as typeof fetch,
            retryPolicy: { maxRetries: 1, initialDelayMs: 0, jitter: 0 },
            hooks: {
                onMetric: (metric) => {
                    metrics.push(metric);
                },
            },
        });

        await f("https://example.test/x", { method: "GET" });

        expect(metrics.filter((m) => m.name === "retry.count")).toEqual([
            { name: "retry.count", value: 1, attributes: { method: "GET", reason: "500" } },
        ]);
    });
});

describe("composedFetch — safeHook skips absent hooks silently (mutant 418)", () => {
    it("never warns when no hooks are configured", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        try {
            const { fn } = mockFetch(() => new Response("ok", { status: 200 }));
            const f = composedFetch({ fetch: fn });
            const res = await f("https://example.test/x");
            expect(res.status).toBe(200);
            expect(warn).not.toHaveBeenCalled();
        } finally {
            warn.mockRestore();
        }
    });
});

describe("composedFetch — hook-failure warning prefix (mutant 422)", () => {
    it("warns exactly once with the exact prefix string and the thrown hook error", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        try {
            const hookErr = new Error("hook boom 422");
            const { fn } = mockFetch(() => new Response("ok", { status: 200 }));
            const f = composedFetch({
                fetch: fn,
                hooks: {
                    beforeRequest: () => {
                        throw hookErr;
                    },
                },
            });
            const res = await f("https://example.test/x");
            expect(res.status).toBe(200);
            expect(warn).toHaveBeenCalledTimes(1);
            expect(warn).toHaveBeenCalledWith(
                "@apet97/clockify115-sdk composedFetch hook failed:",
                hookErr,
            );
        } finally {
            warn.mockRestore();
        }
    });
});

it("documents how a hook and its caller can both read the JSON body", async () => {
    const docs = readFileSync(new URL("../README.md", import.meta.url), "utf8");
    expect(docs).toContain("await response.clone().json()");
    let observed: unknown;
    const dispatch = composedFetch({
        fetch: async () => Response.json(["example"]),
        hooks: { afterResponse: async ({ response }) => { observed = await response.clone().json(); } },
    });
    const response = await dispatch("http://localhost/example");
    expect(await response.json()).toEqual(["example"]);
    expect(observed).toEqual(["example"]);
});

describe("standalone composedFetch deadlines", () => {
    const url = "https://example.test/resource";
    afterEach(() => { vi.useRealTimers(); });

    it.each([false, true])("dispatches the inherited GET over a POST Request with retries %s", async (retry) => {
        const seen: Request[] = [];
        const send = composedFetch({
            fetch: async (input, init) => {
                seen.push(new Request(input, init));
                return new Response(null, { status: 503 });
            },
            retryPolicy: retry && { maxRetries: 1, initialDelayMs: 0 },
        });
        const init: RequestInit = { redirect: "follow" };
        Object.setPrototypeOf(init, { method: "GET" });
        await send(new Request(url, { method: "POST" }), init);
        expect(seen).toHaveLength(retry ? 2 : 1);
        for (const request of seen) expect(request).toMatchObject({ method: "GET", redirect: "follow" });
    });

    it.each(["beforeRequest", "afterResponse", "onError", "onRetry", "onMetric", "dispatch", "refusal"])(
        "bounds a stalled %s with the same deadline as the dispatch", async stage => {
            vi.useFakeTimers();
            const cancel = vi.fn();
            const stall = vi.fn(() => new Promise<never>(() => {}));
            const upstream = vi.fn<typeof fetch>(async () => {
                if (stage === "dispatch") return stall();
                if (stage === "onError") throw new Error("upstream");
                if (stage === "onRetry") return new Response(null, { status: 503 });
                return new Response(new ReadableStream({ cancel }), { status: stage === "refusal" ? 429 : 200 });
            });
            const send = composedFetch({
                fetch: upstream,
                retryPolicy: (stage === "refusal" || stage === "onRetry") && { maxRetries: 1, retryableMethods: ["GET", "DELETE"] },
                hooks: { [stage]: stall },
            });
            const pending = send(url, { method: stage === "refusal" ? "DELETE" : "GET" });
            const check = expect(pending).rejects.toMatchObject({ name: "TimeoutError" });
            await vi.advanceTimersByTimeAsync(stage === "refusal" ? 30_000 : 180_000);
            await check;
            if (stage !== "refusal") expect(stall).toHaveBeenCalledOnce();
            if (["afterResponse", "onMetric", "refusal"].includes(stage)) expect(cancel).toHaveBeenCalledOnce();
            expect(upstream).toHaveBeenCalledTimes(stage === "beforeRequest" ? 0 : 1);
            expect(vi.getTimerCount()).toBe(0);
        },
    );
});
