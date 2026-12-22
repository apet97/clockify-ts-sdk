import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { build } from "esbuild";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createClockifyClient } from "../create-client.js";
import {
    CLOCKIFY_LEGACY_SIGNATURE_HEADER,
    CLOCKIFY_SIGNATURE_HEADER,
    CLOCKIFY_WEBHOOK_EVENT_HEADER,
    constructEvent,
    createTestDelivery,
    createWebhookReceiver,
    getClockifySignatureToken,
    getClockifyWebhookEvent,
    undeliveredWebhookEvents,
    verifyClockifyWebhook,
    WebhookSignatureMismatchError,
    type WebhookDelivery,
    type WebhookHandlers,
    type WebhookReceiverOptions,
    type WebhookToken,
} from "../webhooks.js";

const TOKEN = "a".repeat(32);
const OTHER = "b".repeat(32);
const TAG = { id: "tag-123", name: "fixture-tag", workspaceId: "ws-1", archived: false };
const PAYLOAD = JSON.stringify(TAG);
const SIGNED = { "Clockify-Signature": TOKEN, "Clockify-Webhook-Event-Type": "NEW_TAG" };

it.each(["browser", "neutral"] as const)("bundles the client and webhooks for %s without Node imports", async platform => {
    const result = await build({
        entryPoints: ["@apet97/clockify115-sdk/create-client", "@apet97/clockify115-sdk/webhooks"],
        platform, bundle: true, format: "esm", write: false, outdir: "bundle", metafile: true,
    });
    expect(Object.values(result.metafile.outputs).flatMap(output => output.imports)).toEqual([]);
});

describe("wire header names", () => {
    it("are the ones observed on a live delivery on 2026-12-01", () => {
        expect(CLOCKIFY_SIGNATURE_HEADER).toBe("Clockify-Signature");
        expect(CLOCKIFY_WEBHOOK_EVENT_HEADER).toBe("Clockify-Webhook-Event-Type");
        expect(CLOCKIFY_LEGACY_SIGNATURE_HEADER).toBe("Clockify-Signature-Token");
    });
});

describe("getClockifySignatureToken and getClockifyWebhookEvent", () => {
    const shapes = {
        Headers: (name: string, value: string) => new Headers({ [name]: value }),
        Map: (name: string, value: string) => new Map([[name, value]]),
        tuples: (name: string, value: string) => [[name, value]] as const,
        record: (name: string, value: string) => ({ [name]: value }),
        "Node record": (name: string, value: string) => ({ [name]: [value, "second"] }),
    };
    for (const [shape, build] of Object.entries(shapes)) {
        it.each([
            "Clockify-Signature",
            "clockify-signature",
            "Clockify-Signature-Token",
            "clockify-signature-token",
        ])(`reads %s from a ${shape}`, (name) => {
            expect(getClockifySignatureToken(build(name, TOKEN))).toBe(TOKEN);
        });

        it(`reads the event from a ${shape}`, () => {
            const headers = build("clockify-webhook-event-type", "NEW_TAG");
            expect(getClockifyWebhookEvent(headers)).toBe("NEW_TAG");
            expect(getClockifySignatureToken(headers)).toBeUndefined();
        });

        it(`finds nothing in a ${shape} without the headers`, () => {
            const headers = build("x-other", TOKEN);
            expect(getClockifySignatureToken(headers)).toBeUndefined();
            expect(getClockifyWebhookEvent(headers)).toBeUndefined();
        });
    }

    it("prefers the header Clockify sends over the legacy name", () => {
        const headers = { "Clockify-Signature-Token": OTHER, "Clockify-Signature": TOKEN };
        expect(getClockifySignatureToken(headers)).toBe(TOKEN);
    });

    it("skips a value that is not text", () => {
        expect(getClockifySignatureToken({ "clockify-signature": undefined })).toBeUndefined();
        expect(getClockifySignatureToken({ "clockify-signature": [] })).toBeUndefined();
    });
});

