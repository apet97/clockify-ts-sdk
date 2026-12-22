import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import { composedFetch, type RetryPolicy } from "../composed-fetch.js";
import { createClockifyClient } from "../create-client.js";
import { createClockifyLag } from "../lag.js";
import { ClockifyApiClient, ClockifyApiTimeoutError, type ClockifyApi } from "../src/index.js";

const workspaceId = "000000000000000000000001";
const tag = { id: "000000000000000000000002", name: "Field work", workspaceId, archived: false };
const create = { workspaceId, body: { name: tag.name } };
const NEVER = 3_600_000;

/** A server that answers after `ms`. As with a real fetch, the end of the request's signal ends the request, and `cuts` has the moment of each such end. */
function server(ms: number) {
    const cuts: number[] = [];
    const fetch = vi.fn<typeof globalThis.fetch>((input, init) => {
        const request = new Request(input, init);
        const started = Date.now();
        return new Promise<Response>((resolve, reject) => {
            const timer = setTimeout(() => resolve(Response.json(tag)), ms);
            request.signal.addEventListener("abort", () => {
                clearTimeout(timer);
                cuts.push(Date.now() - started);
                reject(request.signal.reason as Error);
            }, { once: true });
        });
    });
    return { fetch, cuts };
}

/** How the call ended. Fake time moves on to the next timer only after the work before it had real turns of the event loop. */
async function end(call: Promise<unknown>): Promise<unknown> {
    const ended: unknown[] = [];
    call.then((value) => ended.push({ value }), (error: unknown) => ended.push({ error }));
    for (let step = 0; step < 100 && ended.length === 0; step++) {
        for (let turn = 0; turn < 50; turn++) await new Promise((resolve) => setImmediate(resolve));
        if (ended.length === 0) await vi.advanceTimersToNextTimerAsync();
    }
    return ended[0];
}

beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

const clients: [string, { retryPolicy?: RetryPolicy }][] = [
    ["without a retry policy", {}],
    ["with a retry policy", { retryPolicy: { maxRetries: 2, retryableMethods: ["GET", "PUT"] } }],
];

describe.each(clients)("the limit of one attempt, %s", (_, options) => {
    const minute = { timeoutInSeconds: 60 };
    const longer: [string, { timeoutInSeconds?: number }, { timeoutInSeconds?: number }][] = [["client", minute, {}], ["call", {}, minute]];

    it.each(longer)("is longer than 30 s for a write when the %s asks for it", async (_where, ofClient, ofCall) => {
        const { fetch, cuts } = server(40_000);
        const client = createClockifyClient({ apiKey: "k", fetch, ...options, ...ofClient });
        expect(await end(client.tags.create(create, ofCall))).toEqual({ value: tag });
        expect(fetch).toHaveBeenCalledOnce();
        expect(cuts).toEqual([]);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("is longer than 30 s for a write through client.fetch", async () => {
        const { fetch, cuts } = server(40_000);
        const client = createClockifyClient({ apiKey: "k", fetch, ...options, ...minute });
        const sent = client.fetch(`workspaces/${workspaceId}/tags`, { method: "POST", body: JSON.stringify(create.body) });
        expect(await end(sent)).toMatchObject({ value: { status: 200 } });
        expect(fetch).toHaveBeenCalledOnce();
        expect(cuts).toEqual([]);
    });

    const limits: [string, { timeoutInSeconds?: number }, number][] = [["5 s", { timeoutInSeconds: 5 }, 5_000], ["60 s", minute, 60_000], ["no limit", {}, 30_000]];

    it.each(limits)("ends a write as a timeout of the client, with %s asked for", async (_asked, limit, cut) => {
        const { fetch, cuts } = server(NEVER);
        const client = createClockifyClient({ apiKey: "k", fetch, ...options, ...limit });
        expect(await end(client.tags.create(create))).toEqual({ error: expect.any(ClockifyApiTimeoutError) });
        expect(cuts).toEqual([cut]);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("is 180 s for each attempt of a report, which is a read by POST", async () => {
        const { fetch, cuts } = server(NEVER);
        const client = createClockifyClient({ apiKey: "k", fetch, ...options });
        const report = client.reports.detailed({ workspaceId, body: {} } as ClockifyApi.DetailedReportsRequest);
        expect(await end(report)).toEqual({ error: expect.any(ClockifyApiTimeoutError) });
        expect(cuts).toEqual([180_000, 180_000, 180_000]);
    });

    it("does not send an answered write again while a hook takes longer than 30 s", async () => {
        const { fetch } = server(0);
        const client = createClockifyClient({
            apiKey: "k", fetch, ...options, ...minute, retryMutationMethods: true,
            hooks: { afterResponse: () => new Promise<void>((resolve) => { setTimeout(resolve, 40_000); }) },
        });
        expect(await end(client.tags.update({ ...create, tagId: tag.id }))).toEqual({ value: tag });
        expect(fetch).toHaveBeenCalledOnce();
    });
});

describe("the limit of one attempt that timeoutInSeconds does not set", () => {
    it.each([["POST", 30_000], ["GET", 180_000]])("is fixed for a %s through a raw composedFetch", async (method, cut) => {
        const { fetch, cuts } = server(NEVER);
        expect(await end(composedFetch({ fetch })("https://api.clockify.me/api/v1/user", { method }))).toMatchObject({ error: { name: "TimeoutError" } });
        expect(cuts).toEqual([cut]);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("stays when a wrapper sends the request of a client with another signal", async () => {
        const { fetch, cuts } = server(NEVER);
        const composed = composedFetch({ fetch });
        const other = new AbortController();
        const client = new ClockifyApiClient({
            apiKey: "k", timeoutInSeconds: 60, fetch: (input, init) => composed(input, { ...init, signal: other.signal }),
        });
        expect(await end(client.tags.create(create))).toMatchObject({ error: expect.any(Error) });
        expect(cuts).toEqual([30_000]);
    });

    it("is at most 30 s for a write of a plan, also with a longer limit of the client", async () => {
        vi.useRealTimers();
        const timers = vi.spyOn(globalThis, "setTimeout");
        const local = createClockifyEmulator({ rateLimit: false });
        const limits: number[] = [];
        const client = createClockifyClient({
            apiKey: "offline", timeoutInSeconds: 60,
            fetch: (input, init) => {
                if ((init?.method ?? (input as Request).method) !== "POST") return local.fetch(input, init);
                limits.push(Number(timers.mock.lastCall?.[1]));
                return Promise.reject(new TypeError("fetch failed"));
            },
        });
        const ws = client.workspace(local.workspaceId).withContext({ userId: local.userId });
        const plan = await ws.plan([{ action: "clients.create", key: "acme", body: { name: "Acme" } }]);
        await ws.apply(plan, { budget: 1, lag: createClockifyLag({ scale: 0 }) });
        // A settled search finds no record, so the plan sends the create once more. Each send has its own 30 s.
        expect(limits).toHaveLength(2);
        expect(Math.max(...limits)).toBeLessThanOrEqual(30_000);
        expect(Math.min(...limits)).toBeGreaterThan(15_000);
    });
});
