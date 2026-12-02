import { subscribe } from "node:diagnostics_channel";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { afterAll, beforeAll, expect } from "vitest";

import { createClockifyClient, type CreateClockifyClientOptions } from "../create-client.js";
import { ClockifyApiClient } from "../src/index.js";

setFlagsFromString("--expose-gc");
export const gc = runInNewContext("gc") as () => void;

export const open = new Set<ServerResponse>();
export let requests = 0;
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
export let environment = "";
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

export type Phase = "headers" | "body";

export async function expectCancelled(signal: string, phase: Phase, read: (signal: AbortSignal) => Promise<unknown>): Promise<void> {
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

export const signals = {
    "AbortSignal.timeout": (delay: number) => AbortSignal.timeout(delay),
    "an AbortController": (delay: number) => {
        const controller = new AbortController();
        setTimeout(() => { controller.abort(); }, delay);
        return controller.signal;
    },
};
export const clients: Record<string, Partial<CreateClockifyClientOptions>> = {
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
const bare: Record<string, Partial<CreateClockifyClientOptions>> = {
    "a bare ClockifyApiClient": {},
    "a bare ClockifyApiClient, retries and a timeout": { maxRetries: 2, timeoutInSeconds: 30 },
};
export const build = (name: string, overrides: Partial<CreateClockifyClientOptions> = {}): ClockifyApiClient => {
    const options = { apiKey: "k", environment, maxRetries: 0, ...overrides };
    return name in bare
        ? new ClockifyApiClient({ ...options, ...bare[name] } as ClockifyApiClient.Options)
        : createClockifyClient({ ...options, ...clients[name] } as CreateClockifyClientOptions);
};
export const clientNames = [...Object.keys(clients), ...Object.keys(bare)];
export const reads: Record<string, (response: Response) => Promise<unknown>> = {
    "text()": (response) => response.text(),
    "clone().text()": (response) => response.clone().text(),
    "a stream reader": async (response) => {
        const reader = response.body!.getReader();
        while (!(await reader.read()).done);
    },
};
export const phases: Phase[] = ["headers", "body"];
