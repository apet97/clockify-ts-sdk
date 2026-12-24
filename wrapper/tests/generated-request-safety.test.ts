import { describe, expect, it, vi } from "vitest";

import { classifyWriteOutcome, ClockifyConnectionError, ClockifyResponseDecodeError, promoteApiError } from "../errors.js";
import { ClockifyApiClient, ClockifyApiTimeoutError } from "../index.js";

const WORKSPACE = "000000000000000000000001";
const PROJECT = "aaaaaaaaaaaaaaaaaaaaaaaa";
const SECRET = "sk-live-do-not-print";

function recordingClient(options: Partial<ClockifyApiClient.Options> = {}) {
    const requests: Request[] = [];
    const fetchImpl = vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        requests.push(input instanceof Request && init === undefined ? input : new Request(input, init));
        return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    });
    const client = new ClockifyApiClient({
        apiKey: "test-key",
        fetch: fetchImpl as typeof fetch,
        ...options,
    } as ClockifyApiClient.Options);
    return { client, requests, fetchImpl };
}

async function rejection(promise: Promise<unknown>): Promise<Error> {
    const outcome = await promise.then(
        () => undefined,
        (reason: unknown) => reason,
    );
    expect(outcome).toBeInstanceOf(Error);
    return outcome as Error;
}

