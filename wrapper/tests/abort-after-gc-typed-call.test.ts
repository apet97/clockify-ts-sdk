import { it } from "vitest";

import { build, clientNames, environment, expectCancelled, phases, signals } from "./abort-after-gc.helpers.js";

const typedCalls = Object.keys(signals).flatMap((signal) =>
    clientNames.flatMap((client) => phases.map((phase) => [signal, phase, client] as const)));

it.each(typedCalls)("%s closes a typed call's connection while it waits for its %s, after a collection, with %s", async (signal, phase, options) => {
    const client = build(options, phase === "headers" ? { environment: `${environment}/v1/silent` } : {});
    await expectCancelled(signal, phase, async (abortSignal) => client.users.getCurrentUser({}, { abortSignal }));
}, 10_000);
