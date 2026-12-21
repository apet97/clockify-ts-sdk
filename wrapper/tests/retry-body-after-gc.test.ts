import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { composedFetch } from "../composed-fetch.js";
import { createClockifyClient, type CreateClockifyClientOptions } from "../create-client.js";
import { ClockifyApiClient } from "../src/index.js";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

const payload = JSON.stringify({ name: "n" });
// AM-4: only a call that may repeat replays its body. invoices.filter is a POST whose declared
// effect is read, so it replays. A raw write is sent once, whatever the 429 says.
const filter = { workspaceId: "w", page: 1, pageSize: 1 };
let seen: string[] = [];
let when: "in flight" | "during backoff" = "in flight";
const server = createServer((request: IncomingMessage, response) => {
    let text = "";
    request.on("data", (chunk) => { text += String(chunk); });
    request.on("end", () => {
        seen.push(text);
        if (seen.length > 1) {
            response.writeHead(200, { "content-type": "application/json" }).end("{}");
            return;
        }
        const sweep = setInterval(gc, 5);
        const inFlight = when === "in flight";
        setTimeout(() => {
            if (inFlight) clearInterval(sweep);
            else setTimeout(() => { clearInterval(sweep); }, 800);
            response.writeHead(429, { "content-type": "application/json", "retry-after": inFlight ? "0" : "1" })
                .end(JSON.stringify({ code: 429, message: "Too many requests!" }));
        }, inFlight ? 60 : 5);
    });
});
let environment = "";
beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    environment = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
beforeEach(() => { seen = []; });
afterAll(() => {
    server.closeAllConnections();
    server.close();
});

const retryPolicy = { maxRetries: 1, initialDelayMs: 1, retryableMethods: ["GET", "PUT"] };
const client = (options: Partial<CreateClockifyClientOptions>) =>
    createClockifyClient({ apiKey: "k", environment, ...options } as CreateClockifyClientOptions);
const put = { method: "PUT", body: payload, headers: { "content-type": "application/json" } };
const target = "/v1/workspaces/w/tags/t";
const asRequest = () => new Request(environment + target, { ...put, redirect: "manual" });
const mutations = { maxRetries: 1, retryMutationMethods: true };
const replayed = { page: 1, pageSize: 1 };
const paths: Record<string, () => Promise<unknown>> = {
    "a typed read POST": () => client(mutations).invoices.filter(filter),
    "a timed typed read POST": () => client({ ...mutations, timeoutInSeconds: 30 }).invoices.filter(filter),
    "a typed read POST with a retry policy": () => client({ retryPolicy }).invoices.filter(filter),
    "a typed read POST whose retry policy hands its failure to a generated retry": () =>
        client({ retryPolicy: { ...retryPolicy, retryableMethods: ["HEAD"] } }).invoices.filter(filter, mutations),
    "a bare ClockifyApiClient read POST": () =>
        new ClockifyApiClient({ apiKey: "k", environment, ...mutations }).invoices.filter(filter),
};
// updateTaskCostRate has no evidence that a repeat is harmless, so a typed call never sends it again.
// A measured-safe tag update may repeat (write-resend.test.ts).
const rate = { workspaceId: "w", projectId: "p", taskId: "t", body: { amount: 1 } };
const writes: Record<string, () => Promise<unknown>> = {
    "a typed write": () => client(mutations).tasks.updateCostRate(rate),
    "a bare ClockifyApiClient write": () =>
        new ClockifyApiClient({ apiKey: "k", environment, ...mutations }).tasks.updateCostRate(rate),
    "client.fetch()": () => client(mutations).fetch(target, put),
    "client.fetch() of a Request": () => client(mutations).fetch(asRequest()),
    "client.fetch() with hooks": () => client({ ...mutations, hooks: { afterResponse: () => undefined } }).fetch(target, put),
    "composedFetch()": () => composedFetch({ retryPolicy })(environment + target, put),
    "composedFetch() of a Request": () => composedFetch({ retryPolicy })(asRequest()),
    "composedFetch() with an async beforeRequest hook": () => composedFetch({
        retryPolicy,
        hooks: { beforeRequest: async () => { for (let turn = 0; turn < 10; turn += 1) { gc(); await new Promise((resolve) => setTimeout(resolve, 5)); } } },
    })(environment + target, put),
};

it.each((["in flight", "during backoff"] as const).flatMap((moment) => Object.keys(paths).map((path) => [path, moment] as const)))(
    "%s replays its body after a collection %s",
    async (path, moment) => {
        when = moment;
        await paths[path]!();
        expect(seen.map((text) => JSON.parse(text) as unknown)).toEqual([replayed, replayed]);
    },
    10_000,
);

it.each(Object.keys(writes))("%s is sent once after Clockify's 429", async (path) => {
    when = "in flight";
    await writes[path]!().catch(() => undefined);
    const body = path.startsWith("a typed") || path.startsWith("a bare") ? rate.body : { name: "n" };
    expect(seen.map((text) => JSON.parse(text) as unknown)).toEqual([body]);
});