describe("generated request: path parameters are exactly one URL segment", () => {
    it("refuses a '..' segment instead of addressing the parent resource", async () => {
        const { client, fetchImpl } = recordingClient();
        const error = await rejection(
            client.tasks.delete({ workspaceId: WORKSPACE, projectId: PROJECT, taskId: ".." }),
        );
        expect(error).toBeInstanceOf(TypeError);
        expect(error.message).toContain('"taskId"');
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    it.each([
        ["a single-dot segment", "."],
        ["an empty segment", ""],
    ])("refuses %s, which would collapse onto the parent collection", async (_label, tagId) => {
        const { client, fetchImpl } = recordingClient();
        const error = await rejection(client.tags.delete({ workspaceId: WORKSPACE, tagId }));
        expect(error).toBeInstanceOf(TypeError);
        expect(error.message).toContain('"tagId"');
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    it.each([
        ["undefined", undefined],
        ["null", null],
    ])("refuses a missing (%s) value instead of sending the literal word", async (_label, tagId) => {
        const { client, fetchImpl } = recordingClient();
        const error = await rejection(
            client.tags.get({ workspaceId: WORKSPACE, tagId: tagId as unknown as string }),
        );
        expect(error).toBeInstanceOf(TypeError);
        expect(error.message).toBe('ClockifyApiClient: path parameter "tagId" is required');
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    it("refuses a dot segment in any position, not only the last", async () => {
        const { client, fetchImpl } = recordingClient();
        const error = await rejection(
            client.tasks.delete({ workspaceId: "..", projectId: PROJECT, taskId: "t1" }),
        );
        expect(error.message).toContain('"workspaceId"');
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    it("keeps reserved characters, encoded dots and '$' patterns inside the one segment", async () => {
        const { client, requests } = recordingClient();
        const base = `https://api.clockify.me/api/v1/workspaces/${WORKSPACE}/tags/`;
        for (const [tagId, encoded] of [
            ["a/b?x=1#f", "a%2Fb%3Fx%3D1%23f"],
            ["%2e%2e", "%252e%252e"],
            ["..x", "..x"],
            ["...", "..."],
            ["$&-$1-$'", "%24%26-%241-%24'"],
            ["tag 1", "tag%201"],
        ] as const) {
            await client.tags.get({ workspaceId: WORKSPACE, tagId });
            expect(requests.at(-1)!.url).toBe(base + encoded);
        }
    });
});

describe("generated request: headers", () => {
    it("lets a per-request header replace the client default whatever its casing", async () => {
        const { client, requests } = recordingClient({ headers: { "X-Custom": "client-default" } });
        await client.tags.get(
            { workspaceId: WORKSPACE, tagId: "t1" },
            { headers: { "X-Custom": "per-request" } },
        );
        expect(requests[0]!.headers.get("x-custom")).toBe("per-request");

        await client.tags.get({ workspaceId: WORKSPACE, tagId: "t1" });
        expect(requests[1]!.headers.get("x-custom")).toBe("client-default");
    });

    it("never echoes a credential that is not a valid header value", async () => {
        const badKey = `${SECRET}\u0000`;
        const { client, fetchImpl } = recordingClient({ apiKey: badKey });

        const typed = await rejection(client.tags.get({ workspaceId: WORKSPACE, tagId: "t1" }));
        expect(typed).toBeInstanceOf(TypeError);
        expect(typed.message).toBe(
            'ClockifyApiClient: header "X-Api-Key" has a name or value that is not valid in an HTTP header',
        );

        const passthrough = await rejection(client.fetch("/user"));
        expect(passthrough).toBeInstanceOf(TypeError);

        for (const error of [typed, passthrough]) {
            expect(error.message).not.toContain(SECRET);
            expect(String(error.stack)).not.toContain(SECRET);
            expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toContain(SECRET);
        }
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    it("never echoes an invalid addon token or custom header value", async () => {
        const { client } = recordingClient();
        const addonClient = new ClockifyApiClient({
            addonToken: `${SECRET}\u0000`,
            fetch: (async () => new Response("{}")) as typeof fetch,
        });
        const addon = await rejection(addonClient.tags.get({ workspaceId: WORKSPACE, tagId: "t1" }));
        expect(addon.message).toContain('"X-Addon-Token"');
        expect(addon.message).not.toContain(SECRET);

        const custom = await rejection(
            client.tags.get(
                { workspaceId: WORKSPACE, tagId: "t1" },
                { headers: { Authorization: `Bearer ${SECRET}\u0000` } },
            ),
        );
        expect(custom.message).toContain('"Authorization"');
        expect(custom.message).not.toContain(SECRET);

        const passthrough = await rejection(
            client.fetch("/user", { headers: { Authorization: `Bearer ${SECRET}\u0000` } }),
        );
        expect(passthrough).toBeInstanceOf(TypeError);
        expect(passthrough.message).not.toContain(SECRET);
    });
});

describe("generated request: query serialization", () => {
    it("sends a Date as ISO-8601, repeats arrays, keeps false/0 and skips null/undefined", async () => {
        const { client, requests } = recordingClient();
        await client.tags.list(
            { workspaceId: WORKSPACE, name: "a b&c", archived: false, page: 0 },
            {
                queryParams: {
                    since: new Date("2026-03-29T01:30:00.000Z"),
                    ids: ["x", null, "y", undefined],
                    dates: [new Date(0)],
                    missing: undefined,
                    nothing: null,
                },
            },
        );
        const params = new URL(requests[0]!.url).searchParams;
        expect(params.get("since")).toBe("2026-03-29T01:30:00.000Z");
        expect(params.getAll("ids")).toEqual(["x", "y"]);
        expect(params.getAll("dates")).toEqual(["1970-01-01T00:00:00.000Z"]);
        expect(params.get("name")).toBe("a b&c");
        expect(params.get("archived")).toBe("false");
        expect(params.get("page")).toBe("0");
        expect(params.has("missing")).toBe(false);
        expect(params.has("nothing")).toBe(false);
    });

    it("uses the same serialization on the passthrough fetch", async () => {
        const { client, requests } = recordingClient();
        await client.fetch("/user", undefined, {
            queryParams: { since: new Date("2026-03-29T01:30:00.000Z"), ids: ["x", "y"] },
        });
        const params = new URL(requests[0]!.url).searchParams;
        expect(params.get("since")).toBe("2026-03-29T01:30:00.000Z");
        expect(params.getAll("ids")).toEqual(["x", "y"]);
    });

    it("refuses a plain object or an invalid Date instead of sending garbage", async () => {
        const { client, fetchImpl } = recordingClient();
        const object = await rejection(
            client.tags.list({ workspaceId: WORKSPACE }, { queryParams: { filter: { a: 1 } } }),
        );
        expect(object).toBeInstanceOf(TypeError);
        expect(object.message).toContain('"filter"');

        const date = await rejection(
            client.tags.list({ workspaceId: WORKSPACE }, { queryParams: { since: new Date("nope") } }),
        );
        expect(date).toBeInstanceOf(TypeError);
        expect(date.message).toContain('"since"');

        const passthrough = await rejection(
            client.fetch("/user", undefined, { queryParams: { filter: { a: 1 } } }),
        );
        expect(passthrough).toBeInstanceOf(TypeError);
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    it("still accepts an object that has a real string form", async () => {
        const { client, requests } = recordingClient();
        await client.tags.list(
            { workspaceId: WORKSPACE },
            { queryParams: { link: new URL("https://example.test/a") } },
        );
        expect(new URL(requests[0]!.url).searchParams.get("link")).toBe("https://example.test/a");
    });
});

describe("generated request: response bodies nothing will read are released", () => {
    function trackedBody(): { stream: ReadableStream<Uint8Array>; cancelled: () => boolean } {
        let cancelled = false;
        const stream = new ReadableStream<Uint8Array>({
            pull(controller) {
                controller.enqueue(new TextEncoder().encode('{"unexpected":"body"}'));
            },
            cancel() {
                cancelled = true;
            },
        });
        return { stream, cancelled: () => cancelled };
    }

    it("cancels the body of a void operation that answered with one", async () => {
        const body = trackedBody();
        const client = new ClockifyApiClient({
            apiKey: "test-key",
            fetch: (async () => new Response(body.stream, { status: 200 })) as typeof fetch,
        });
        await expect(
            client.webhooks.delete({ workspaceId: WORKSPACE, webhookId: "w1" }),
        ).resolves.toBeUndefined();
        expect(body.cancelled()).toBe(true);
    });

    it("still resolves when the body was already consumed by a custom fetch", async () => {
        const client = new ClockifyApiClient({
            apiKey: "test-key",
            fetch: (async () => {
                const response = new Response("ignored", { status: 200 });
                await response.text();
                return response;
            }) as typeof fetch,
        });
        await expect(
            client.webhooks.delete({ workspaceId: WORKSPACE, webhookId: "w1" }),
        ).resolves.toBeUndefined();
    });
});

it("strict JSON decoding rejects unreadable success with its HTTP context", async () => {
    const client = new ClockifyApiClient({
        apiKey: crypto.randomUUID(),
        fetch: async () => new Response("[{", { headers: { "Content-Type": "application/json" } }),
    });
    const request = { workspaceId: crypto.randomUUID() };
    const strict = client.tags.list(request, { jsonDecoding: "strict" });
    await expect(strict).rejects.toBeInstanceOf(ClockifyResponseDecodeError);
    await expect(strict).rejects.toMatchObject({
        statusCode: 200, rawResponse: { status: 200 }, cause: expect.any(SyntaxError),
    });
    await expect(client.tags.list(request, { jsonDecoding: "tolerant" })).resolves.toBe("[{");
    expect(await (await client.fetch("/example")).text()).toBe("[{");
});

describe("generated request: strict JSON decoding", () => {
    const strict = { jsonDecoding: "strict" } as const;
    const answer = (reply: () => Response) => recordingClient({ fetch: (async () => reply()) as typeof fetch }).client;
    const createTag = (client: ClockifyApiClient, options?: object) =>
        client.tags.create({ workspaceId: WORKSPACE, name: "test" }, { ...strict, ...options });

    it("keeps the HTTP context of a 2xx whose body stream fails, as a connection error", async () => {
        const cause = new TypeError("stream interrupted");
        const client = answer(() => new Response(
            new ReadableStream({ start: (controller) => controller.error(cause) }),
            { status: 201, headers: { "x-request-id": "fixture" } },
        ));

        const error = await rejection(createTag(client));

        expect(error).not.toBeInstanceOf(ClockifyResponseDecodeError);
        expect(promoteApiError(error)).toBeInstanceOf(ClockifyConnectionError);
        expect(error).toMatchObject({ statusCode: 201, cause });
        expect((error as ClockifyConnectionError).rawResponse?.headers.get("x-request-id")).toBe("fixture");
        expect(classifyWriteOutcome(error)).toBe("possibly-committed");
    });

    it.each([
        ["text/plain", "text/plain;charset=UTF-8"],
        ["no content type", undefined],
    ])("parses JSON bytes labelled %s", async (_label, type) => {
        const body = () => new TextEncoder().encode("[]");
        const client = answer(() => new Response(body(), type === undefined ? {} : { headers: { "content-type": type } }));

        expect(await client.tags.list({ workspaceId: WORKSPACE }, strict)).toEqual([]);
        expect(await client.tags.list({ workspaceId: WORKSPACE }, { jsonDecoding: "tolerant" })).toBe("[]");
    });

    it.each([
        ["an HTML page", () => new Response("<html></html>", { headers: { "content-type": "text/html" } }), "<html></html>"],
        ["malformed JSON", () => new Response("{", { headers: { "content-type": "application/json" } }), "{"],
        ["an empty unlabelled body", () => new Response(null, { status: 200 }), undefined],
    ])("rejects %s with its status, and tolerant mode still returns it", async (_label, reply, tolerant) => {
        expect(await rejection(createTag(answer(reply)))).toMatchObject({ name: "ClockifyResponseDecodeError", statusCode: 200 });
        expect(await createTag(answer(reply), { jsonDecoding: "tolerant" })).toBe(tolerant);
    });

    it("resolves a 204, which has no body to decode", async () => {
        expect(await createTag(answer(() => new Response(null, { status: 204 })))).toBeUndefined();
    });

    it("lets the caller's abort win over the decode error it causes", async () => {
        const reason = new Error("caller stopped");
        const abort = new AbortController();
        const client = answer(() => new Response(new ReadableStream({
            start(controller) {
                abort.signal.addEventListener("abort", () => controller.error(reason));
                setTimeout(() => abort.abort(reason), 5);
            },
        })));

        expect(await rejection(createTag(client, { abortSignal: abort.signal }))).toBe(reason);
    });

    it("lets the request timeout win over a body that never ends", async () => {
        const client = answer(() => new Response(new ReadableStream({})));

        expect(await rejection(createTag(client, { timeoutInSeconds: 0.02 }))).toBeInstanceOf(ClockifyApiTimeoutError);
    });
});

describe("generated request: a response that arrives after its call was abandoned", () => {
    interface Late {
        options?: Partial<ClockifyApiClient.Options>;
        caller?: boolean;
        passthrough?: boolean;
        late: () => Response;
    }

    async function settleLate({ options, caller = true, passthrough = false, late }: Late) {
        const unhandled: unknown[] = [];
        const onUnhandled = (cause: unknown) => unhandled.push(cause);
        process.on("unhandledRejection", onUnhandled);
        try {
            let answer!: (response: Response) => void;
            const pending = new Promise<Response>((resolve) => { answer = resolve; });
            const send = vi.fn(() => pending);
            const client = new ClockifyApiClient({
                apiKey: "test-key",
                maxRetries: 0,
                fetch: send as unknown as typeof fetch,
                ...options,
            } as ClockifyApiClient.Options);
            const controller = new AbortController();
            const reason = new DOMException("caller stopped", "AbortError");
            const call = passthrough
                ? client.fetch("/v1/user", {}, { abortSignal: controller.signal })
                : client.tags.list({ workspaceId: WORKSPACE }, { abortSignal: controller.signal });
            const error = rejection(call);
            await vi.waitFor(() => { expect(send).toHaveBeenCalledTimes(1); });
            if (caller) controller.abort(reason);
            const rejected = await error;
            answer(late());
            await new Promise((resolve) => setTimeout(resolve, 10));
            return { rejected, reason, unhandled };
        } finally {
            process.off("unhandledRejection", onUnhandled);
        }
    }

    const cases: Array<[string, Omit<Late, "late">]> = [
        ["a caller abort", {}],
        ["a caller abort of a call with a timeout", { options: { timeoutInSeconds: 5 } }],
        ["a timeout", { options: { timeoutInSeconds: 0.01 }, caller: false }],
        ["a caller abort of client.fetch()", { passthrough: true }],
        ["a caller abort of client.fetch() with a timeout", { passthrough: true, options: { timeoutInSeconds: 5 } }],
    ];

    it.each(cases)("has its body cancelled after %s", async (_label, scenario) => {
        const cancel = vi.fn();
        const outcome = await settleLate({ ...scenario, late: () => new Response(new ReadableStream({ cancel })) });

        expect(cancel).toHaveBeenCalledTimes(1);
        if (scenario.caller === false) expect(outcome.rejected).toBeInstanceOf(ClockifyApiTimeoutError);
        else expect(outcome.rejected).toBe(outcome.reason);
        expect(outcome.unhandled).toEqual([]);
    });

    it.each([
        ["whose cancel rejects", () => new Response(new ReadableStream({ cancel: () => Promise.reject(new Error("refused")) }))],
        ["whose cancel throws", () => ({ body: { cancel() { throw new Error("refused"); } } }) as unknown as Response],
        ["whose body has no cancel (a Node stream)", () => ({ body: {} }) as unknown as Response],
        ["without a body", () => new Response(null, { status: 204 })],
        ["whose body is already locked", () => {
            const response = new Response("read elsewhere");
            response.body?.getReader();
            return response;
        }],
        ["that is not an object", () => undefined as unknown as Response],
    ])("cannot raise an unhandled rejection when it is one %s", async (_label, late) => {
        expect((await settleLate({ late })).unhandled).toEqual([]);
    });

    it("is delivered untouched when nothing aborted", async () => {
        const cancel = vi.fn();
        const client = new ClockifyApiClient({
            apiKey: "test-key",
            fetch: (async () => new Response(new ReadableStream({ start: (c) => c.close(), cancel }))) as typeof fetch,
        } as ClockifyApiClient.Options);

        expect(await (await client.fetch("/v1/user")).text()).toBe("");
        expect(cancel).not.toHaveBeenCalled();
    });
});

describe("generated request: a write answered 2xx whose body then stalls, on a client built directly", () => {
    const writes = {
        PUT: (client: ClockifyApiClient) => client.tags.update({ workspaceId: WORKSPACE, tagId: "t1", name: "t" }),
        DELETE: (client: ClockifyApiClient) => client.tags.delete({ workspaceId: WORKSPACE, tagId: "t1" }),
    };

    it.each(Object.keys(writes) as Array<keyof typeof writes>)(
        "sends a %s once and rejects with a timeout that keeps the 200",
        async (method) => {
            vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
            try {
                const methods: string[] = [];
                const send = vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
                    methods.push(input instanceof Request ? input.method : String(init?.method));
                    const body = methods.length === 1
                        ? new ReadableStream<Uint8Array>({
                            start: (controller) => controller.enqueue(new TextEncoder().encode('{"id":')),
                        })
                        : '{"id":"t1"}';
                    return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
                });
                const client = new ClockifyApiClient({
                    apiKey: "test-key",
                    fetch: send as typeof fetch,
                    maxRetries: 1,
                    retryMutationMethods: true,
                    timeoutInSeconds: 0.05,
                });
                const outcome = writes[method](client).then(() => undefined, (error: unknown) => error);
                await vi.advanceTimersByTimeAsync(10_000);
                const error = await outcome;

                expect(methods).toEqual([method]);
                expect(error).toBeInstanceOf(ClockifyApiTimeoutError);
                expect(error).toMatchObject({ statusCode: 200 });
                expect(classifyWriteOutcome(error)).toBe("possibly-committed");
            } finally {
                vi.useRealTimers();
            }
        },
    );
});

describe("generated request: timeEntries.create", () => {
    // entry-rules-2026-12-22.json row 358 and live-approval-details.json row 14: Clockify stores the values of a create.
    it("sends the custom fields that stand beside the path fields", async () => {
        let sent: unknown;
        const { client } = recordingClient({
            fetch: async (input) => {
                sent = await (input as Request).json();
                return new Response("{}", { status: 201, headers: { "content-type": "application/json" } });
            },
        });
        const customFields = [{ customFieldId: "bbbbbbbbbbbbbbbbbbbbbbbb", value: "PO-7" }];
        await client.timeEntries.create({ workspaceId: WORKSPACE, start: "2026-12-01T09:00:00Z", customFields });
        expect(sent).toEqual({ start: "2026-12-01T09:00:00Z", customFields });
    });
});
