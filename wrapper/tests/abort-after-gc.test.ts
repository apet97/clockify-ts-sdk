import { subscribe } from "node:diagnostics_channel";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { afterAll, beforeAll, expect, it } from "vitest";

import { composedFetch } from "../composed-fetch.js";
import { createClockifyClient, type CreateClockifyClientOptions } from "../create-client.js";
import { ClockifyApiClient } from "../src/index.js";

// A derived Request follows its source's signal weakly, so a caller's abort is
// lost if a link is collected while the response body is still being read. A
// real server and a real collection are the point: a stub transport that nothing
// else references would itself be collected.
setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

const open = new Set<ServerResponse>();
let requests = 0;
let headers = 0;
subscribe("undici:request:headers", () => { headers += 1; });
const server = createServer((request, response) => {
    requests += 1;
    open.add(response);
    response.on("close", () => { open.delete(response); });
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

async function outcome(read: Promise<unknown>, limit: number): Promise<string> {
    const sweep = setInterval(gc, 5);
    let timer: NodeJS.Timeout | undefined;
    try {
        return await Promise.race([
            read.then(() => "resolved", (cause: unknown) => (cause as Error).name),
            new Promise<string>((resolve) => { timer = setTimeout(() => { resolve("pending"); }, limit); }),
        ]);
    } finally {
        clearInterval(sweep);
        clearTimeout(timer);
    }
}

type Phase = "headers" | "body";

/** The caller rejects, and no connection stays open: the transport was cancelled
 * too. A starved machine can abort before the phase under test, which would prove
 * nothing, so that attempt is repeated with a longer delay and the last must reach it. */
async function expectCancelled(signal: string, phase: Phase, read: (signal: AbortSignal) => Promise<unknown>): Promise<void> {
    for (const delay of [100, 1_000]) {
        const before = { requests, headers };
        const result = await outcome(read(signals[signal as keyof typeof signals](delay)), delay + 2_000);
        try {
            expect(result).toBe(signal === "AbortSignal.timeout" ? "TimeoutError" : "AbortError");
            await expect.poll(() => open.size).toBe(0);
        } finally {
            for (const response of open) response.destroy();
        }
        if (requests > before.requests && (phase === "headers" || headers > before.headers)) return;
    }
    expect.unreachable(`aborted before the ${phase} under test`);
}

const signals = {
    "AbortSignal.timeout": (delay: number) => AbortSignal.timeout(delay),
    "an AbortController": (delay: number) => {
        const controller = new AbortController();
        setTimeout(() => { controller.abort(); }, delay);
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
// Without createClockifyClient there is no composedFetch, which keeps some of the
// same links: only these rows depend on the generated runtime alone.
const bare: Record<string, Partial<CreateClockifyClientOptions>> = {
    "a bare ClockifyApiClient": {},
    "a bare ClockifyApiClient, retries and a timeout": { maxRetries: 2, timeoutInSeconds: 30 },
};
const build = (name: string, overrides: Partial<CreateClockifyClientOptions> = {}): ClockifyApiClient => {
    const options = { apiKey: "k", environment, maxRetries: 0, ...overrides };
    return name in bare
        ? new ClockifyApiClient({ ...options, ...bare[name] } as ClockifyApiClient.Options)
        : createClockifyClient({ ...options, ...clients[name] } as CreateClockifyClientOptions);
};
const clientNames = [...Object.keys(clients), ...Object.keys(bare)];
const reads: Record<string, (response: Response) => Promise<unknown>> = {
    "text()": (response) => response.text(),
    "clone().text()": (response) => response.clone().text(),
    "a stream reader": async (response) => {
        const reader = response.body!.getReader();
        while (!(await reader.read()).done);
    },
};
const cases = Object.keys(signals).flatMap((signal) =>
    clientNames.flatMap((client) => Object.keys(reads).map((read) => [signal, client, read] as const)));

it.each(cases)("%s cancels a client.fetch() body read after a collection, with %s, through %s", async (signal, options, read) => {
    const client = build(options);
    await expectCancelled(signal, "body", async (abort) => reads[read]!(await client.fetch("/v1/user", { signal: abort })));
}, 10_000);

it.each(Object.keys(signals))("%s cancels a binary body read after a collection", async (signal) => {
    const client = createClockifyClient({ apiKey: "k", environment, maxRetries: 0 });
    await expectCancelled(signal, "body", async (abortSignal) =>
        (await client.expenses.downloadReceipt({ workspaceId: "w", expenseId: "e", fileId: "f" }, { abortSignal })).arrayBuffer());
}, 10_000);

// A Request input carries its own derived signal, and one whose target differs
// from its URL is rebuilt before dispatch: each adds a link to keep.
const phases: Phase[] = ["headers", "body"];
const requestInputs = Object.keys(signals).flatMap((signal) =>
    clientNames.flatMap((client) =>
        ["as given", "retargeted"].flatMap((target) =>
            phases.map((phase) => [signal, target, phase, client] as const))));

it.each(requestInputs)("%s on a Request %s cancels a wait for its %s after a collection, with %s", async (signal, target, phase, options) => {
    const client = build(options);
    await expectCancelled(signal, phase, async (abort) => {
        const response = await client.fetch(
            new Request(`${environment}/v1/${phase === "headers" ? "silent" : "user"}`, {
                // Not "error": Node 22.13's own fetch drops an abort there after a collection.
                redirect: "manual",
                signal: abort,
            }),
            undefined,
            target === "retargeted" ? { queryParams: { page: 1 } } : undefined,
        );
        return response.text();
    });
}, 10_000);

// A typed call rejects from its own listeners, so only the closed connection shows
// that the abort also reached the transport.
const typedCalls = Object.keys(signals).flatMap((signal) =>
    clientNames.flatMap((client) => phases.map((phase) => [signal, phase, client] as const)));

it.each(typedCalls)("%s closes a typed call's connection while it waits for its %s, after a collection, with %s", async (signal, phase, options) => {
    const client = build(options, phase === "headers" ? { environment: `${environment}/v1/silent` } : {});
    await expectCancelled(signal, phase, async (abortSignal) => client.users.getCurrentUser({}, { abortSignal }));
}, 10_000);

const composed = { "no options": {}, "hooks": { hooks: { afterResponse: () => undefined } }, "a retry policy": { retryPolicy: { maxRetries: 2 } } };
const direct = Object.keys(signals).flatMap((signal) =>
    Object.keys(composed).flatMap((options) => ["a URL", "a Request"].flatMap((input) =>
        Object.keys(reads).map((read) => [signal, input, options, read] as const))));

it.each(direct)("%s cancels a body read of composedFetch() with %s and %s, through %s", async (signal, input, options, read) => {
    const send = composedFetch(composed[options as keyof typeof composed]);
    const url = `${environment}/v1/user`;
    await expectCancelled(signal, "body", async (abort) =>
        reads[read]!(await (input === "a URL" ? send(url, { signal: abort }) : send(new Request(url, { signal: abort })))));
}, 10_000);

it.each(clientNames)("a response dropped unread closes its connection, with %s", async (options) => {
    const client = build(options);
    const before = requests;
    await client.fetch("/v1/user");
    expect(requests).toBeGreaterThan(before);
    await expect.poll(() => { gc(); return open.size; }, { timeout: 5_000 }).toBe(0);
}, 10_000);

it.each(["a timeout", "a retry policy", "retries and a timeout"])("releases a long-lived signal once the bodies it covers are collected, with %s", async (options) => {
    const controller = new AbortController();
    const { signal } = controller;
    const add = signal.addEventListener.bind(signal);
    const remove = signal.removeEventListener.bind(signal);
    let listeners = 0;
    signal.addEventListener = (...args: Parameters<typeof add>) => { listeners += 1; add(...args); };
    signal.removeEventListener = (...args: Parameters<typeof remove>) => { listeners -= 1; remove(...args); };
    const client = createClockifyClient({
        apiKey: "k", maxRetries: 0, ...clients[options], fetch: async () => new Response("{}"),
    } as CreateClockifyClientOptions);
    for (let index = 0; index < 25; index += 1) await (await client.fetch("/v1/user", { signal })).text();
    await expect.poll(() => { gc(); return listeners; }, { timeout: 5_000 }).toBe(0);
});
