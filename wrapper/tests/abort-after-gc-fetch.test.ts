import { it } from "vitest";

import { createClockifyClient } from "../create-client.js";

import { build, clientNames, environment, expectCancelled, reads, signals } from "./abort-after-gc.helpers.js";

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
