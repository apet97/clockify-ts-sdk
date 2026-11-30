import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { afterAll, beforeAll, expect, it } from "vitest";

import { createClockifyClient, type CreateClockifyClientOptions } from "../create-client.js";

// A derived Request follows its source's signal weakly, so a caller's abort is
// lost if a link is collected while the response body is still being read. A
// real server and a real collection are the point: a stub transport that nothing
// else references would itself be collected.
setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

const open = new Set<ServerResponse>();
let ended = 0;
const server = createServer((request, response) => {
    open.add(response);
    response.on("close", () => {
        ended += 1;
        open.delete(response);
    });
    if (request.url?.startsWith("/v1/silent")) return;
    response.writeHead(200, { "content-type": "application/octet-stream" });
    response.write("partial");
});
let environment = "";
beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    environment = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
    server.closeAllConnections();
    server.close();
});

async function outcome(read: Promise<unknown>): Promise<string> {
    const sweep = setInterval(gc, 5);
    let timer: NodeJS.Timeout | undefined;
    try {
        return await Promise.race([
            read.then(() => "resolved", (cause: unknown) => (cause as Error).name),
            new Promise<string>((resolve) => { timer = setTimeout(() => { resolve("pending"); }, 2_000); }),
        ]);
    } finally {
        clearInterval(sweep);
        clearTimeout(timer);
    }
}

const signals = {
    "AbortSignal.timeout": () => AbortSignal.timeout(100),
    "an AbortController": () => {
        const controller = new AbortController();
        setTimeout(() => { controller.abort(); }, 100);
        return controller.signal;
    },
};
const clients: Record<string, Partial<CreateClockifyClientOptions>> = {
    "default options": {},
    "a timeout": { timeoutInSeconds: 30 },
    "hooks": { hooks: { afterResponse: () => undefined } },
    "hooks and retries": { hooks: { afterResponse: () => undefined }, maxRetries: 2 },
    "retries and a timeout": { maxRetries: 2, timeoutInSeconds: 30 },
    "hooks, a retry policy and a timeout": {
        hooks: { afterResponse: () => undefined }, retryPolicy: { maxRetries: 2 }, timeoutInSeconds: 30,
    },
    "a retry policy": { retryPolicy: { maxRetries: 2 } },
    "a custom fetch": { fetch: (...args) => fetch(...args) },
};
const reads: Record<string, (response: Response) => Promise<unknown>> = {
    "text()": (response) => response.text(),
    "clone().text()": (response) => response.clone().text(),
    "a stream reader": async (response) => {
        const reader = response.body!.getReader();
        while (!(await reader.read()).done);
    },
};
const cases = Object.keys(signals).flatMap((signal) =>
    Object.keys(clients).flatMap((client) => Object.keys(reads).map((read) => [signal, client, read] as const)));

it.each(cases)("%s cancels a client.fetch() body read after a collection, with %s, through %s", async (signal, options, read) => {
    const before = ended;
    const client = createClockifyClient({ apiKey: "k", environment, maxRetries: 0, ...clients[options] } as CreateClockifyClientOptions);
    const name = signal === "AbortSignal.timeout" ? "TimeoutError" : "AbortError";
    const result = await outcome((async () => reads[read]!(await client.fetch("/v1/user", { signal: signals[signal as keyof typeof signals]() })))());
    expect(result).toBe(name);
    // The transport was cancelled too, not only the caller's promise.
    await expect.poll(() => ended).toBeGreaterThan(before);
});

it.each(Object.keys(signals))("%s cancels a binary body read after a collection", async (signal) => {
    const client = createClockifyClient({ apiKey: "k", environment, maxRetries: 0 });
    const result = await outcome((async () => {
        const body = await client.expenses.downloadReceipt(
            { workspaceId: "w", expenseId: "e", fileId: "f" },
            { abortSignal: signals[signal as keyof typeof signals]() },
        );
        return body.arrayBuffer();
    })());
    expect(result).toBe(signal === "AbortSignal.timeout" ? "TimeoutError" : "AbortError");
});

// A Request input carries its own derived signal, and one whose target differs
// from its URL is rebuilt before dispatch: each adds a link to keep.
const requestInputs = Object.keys(signals).flatMap((signal) =>
    Object.keys(clients).flatMap((client) =>
        ["as given", "retargeted"].flatMap((target) =>
            ["headers", "body"].map((phase) => [signal, target, phase, client] as const))));

it.each(requestInputs)("%s on a Request %s cancels a wait for its %s after a collection, with %s", async (signal, target, phase, options) => {
    const before = ended;
    const client = createClockifyClient({ apiKey: "k", environment, maxRetries: 0, ...clients[options] } as CreateClockifyClientOptions);
    const result = await outcome((async () => {
        const response = await client.fetch(
            new Request(`${environment}/v1/${phase === "headers" ? "silent" : "user"}`, {
                // Not "error": Node 22.13's own fetch drops an abort there after a collection.
                redirect: "manual",
                signal: signals[signal as keyof typeof signals](),
            }),
            undefined,
            target === "retargeted" ? { queryParams: { page: 1 } } : undefined,
        );
        return response.text();
    })());
    expect(result).toBe(signal === "AbortSignal.timeout" ? "TimeoutError" : "AbortError");
    await expect.poll(() => ended).toBeGreaterThan(before);
});

// A typed call rejects from its own listeners, so only the closed connection shows
// that the abort also reached the transport.
const typedCalls = Object.keys(signals).flatMap((signal) =>
    Object.keys(clients).flatMap((client) => ["headers", "body"].map((phase) => [signal, phase, client] as const)));

it.each(typedCalls)("%s closes a typed call's connection while it waits for its %s, after a collection, with %s", async (signal, phase, options) => {
    const before = ended;
    const client = createClockifyClient({
        apiKey: "k", environment: phase === "headers" ? `${environment}/v1/silent` : environment, maxRetries: 0, ...clients[options],
    } as CreateClockifyClientOptions);
    const result = await outcome((async () =>
        client.users.getCurrentUser({}, { abortSignal: signals[signal as keyof typeof signals]() }))());
    expect(result).toBe(signal === "AbortSignal.timeout" ? "TimeoutError" : "AbortError");
    await expect.poll(() => ended).toBeGreaterThan(before);
});

it("releases a long-lived signal once the bodies it covers are collected", async () => {
    const controller = new AbortController();
    const { signal } = controller;
    const add = signal.addEventListener.bind(signal);
    const remove = signal.removeEventListener.bind(signal);
    let listeners = 0;
    signal.addEventListener = (...args: Parameters<typeof add>) => { listeners += 1; add(...args); };
    signal.removeEventListener = (...args: Parameters<typeof remove>) => { listeners -= 1; remove(...args); };
    const client = createClockifyClient({ apiKey: "k", maxRetries: 0, timeoutInSeconds: 30, fetch: async () => new Response("{}") });
    for (let index = 0; index < 25; index += 1) await (await client.fetch("/v1/user", { signal })).text();
    await expect.poll(() => { gc(); return listeners; }, { timeout: 5_000 }).toBe(0);
});
