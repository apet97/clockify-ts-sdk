import { it } from "vitest";

import { build, clientNames, environment, expectCancelled, phases, signals } from "./abort-after-gc.helpers.js";

const requestInputs = Object.keys(signals).flatMap((signal) =>
    clientNames.flatMap((client) =>
        ["as given", "retargeted"].flatMap((target) =>
            phases.map((phase) => [signal, target, phase, client] as const))));

it.each(requestInputs)("%s on a Request %s cancels a wait for its %s after a collection, with %s", async (signal, target, phase, options) => {
    const client = build(options);
    await expectCancelled(signal, phase, async (abort) => {
        const response = await client.fetch(
            new Request(`${environment}/v1/${phase === "headers" ? "silent" : "user"}`, {
                redirect: "manual",
                signal: abort,
            }),
            undefined,
            target === "retargeted" ? { queryParams: { page: 1 } } : undefined,
        );
        return response.text();
    });
}, 10_000);