describe("verifyClockifyWebhook", () => {
    const verify = (received: string | undefined, expectedToken: WebhookToken) =>
        verifyClockifyWebhook({
            headers: received === undefined ? {} : { "Clockify-Signature": received },
            expectedToken,
        });

    it.each([
        ["a matching token", TOKEN, TOKEN, true],
        ["the legacy header's token", TOKEN, TOKEN, true],
        ["a mismatch of the same length", OTHER, TOKEN, false],
        ["a mismatch of another length", "short", TOKEN, false],
        ["a missing header", undefined, TOKEN, false],
        ["an empty header against an empty token", "", "", false],
        ["an empty header against a real token", "", TOKEN, false],
        ["an empty token", TOKEN, "", false],
        ["no tokens", TOKEN, [], false],
        ["only empty tokens", "", ["", ""], false],
        ["the first of several tokens", TOKEN, [TOKEN, OTHER], true],
        ["the last of several tokens", TOKEN, [OTHER, TOKEN], true],
        ["none of several tokens", "c".repeat(32), [OTHER, TOKEN], false],
        ["a token that is not set", TOKEN, undefined, false],
        ["tokens that are not set", TOKEN, [undefined, null, 5], false],
        ["the set one of several tokens", TOKEN, [undefined, TOKEN], true],
        ["none of the set ones", OTHER, [undefined, TOKEN], false],
    ])("%s", (_name, received, expectedToken, outcome) => {
        expect(verify(received, expectedToken as WebhookToken)).toBe(outcome);
    });

    it("accepts the legacy header name", () => {
        const headers = { "Clockify-Signature-Token": TOKEN };
        expect(verifyClockifyWebhook({ headers, expectedToken: TOKEN })).toBe(true);
    });
});

describe("constructEvent", () => {
    it("names the event from the header, because the body does not carry it", () => {
        const event = constructEvent({ headers: SIGNED, payload: PAYLOAD, expectedToken: TOKEN });
        expect(event).toEqual({ ...TAG, event: "NEW_TAG" });
        if (event.event === "NEW_TAG") expect(event.name).toBe("fixture-tag");
    });

    it("takes the event from the header when a body carries one too", () => {
        const payload = JSON.stringify({ event: "SPOOFED", id: "1" });
        const event = constructEvent({ headers: SIGNED, payload, expectedToken: TOKEN });
        expect(event.event).toBe("NEW_TAG");
    });

    it("returns the body unchanged without an event header", () => {
        const headers = { "Clockify-Signature": TOKEN };
        expect(
            constructEvent<unknown>({ headers, payload: PAYLOAD, expectedToken: TOKEN }),
        ).toEqual(TAG);
    });

    it.each(["[1]", "null", "7", '"text"'])("returns a %s body unchanged", (payload) => {
        expect(
            constructEvent<unknown>({ headers: SIGNED, payload, expectedToken: TOKEN }),
        ).toEqual(JSON.parse(payload));
    });

    it("accepts a Uint8Array payload", () => {
        const payload = new TextEncoder().encode(PAYLOAD);
        expect(
            constructEvent<typeof TAG>({ headers: SIGNED, payload, expectedToken: TOKEN }).id,
        ).toBe("tag-123");
    });

    it.each([
        ["an empty token", SIGNED, "", /empty expectedToken/],
        ["no usable token", SIGNED, ["", ""], /empty expectedToken/],
        ["a token that is not set", SIGNED, undefined as unknown as string, /empty expectedToken/],
        ["a missing header", {}, TOKEN, /Missing Clockify-Signature header/],
        ["a mismatch", { "Clockify-Signature": OTHER }, TOKEN, /did not match/],
    ])("throws WebhookSignatureMismatchError on %s", (_name, headers, expectedToken, message) => {
        const construct = () => constructEvent({ headers, payload: PAYLOAD, expectedToken });
        expect(construct).toThrow(WebhookSignatureMismatchError);
        expect(construct).toThrow(expect.objectContaining({ name: "WebhookSignatureMismatchError" }));
        expect(construct).toThrow(message);
    });

    it("does not parse an unverified payload", () => {
        const parse = vi.spyOn(JSON, "parse");
        expect(() =>
            constructEvent({
                headers: { "Clockify-Signature": OTHER },
                payload: PAYLOAD,
                expectedToken: TOKEN,
            }),
        ).toThrow(WebhookSignatureMismatchError);
        expect(parse).not.toHaveBeenCalled();
        parse.mockRestore();
    });

    it("throws SyntaxError on a malformed body", () => {
        expect(() =>
            constructEvent({ headers: SIGNED, payload: "{not json", expectedToken: TOKEN }),
        ).toThrow(SyntaxError);
    });
});

function receiver(options: Partial<WebhookReceiverOptions> = {}) {
    return createWebhookReceiver({ expectedToken: TOKEN, handlers: {}, ...options });
}

