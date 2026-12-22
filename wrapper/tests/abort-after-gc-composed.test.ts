import { expect, it } from "vitest";

import { composedFetch } from "../composed-fetch.js";
import { createClockifyClient, type CreateClockifyClientOptions } from "../create-client.js";

import { build, clientNames, clients, environment, expectCancelled, gc, open, reads, requests, signals } from "./abort-after-gc.helpers.js";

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

it.each<[string, (response: Response) => void]>([
    ["dropped unread", () => undefined],
    ["cancelled", (response) => { void response.body!.cancel().catch(() => undefined); }],
])("a response %s closes its connection, also when a hook left a clone of it unread", async (_, end) => {
    const client = build("default options", { hooks: { afterResponse: ({ response }) => { response.clone(); } } });
    const before = requests;
    await client.fetch("/v1/user").then(end);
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
