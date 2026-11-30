/**
 * Request-construction safety of the GENERATED runtime
 * (`wrapper/src/core/request.ts`, emitted by scripts/sdk-codegen/emitter.mjs).
 *
 * Every test drives the real generated client against a recording fetch, so a
 * regression in the emitter template fails here rather than in a mirror copy.
 */
import { describe, expect, it, vi } from "vitest";

import { ClockifyResponseDecodeError } from "../errors.js";
import { ClockifyApiClient } from "../index.js";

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
        // Regression: encodeURIComponent leaves dots alone and the URL parser
        // resolves them, so this DELETE went to
        //   /workspaces/{ws}/projects/{projectId}/
        // i.e. at the PROJECT, not at a task.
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
        // Regression: client headers are stored lower-cased; spreading them
        // with the per-request ones kept both spellings and the Headers
        // constructor combined them into "client-default, per-request".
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
        // Regression: the platform's own TypeError quotes the rejected value:
        //   Headers.set: "<the api key>" is an invalid header value.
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
        // Regression: String(date) sent "Sun Mar 29 2026 03:30:00 GMT+0200 (...)".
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
        // Regression: a plain object was sent as the literal "[object Object]".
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
        // Regression: the stream was left open, pinning its connection until GC.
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
    await expect(client.tags.list(request)).resolves.toBe("[{");
    expect(await (await client.fetch("/example")).text()).toBe("[{");
});