describe("createWebhookReceiver", () => {
    it("passes the named event and its delivery to the registered handler only", async () => {
        const onTag = vi.fn();
        const onProject = vi.fn();
        const onUnhandled = vi.fn();
        const receipt = await receiver({
            handlers: { NEW_TAG: onTag, NEW_PROJECT: onProject },
            onUnhandled,
        }).receive({ headers: SIGNED, payload: PAYLOAD });
        expect(receipt).toEqual({ status: 200, event: "NEW_TAG" });
        expect(onTag).toHaveBeenCalledTimes(1);
        expect(onTag).toHaveBeenCalledWith(
            { ...TAG, event: "NEW_TAG" },
            { event: "NEW_TAG", payload: TAG, headers: SIGNED },
        );
        expect(onProject).not.toHaveBeenCalled();
        expect(onUnhandled).not.toHaveBeenCalled();
    });

    it("waits for the handler before it acknowledges", async () => {
        const order: string[] = [];
        await receiver({
            handlers: {
                NEW_TAG: async () => {
                    await Promise.resolve();
                    order.push("handled");
                },
            },
        }).receive({ headers: SIGNED, payload: PAYLOAD });
        order.push("acknowledged");
        expect(order).toEqual(["handled", "acknowledged"]);
    });

    it.each(["TIME_OFF_REQUEST_STARTED", "constructor", "__proto__"])(
        "acknowledges and reports an event without a handler: %s",
        async (event) => {
            const seen: WebhookDelivery[] = [];
            const receipt = await receiver({
                onUnhandled: (delivery) => seen.push(delivery),
            }).receive({
                headers: { ...SIGNED, "Clockify-Webhook-Event-Type": event },
                payload: PAYLOAD,
            });
            expect(receipt).toEqual({ status: 200, event });
            expect(seen.map((delivery) => delivery.event)).toEqual([event]);
        },
    );

    it("acknowledges a delivery without an event header", async () => {
        const onUnhandled = vi.fn();
        const receipt = await receiver({ onUnhandled }).receive({
            headers: { "Clockify-Signature": TOKEN },
            payload: PAYLOAD,
        });
        expect(receipt).toEqual({ status: 200 });
        expect(onUnhandled).toHaveBeenCalledTimes(1);
    });

    it("needs no onUnhandled", async () => {
        expect(await receiver().receive({ headers: SIGNED, payload: PAYLOAD })).toEqual({
            status: 200,
            event: "NEW_TAG",
        });
    });

    it("rejects an unverified delivery without calling anything", async () => {
        const called = vi.fn();
        const receipt = await receiver({
            handlers: { NEW_TAG: called },
            onUnhandled: called,
            onError: called,
        }).receive({ headers: { ...SIGNED, "Clockify-Signature": OTHER }, payload: PAYLOAD });
        expect(receipt).toEqual({ status: 401 });
        expect(called).not.toHaveBeenCalled();
    });

    it("answers 400 to a malformed body and reports why", async () => {
        const onError = vi.fn();
        const receipt = await receiver({ onError }).receive({ headers: SIGNED, payload: "{" });
        expect(receipt).toEqual({ status: 400 });
        expect(onError).toHaveBeenCalledWith(expect.any(SyntaxError), undefined);
    });

    it.each<[string, WebhookHandlers]>([
        ["throws", { NEW_TAG: () => Promise.reject(new Error("boom")) }],
        [
            "throws synchronously",
            {
                NEW_TAG: () => {
                    throw new Error("boom");
                },
            },
        ],
    ])("answers 500, so that Clockify retries, when a handler %s", async (_name, handlers) => {
        const onError = vi.fn();
        const receipt = await receiver({ handlers, onError }).receive({
            headers: SIGNED,
            payload: PAYLOAD,
        });
        expect(receipt).toEqual({ status: 500, event: "NEW_TAG" });
        expect(onError).toHaveBeenCalledWith(
            expect.objectContaining({ message: "boom" }),
            expect.objectContaining({ event: "NEW_TAG" }),
        );
    });

    it("answers 500 when onUnhandled fails and needs no onError", async () => {
        const receipt = await receiver({
            onUnhandled: () => Promise.reject(new Error("boom")),
        }).receive({ headers: SIGNED, payload: PAYLOAD });
        expect(receipt.status).toBe(500);
    });

    it.each([
        ["at the limit", PAYLOAD.length, 200],
        ["over the limit", PAYLOAD.length - 1, 413],
    ])("bounds the body: %s", async (_name, maxBodyBytes, status) => {
        for (const payload of [PAYLOAD, new TextEncoder().encode(PAYLOAD)]) {
            const receipt = await receiver({ maxBodyBytes }).receive({ headers: SIGNED, payload });
            expect(receipt.status).toBe(status);
        }
    });

    it("counts bytes, not characters", async () => {
        const payload = JSON.stringify({ name: "ž" });
        const limited = receiver({ maxBodyBytes: payload.length });
        expect((await limited.receive({ headers: SIGNED, payload })).status).toBe(413);
    });

    it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
        "refuses maxBodyBytes %s",
        (maxBodyBytes) => {
            expect(() => receiver({ maxBodyBytes })).toThrow(RangeError);
        },
    );

    it.each([[""], [[]], [[""]], [undefined], [[undefined]]])("refuses the token %j", (expectedToken) => {
        expect(() => receiver({ expectedToken: expectedToken as WebhookToken })).toThrow(TypeError);
    });

    it("answers 401, and stays up, when one of its tokens is not set", async () => {
        const expectedToken = [undefined, TOKEN] as unknown as WebhookToken;
        const target = receiver({ expectedToken });
        const forged = { ...SIGNED, "Clockify-Signature": OTHER };
        expect(await target.receive({ headers: forged, payload: PAYLOAD })).toEqual({ status: 401 });
        expect((await target.receive({ headers: SIGNED, payload: PAYLOAD })).status).toBe(200);
    });

    class Handlers {
        readonly seen: string[] = [];
        NEW_TAG({ event }: { event: string }): void {
            this.seen.push(event);
        }
    }

    it("calls the methods of a class instance, on that instance", async () => {
        const handlers = new Handlers();
        expect(await receiver({ handlers }).receive({ headers: SIGNED, payload: PAYLOAD })).toEqual({ status: 200, event: "NEW_TAG" });
        expect(handlers.seen).toEqual(["NEW_TAG"]);
    });

    it("calls an own handler for an event that the specification does not list", async () => {
        const called = vi.fn();
        const handlers = { BRAND_NEW: called } as WebhookHandlers;
        const headers = { ...SIGNED, "Clockify-Webhook-Event-Type": "BRAND_NEW" };
        expect(await receiver({ handlers }).receive({ headers, payload: PAYLOAD })).toEqual({ status: 200, event: "BRAND_NEW" });
        expect(called).toHaveBeenCalledTimes(1);
    });

    const onErrors: [string, NonNullable<WebhookReceiverOptions["onError"]>][] = [
        ["rejects", () => Promise.reject(new Error("log is down"))],
        ["throws", () => { throw new Error("log is down"); }],
    ];

    it.each(onErrors)("answers as it would have when onError %s", async (_name, onError) => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const target = receiver({ handlers: { NEW_TAG: () => Promise.reject(new Error("boom")) }, onError });
        expect(await target.receive({ headers: SIGNED, payload: PAYLOAD })).toEqual({ status: 500, event: "NEW_TAG" });
        expect(await target.receive({ headers: SIGNED, payload: "{" })).toEqual({ status: 400 });
        const broken = new ReadableStream({ pull: () => Promise.reject(new Error("cut off")) });
        const request = new Request("http://localhost/hook", {
            method: "POST", headers: SIGNED, body: broken, duplex: "half",
        } as RequestInit);
        expect((await target.fetch(request)).status).toBe(400);
        expect(warn).toHaveBeenCalledTimes(3);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("onError failed"), expect.objectContaining({ message: "log is down" }));
        warn.mockRestore();
    });

    it.each([
        ["a malformed body", "{"],
        ["a failed handler", PAYLOAD],
    ])("waits for onError before it answers %s", async (_name, payload) => {
        const order: string[] = [];
        const onError = async () => {
            await new Promise((resolve) => setTimeout(resolve, 5));
            order.push("reported");
        };
        const handlers = { NEW_TAG: () => Promise.reject(new Error("boom")) };
        await receiver({ handlers, onError }).receive({ headers: SIGNED, payload });
        order.push("answered");
        expect(order).toEqual(["reported", "answered"]);
    });

    it("dispatches a recovered event without a signature", async () => {
        const onTag = vi.fn();
        const recovered = { event: "NEW_TAG", payload: TAG };
        const receipt = await receiver({ handlers: { NEW_TAG: onTag } }).dispatch(recovered);
        expect(receipt).toEqual({ status: 200, event: "NEW_TAG" });
        expect(onTag).toHaveBeenCalledWith({ ...TAG, event: "NEW_TAG" }, recovered);
    });
});

