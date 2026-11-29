import { describe, expect, it, vi } from "vitest";

import {
    ClockifyApiClient,
    createClockifyClient,
    getStableErrorCode,
    NotFoundError,
} from "../index.js";

describe("typed HTTP requests", () => {
    it.each(["?mode=fixture", "#fragment", "?", "#"])(
        "rejects resolved base URL suffix %s before dispatch",
        async (suffix) => {
            const fetch = vi.fn(async () => Response.json([]));
            const baseUrl = "https://api.clockify.me/api/v1" + suffix;
            const options = { apiKey: crypto.randomUUID(), fetch };
            expect(() => createClockifyClient({ ...options, baseUrl })).toThrow(
                /query string or fragment/,
            );
            const client = createClockifyClient({ ...options, baseUrl: async () => baseUrl });
            await expect(client.workspaces.list()).rejects.toThrow(/query string or fragment/);
            expect(fetch).not.toHaveBeenCalled();
        },
    );

    it("sends the single value obtained from the rotating add-on supplier", async () => {
        const addonToken = vi.fn(() => crypto.randomUUID());
        const fetch = vi.fn(async (_input: RequestInfo | URL) => Response.json([]));
        await createClockifyClient({ addonToken, fetch }).workspaces.list();
        expect(addonToken).toHaveBeenCalledTimes(1);
        expect(new Request(fetch.mock.calls[0]![0]).headers.get("x-addon-token")).toBe(
            addonToken.mock.results[0]?.value,
        );
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it("uses a fallback supplier only when custom auth leaves the scheme unset", async () => {
        const addonToken = vi.fn(() => crypto.randomUUID());
        const fetch = vi.fn(async (_input: RequestInfo | URL) => Response.json([]));
        const client = new ClockifyApiClient({ auth: false, addonToken, fetch });
        const override = crypto.randomUUID();
        await client.workspaces.list({}, { addonToken: override });
        expect(addonToken).not.toHaveBeenCalled();
        await client.workspaces.list();
        expect(addonToken).toHaveBeenCalledTimes(1);
        const sent = fetch.mock.calls.map(([input]) =>
            new Request(input).headers.get("x-addon-token"),
        );
        expect(sent).toEqual([override, addonToken.mock.results[0]?.value]);
    });

    it.each([
        ["Application/JSON; charset=utf-8", []],
        ["application/vnd.example+JSON", []],
        ["text/plain; note=json", "[]"],
        ["application/jsonp", "[]"],
    ])("decodes by media type %s", async (type, expected) => {
        const fetch = async () => new Response("[]", { headers: { "content-type": String(type) } });
        await expect(
            createClockifyClient({ apiKey: crypto.randomUUID(), fetch }).workspaces.list(),
        ).resolves.toEqual(expected);
    });

    it.each([404, 429])("retains HTTP %i after a body read fails on a POST", async (status) => {
        const cause = new TypeError("stream closed");
        const fetch = vi.fn(
            async () =>
                new Response(
                    new ReadableStream({
                        start(c) {
                            c.error(cause);
                        },
                    }),
                    {
                        status,
                        headers: { "retry-after": "5" },
                    },
                ),
        );
        const client = createClockifyClient({ apiKey: crypto.randomUUID(), fetch, maxRetries: 2 });
        const err: unknown = await client.projects
            .create({ workspaceId: crypto.randomUUID(), name: "test" })
            .catch((e: unknown) => e);
        expect(err).toMatchObject({ statusCode: status, cause });
        if (status === 404) expect(err).toBeInstanceOf(NotFoundError);
        else expect(getStableErrorCode(err)).toBe("rate_limited_retry_after");
        expect((err as NotFoundError).cause).toBe(cause);
        expect((err as NotFoundError).rawResponse?.headers.get("retry-after")).toBe("5");
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it.each([false, true])(
        "uses one GET retry for 429 regardless of final body failure (%s)",
        async (interrupted) => {
            const fetch = vi.fn(async () => {
                const response = Response.json(
                    {},
                    { status: 429, headers: { "retry-after": "0" } },
                );
                if (interrupted)
                    response.text = async () => {
                        throw new TypeError("stream closed");
                    };
                return response;
            });
            const client = createClockifyClient({
                apiKey: crypto.randomUUID(),
                fetch,
                maxRetries: 1,
            });
            const err: unknown = await client.workspaces.list().catch((e: unknown) => e);
            expect(err).toMatchObject({ statusCode: 429 });
            expect(getStableErrorCode(err)).toBe("rate_limited_retry_after");
            expect(fetch).toHaveBeenCalledTimes(2);
        },
    );

    it.each(["abort", "timeout"])("preserves %s during an HTTP error body read", async (mode) => {
        const controller = new AbortController();
        const reason = new Error("cancelled by caller");
        let reading!: () => void;
        const started = new Promise<void>((resolve) => {
            reading = resolve;
        });
        const fetch = async () => {
            const response = new Response(null, { status: 429 });
            response.text = () => {
                reading();
                return new Promise<string>(() => {});
            };
            return response;
        };
        const client = createClockifyClient({ apiKey: crypto.randomUUID(), fetch, maxRetries: 0 });
        const result = client.workspaces
            .list(
                {},
                {
                    abortSignal: controller.signal,
                    timeoutInSeconds: mode === "timeout" ? 0.1 : 5,
                },
            )
            .catch((err: unknown) => err);
        await started;
        if (mode === "abort") controller.abort(reason);
        const err = await result;
        if (mode === "abort") expect(err).toBe(reason);
        else expect(err).toMatchObject({ name: "ClockifyApiTimeoutError" });
    });

    it("sets the multipart boundary from FormData while preserving other defaults", async () => {
        const fetch = vi.fn(async (input: RequestInfo | URL) => {
            const request = new Request(input);
            expect(request.headers.get("content-type")).toMatch(/^multipart\/form-data; boundary=/);
            expect(request.headers.get("x-trace")).toBe("trace");
            const file = (await request.formData()).get("file");
            expect(file).toBeInstanceOf(Blob);
            expect(await (file as Blob).text()).toBe("payload");
            return Response.json({});
        });
        const client = createClockifyClient({
            apiKey: crypto.randomUUID(),
            fetch,
            headers: {
                "Content-Type": "application/json",
                "x-trace": "trace",
            },
        });
        await client.files.uploadImage({ file: new Blob(["payload"]) });
        expect(fetch).toHaveBeenCalledTimes(1);
    });
});
