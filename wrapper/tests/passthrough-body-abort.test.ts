import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import { ClockifyApiClient } from "../index.js";

/**
 * `client.fetch()` returns the raw `Response`, so the caller consumes the body
 * after the SDK has returned. `timeoutInSeconds` bounds the wait for response
 * headers; the caller's `abortSignal` must keep cancelling the body read after
 * that. Real `fetch` against a local server that sends headers and then stalls,
 * so the body stream is tied to the request signal exactly as in production.
 */
const servers: Server[] = [];
const stalled: ServerResponse[] = [];

afterEach(async () => {
    for (const response of stalled.splice(0)) response.destroy();
    await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
});

async function stallingServer(): Promise<string> {
    const server = createServer((_request, response) => {
        response.writeHead(200, { "content-type": "text/plain" });
        response.write("partial body, the rest never arrives");
        stalled.push(response);
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
}

const HUNG = Symbol("body read still pending");

async function settleWithin(promise: Promise<unknown>, ms: number): Promise<unknown> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise((resolve) => {
        timer = setTimeout(() => resolve(HUNG), ms);
    });
    try {
        return await Promise.race([
            promise.then(
                () => "resolved",
                (reason: unknown) => reason,
            ),
            deadline,
        ]);
    } finally {
        clearTimeout(timer);
    }
}

describe("ClockifyApiClient.fetch caller abort after headers", () => {
    it.each([
        ["with timeoutInSeconds", { timeoutInSeconds: 1 }],
        ["without timeoutInSeconds", {}],
    ])("cancels a stalled body read with the caller's reason (%s)", async (_label, timeout) => {
        const environment = await stallingServer();
        const sdk = new ClockifyApiClient({ apiKey: "secret", environment });
        const controller = new AbortController();
        const response = await sdk.fetch("user", undefined, {
            ...timeout,
            maxRetries: 0,
            abortSignal: controller.signal,
        });
        expect(response.status).toBe(200);

        const reason = new Error("caller gave up on the body");
        setTimeout(() => controller.abort(reason), 40);
        const started = Date.now();
        const outcome = await settleWithin(response.text(), 750);

        expect(outcome).not.toBe(HUNG);
        expect(outcome).toBe(reason);
        expect(Date.now() - started).toBeLessThan(750);
    });
});