describe("createWebhookReceiver fetch handler", () => {
    const post = (init: RequestInit = {}) =>
        new Request("http://localhost/hook", {
            method: "POST",
            headers: SIGNED,
            body: PAYLOAD,
            ...init,
        });

    it("handles a delivery", async () => {
        const onTag = vi.fn();
        const response = await receiver({ handlers: { NEW_TAG: onTag } }).fetch(post());
        expect(response.status).toBe(200);
        expect(await response.text()).toBe("");
        expect(onTag).toHaveBeenCalledWith(
            { ...TAG, event: "NEW_TAG" },
            expect.objectContaining({ payload: TAG }),
        );
    });

    it("joins a body that arrives in pieces, even inside one character", async () => {
        const bytes = new TextEncoder().encode(JSON.stringify({ name: "žurka" }));
        const body = new ReadableStream<Uint8Array>({
            start(controller) {
                for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
                controller.close();
            },
        });
        const onTag = vi.fn();
        const request = post({ body, duplex: "half" } as RequestInit);
        await receiver({ handlers: { NEW_TAG: onTag } }).fetch(request);
        expect(onTag.mock.calls[0]?.[0]).toEqual({ name: "žurka", event: "NEW_TAG" });
    });

    it.each(["GET", "PUT", "DELETE"])("answers 405 to %s", async (method) => {
        const request = new Request("http://localhost/hook", { method, headers: SIGNED });
        expect((await receiver().fetch(request)).status).toBe(405);
    });

    it("answers 401 without reading the body", async () => {
        const request = post({ headers: { ...SIGNED, "Clockify-Signature": OTHER } });
        expect((await receiver().fetch(request)).status).toBe(401);
        expect(request.bodyUsed).toBe(false);
    });

    it("answers 400 to an empty body", async () => {
        expect((await receiver().fetch(post({ body: null }))).status).toBe(400);
    });

    it.each([
        ["at the limit", PAYLOAD.length, 200],
        ["one byte over it", PAYLOAD.length - 1, 413],
    ])("bounds a streamed body: %s", async (_name, maxBodyBytes, status) => {
        const request = new Request("https://example.com/hooks", { method: "POST", headers: SIGNED, body: PAYLOAD });
        expect((await receiver({ maxBodyBytes }).fetch(request)).status).toBe(status);
    });

    it("answers 413, stops reading and cancels an oversized body", async () => {
        const cancel = vi.fn();
        let pulls = 0;
        const body = new ReadableStream<Uint8Array>(
            {
                pull(controller) {
                    pulls += 1;
                    controller.enqueue(new Uint8Array(8));
                },
                cancel,
            },
            { highWaterMark: 0 },
        );
        const request = post({ body, duplex: "half" } as RequestInit);
        expect((await receiver({ maxBodyBytes: 16 }).fetch(request)).status).toBe(413);
        expect(pulls).toBeLessThan(6);
        await vi.waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
    });

    it("answers 400 and reports when the body cannot be read", async () => {
        const onError = vi.fn();
        const body = new ReadableStream<Uint8Array>({
            pull: (controller) => controller.error(new Error("connection reset")),
        });
        const request = post({ body, duplex: "half" } as RequestInit);
        expect((await receiver({ onError }).fetch(request)).status).toBe(400);
        expect(onError).toHaveBeenCalledWith(
            expect.objectContaining({ message: "connection reset" }),
            undefined,
        );
    });
});