const uploads: Record<string, Partial<CreateClockifyClientOptions>> = {
    "default options": {},
    "a timeout": { timeoutInSeconds: 30 },
    "retries": mutations,
    "retries and a timeout": { ...mutations, timeoutInSeconds: 30 },
    "a retry policy": { retryPolicy },
    "a retry policy for other methods": { retryPolicy: { ...retryPolicy, retryableMethods: ["GET"] } },
};
it.each(Object.keys(uploads))("frees a streamed upload once no attempt can follow, with %s", async (option) => {
    let chunk: WeakRef<Uint8Array> | undefined;
    const upload = (): ReadableStream<Uint8Array> => new ReadableStream({
        start(stream) {
            const bytes = new Uint8Array(1_000_000);
            chunk = new WeakRef(bytes);
            stream.enqueue(bytes);
            stream.close();
        },
    });
    const response = await client({
        ...uploads[option],
        fetch: async (input, init) => {
            await new Request(input, init).arrayBuffer();
            return new Response(new ReadableStream());
        },
    }).fetch(target, { method: "PUT", body: upload(), duplex: "half" } as RequestInit);
    await expect.poll(() => { gc(); return chunk?.deref(); }, { timeout: 2_000 }).toBeUndefined();
    expect(response.body).not.toBeNull();
});

/** A request that a client call identified as a read with a body, such as a report POST. */
function identifiedRead(url: string, init: RequestInit): Request {
    const request = new Request(url, { ...init, method: "POST" });
    Object.defineProperty(request, Symbol.for("@apet97/clockify115-sdk.repeatBudget"), {
        value: { repeat: "read", fixed: false, limit: 0, spent: 0 },
    });
    return request;
}

it.each(["rejection", "abort during backoff"])("cancels every retained upload branch on %s", async (exit) => {
    const cancelled = vi.fn();
    const controller = new AbortController();
    const reason = new Error(exit);
    const fetch = vi.fn<typeof globalThis.fetch>(async () => {
        if (exit === "rejection") throw reason;
        return Response.json({ code: 429, message: "Too many requests!" }, { status: 429 });
    });
    const send = composedFetch({
        fetch,
        retryPolicy: { ...retryPolicy, initialDelayMs: 60_000 },
        hooks: { onRetry() { setImmediate(() => controller.abort(reason)); } },
    });
    const upload = new ReadableStream<Uint8Array>({ cancel: cancelled });
    const init = { method: "POST", body: upload, signal: controller.signal, duplex: "half" } as RequestInit;
    await expect(send(identifiedRead(environment + target, init))).rejects.toBe(reason);
    gc();
    await vi.waitFor(() => expect(cancelled).toHaveBeenCalledOnce());
    expect(fetch).toHaveBeenCalledOnce();
});

it("releases each abandoned upload before the next verified retry", async () => {
    const attempts: Request[] = [];
    const send = composedFetch({
        retryPolicy: { ...retryPolicy, maxRetries: 3, initialDelayMs: 0 },
        fetch: async (input) => {
            if (!(input instanceof Request)) throw new TypeError("Expected an upload request");
            for (const previous of attempts) expect(previous.bodyUsed).toBe(true);
            attempts.push(input);
            if (attempts.length < 4) {
                return Response.json({ code: 429, message: "Too many requests!" }, { status: 429 });
            }
            expect(await input.text()).toBe(payload);
            return new Response("ok");
        },
    });

    await expect(send(identifiedRead(environment + target, put))).resolves.toHaveProperty("status", 200);
    expect(attempts).toHaveLength(4);
});

it("keeps the latest clone alive during backoff so Node 22 cannot cancel the replay source", async () => {
    let latest: WeakRef<Request> | undefined;
    class TrackedRequest extends Request {
        override clone(): Request {
            const copy = super.clone();
            latest = new WeakRef(copy);
            return copy;
        }
    }
    const controller = new AbortController();
    const reason = new Error("stop after collection");
    const onRetry = vi.fn();
    const send = composedFetch({
        retryPolicy: { ...retryPolicy, initialDelayMs: 60_000 },
        fetch: async () => Response.json({ code: 429, message: "Too many requests!" }, { status: 429 }),
        hooks: { onRetry },
    });
    vi.stubGlobal("Request", TrackedRequest);
    const pending = send(identifiedRead(environment + target, { ...put, signal: controller.signal }));
    try {
        await vi.waitFor(() => expect(onRetry).toHaveBeenCalledOnce());
        await new Promise((resolve) => setImmediate(resolve));
        gc();
        expect(latest?.deref()).toBeDefined();
    } finally {
        controller.abort(reason);
        vi.unstubAllGlobals();
        await expect(pending).rejects.toBe(reason);
    }
});