describe("createWebhookReceiver Node handler", () => {
    const servers: { close(): void }[] = [];
    afterEach(() => {
        for (const server of servers.splice(0)) server.close();
    });

    async function listen(options: Partial<WebhookReceiverOptions>): Promise<string> {
        const { node } = receiver(options);
        const server = createServer((request, response) => void node(request, response));
        servers.push(server);
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        return `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
    }

    it.each([
        ["a verified delivery", { headers: SIGNED, body: PAYLOAD }, 200, "keep-alive"],
        ["a forged delivery", { headers: {}, body: PAYLOAD }, 401, "close"],
        ["an oversized delivery", { headers: SIGNED, body: "x".repeat(200_000) }, 413, "close"],
        ["malformed JSON", { headers: SIGNED, body: "{" }, 400, "keep-alive"],
    ])("answers %s", async (_name, init, status, connection) => {
        const url = await listen({ maxBodyBytes: 1000 });
        const response = await fetch(url, { method: "POST", ...init });
        expect(response.status).toBe(status);
        expect(response.headers.get("connection")).toBe(connection);
    });

    it("answers 405 to another method", async () => {
        const response = await fetch(await listen({}), { method: "PUT", body: "x" });
        expect(response.status).toBe(405);
    });

    it("runs the handler", async () => {
        const onTag = vi.fn();
        const url = await listen({ handlers: { NEW_TAG: onTag } });
        await fetch(url, { method: "POST", headers: SIGNED, body: PAYLOAD });
        expect(onTag.mock.calls[0]?.[0]).toEqual({ ...TAG, event: "NEW_TAG" });
    });
});

describe("createTestDelivery", () => {
    it("builds a delivery the receiver accepts", async () => {
        const onTag = vi.fn();
        const { headers, body } = createTestDelivery({
            event: "NEW_TAG",
            payload: TAG,
            token: TOKEN,
        });
        expect(headers).toEqual({ ...SIGNED, "Content-Type": "application/json" });
        const receipt = await receiver({ handlers: { NEW_TAG: onTag } }).receive({
            headers,
            payload: body,
        });
        expect(receipt.status).toBe(200);
        expect(onTag.mock.calls[0]?.[0]).toEqual({ ...TAG, event: "NEW_TAG" });
    });
});

describe("undeliveredWebhookEvents", () => {
    const row = (id: string) => ({
        id,
        status: "FAILED",
        statusCode: 500,
        retryCount: 3,
        respondedAt: "2026-12-01T01:12:00Z",
        requestBody: PAYLOAD,
    });

    /** Answers as Clockify does: the first page is page 1, and page 0 gets it too (live-webhooks.json rows 58 and 59). */
    function client(pages: ReturnType<typeof row>[][], webhookEvent = "NEW_TAG") {
        return {
            webhooks: {
                get: vi.fn().mockResolvedValue({ id: "hook", webhookEvent }),
                getWebhookEventStatusesWithLatestLog: vi.fn(({ page }: { page: number }) =>
                    Promise.resolve(pages[Math.max(1, page) - 1] ?? []),
                ),
            },
        };
    }

    type Reader = Parameters<typeof undeliveredWebhookEvents>[0];
    async function collect(
        source: ReturnType<typeof client>,
        options: Partial<Parameters<typeof undeliveredWebhookEvents>[1]> = {},
    ) {
        const events = [];
        for await (const event of undeliveredWebhookEvents(source as unknown as Reader, {
            workspaceId: "ws-1",
            webhookId: "hook",
            ...options,
        })) {
            events.push(event);
        }
        return events;
    }

    it("yields failed events with the webhook's event name and the parsed body", async () => {
        const source = client([[row("1")]]);
        expect(await collect(source)).toEqual([
            {
                id: "1",
                event: "NEW_TAG",
                status: "FAILED",
                statusCode: 500,
                retryCount: 3,
                respondedAt: "2026-12-01T01:12:00Z",
                body: PAYLOAD,
                payload: TAG,
            },
        ]);
        expect(source.webhooks.getWebhookEventStatusesWithLatestLog).toHaveBeenCalledWith(
            { workspaceId: "ws-1", webhookId: "hook", page: 1, size: 50, statuses: "FAILED" },
            {},
        );
    });

    it("walks every page, skips repeated rows and forwards the status and the signal", async () => {
        const source = client([[row("1"), row("2")], [row("2"), row("3")], [row("4")]]);
        const { signal } = new AbortController();
        const events = await collect(source, { pageSize: 2, status: "RETRYING", signal });
        expect(events.map((event) => event.id)).toEqual(["1", "2", "3", "4"]);
        const calls = source.webhooks.getWebhookEventStatusesWithLatestLog.mock.calls as unknown[][];
        expect(calls.map(([request]) => (request as { page: number }).page)).toEqual([1, 2, 3]);
        expect(calls[0]).toEqual([
            expect.objectContaining({ statuses: "RETRYING", size: 2 }),
            { abortSignal: signal },
        ]);
        expect(source.webhooks.get).toHaveBeenCalledWith({ workspaceId: "ws-1", webhookId: "hook" }, { abortSignal: signal });
    });

    it("yields each delivery once, also the rows without an id", async () => {
        const anonymous = { ...row("x"), id: undefined } as unknown as ReturnType<typeof row>;
        expect(await collect(client([[anonymous, anonymous], [anonymous]]), { pageSize: 2 })).toHaveLength(3);
    });

    it("fails instead of ending early when maxPages stops it", async () => {
        const source = client([[row("1")], [row("2")], [row("3")]]);
        const seen: (string | undefined)[] = [];
        const read = async () => {
            const options = { workspaceId: "ws-1", webhookId: "hook", pageSize: 1, maxPages: 2 };
            for await (const { id } of undeliveredWebhookEvents(source as unknown as Reader, options)) seen.push(id);
        };
        await expect(read()).rejects.toThrow("undeliveredWebhookEvents: stopped after 2 pages. There may be more events.");
        expect(seen).toEqual(["1", "2"]);
    });

    it("does not fail when the last allowed page is the last one", async () => {
        expect(await collect(client([[row("1")], []]), { pageSize: 1, maxPages: 2 })).toHaveLength(1);
    });

    it.each([
        ["reads on after a short page that is not the last", { 1: [["1"], "false"], 2: [["2"], "true"] }, ["1", "2"]],
        ["stops at a full page that is the last", { 1: [["1", "2"], "true"], 2: [["3"], "true"] }, ["1", "2"]],
        ["stops at an empty page whatever the header says", { 1: [["1", "2"], "false"], 2: [[], "false"], 3: [["3"], "true"] }, ["1", "2"]],
        ["reads on after a full page without the header", { 1: [["1", "2"], null], 2: [["3"], null], 3: [["4"], null] }, ["1", "2", "3"]],
    ] as [string, Record<number, [string[], string | null]>, string[]][])("%s", async (_name, pages, expected) => {
        const source = createClockifyClient({
            apiKey: "k",
            fetch: async (input, init) => {
                const url = new URL(new Request(input, init).url);
                if (!url.pathname.endsWith("/statuses")) return Response.json({ id: "hook", webhookEvent: "NEW_TAG" });
                const [ids, last] = pages[Number(url.searchParams.get("page"))]!;
                return Response.json(ids.map(row), last === null ? {} : { headers: { "Last-Page": last } });
            },
        });
        const onPartialPage = vi.fn();
        const events = await collect(source as unknown as ReturnType<typeof client>, { pageSize: 2, onPartialPage });
        expect(events.map(({ id }) => id)).toEqual(expected);
        const short = Object.entries(pages).filter(([, [ids, last]]) => ids.length < 2 && last === "false");
        expect(onPartialPage.mock.calls).toEqual(short.map(([page, [ids]]) => [{ page: Number(page), count: ids.length }]));
    });

    it("reports a full page that Clockify marks as partial", async () => {
        const source = createClockifyClient({
            apiKey: "k",
            fetch: async (input, init) => new URL(new Request(input, init).url).pathname.endsWith("/statuses")
                ? Response.json([row("1")], { status: 206, headers: { "Last-Page": "true" } })
                : Response.json({ id: "hook", webhookEvent: "NEW_TAG" }),
        });
        const onPartialPage = vi.fn();
        await collect(source as unknown as ReturnType<typeof client>, { pageSize: 1, onPartialPage });
        expect(onPartialPage).toHaveBeenCalledExactlyOnceWith({ page: 0, count: 1 });
    });

    it.each([undefined, "not json"])("keeps a row whose body is %s", async (requestBody) => {
        const damaged = { ...row("1"), requestBody } as ReturnType<typeof row>;
        const [event] = await collect(client([[damaged]]));
        expect(event).toMatchObject({ id: "1", body: requestBody, payload: undefined });
    });

    it.each([
        ["pageSize", 0],
        ["pageSize", 1.5],
        ["pageSize", 201],
        ["maxPages", 0],
        ["maxPages", -1],
    ])("refuses %s %s before any request", async (name, value) => {
        const source = client([]);
        await expect(collect(source, { [name]: value })).rejects.toThrow(RangeError);
        expect(source.webhooks.get).not.toHaveBeenCalled();
    });

    it("feeds a receiver", async () => {
        const onTag = vi.fn();
        const target = receiver({ handlers: { NEW_TAG: onTag } });
        for (const event of await collect(client([[row("1")]]))) await target.dispatch(event);
        expect(onTag.mock.calls[0]?.[0]).toEqual({ ...TAG, event: "NEW_TAG" });
    });
});
