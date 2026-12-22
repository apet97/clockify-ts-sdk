import { beforeEach, expect, it } from "vitest";

import { createClockifyClient, type CreateClockifyClientOptions } from "../create-client.js";
import { runWrite } from "../write-outcome.js";

import { gc } from "./abort-after-gc.helpers.js";

// Node before 22.21, and 23.0 to 24.6, cancels the body of an answer when a clone of it is collected. The answer then
// reads as empty.
const collect = async () => {
    for (let turn = 0; turn < 10; turn += 1) {
        gc();
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
};
const user = { id: "u", name: "n" };
const client = (options: Partial<CreateClockifyClientOptions>) =>
    createClockifyClient({ apiKey: "k", fetch: async () => Response.json(user), ...options } as CreateClockifyClientOptions);
/** What the hooks read from their clones. A hook that throws is only logged. */
let read: unknown[] = [];
beforeEach(() => { read = []; });
const readsAClone = async ({ response }: { response: Response }) => {
    read.push(await response.clone().json());
    await collect();
};

const typedReads: Array<[string, number, Partial<CreateClockifyClientOptions>]> = [
    ["a retry policy read ahead and a hook waits", 0, { retryPolicy: { maxRetries: 1 }, hooks: { afterResponse: collect } }],
    ["a hook reads a clone and waits", 1, { hooks: { afterResponse: readsAClone } }],
    ["a hook reads two clones and waits, with a retry policy", 2, {
        retryPolicy: { maxRetries: 1 },
        hooks: { afterResponse: async (context) => { await readsAClone(context); await readsAClone(context); } },
    }],
    ["a hook reads a clone of its clone and waits", 2, {
        hooks: {
            afterResponse: async ({ response }) => {
                const own = response.clone();
                await readsAClone({ response: own });
                await readsAClone({ response: own });
            },
        },
    }],
];
it.each(typedReads)("a typed read gets the whole answer when %s", async (_, clones, options) => {
    await expect(client(options).users.getCurrentUser()).resolves.toEqual(user);
    expect(read).toEqual(Array.from({ length: clones }, () => user));
});

it("the error of a refused raw write keeps a readable answer", async () => {
    const refusal = { code: 429, message: "Too many requests!" };
    const sdk = client({ fetch: async () => Response.json(refusal, { status: 429 }) });
    const outcome = await runWrite(() => sdk.fetch("/v1/workspaces/w/tags", { method: "POST", body: "{}" }), { rateLimitRetries: 0 });
    await collect();
    const { error } = outcome as { error: { rawResponse: Response } };
    await expect(error.rawResponse.json()).resolves.toEqual(refusal);
});

it("a raw answer is still the answer of the fetch, also a frozen one", async () => {
    for (const fetched of [Response.json(user), Object.freeze(Response.json(user))]) {
        const answer = await client({ fetch: async () => fetched }).fetch("/v1/user");
        expect(answer).toBe(fetched);
        expect(Object.keys(answer)).toEqual([]);
        await expect(answer.json()).resolves.toEqual(user);
    }
});

it("a clone lives as long as its answer, and no longer", async () => {
    const cloneOfAnAnswer = async () => {
        const answer = await client({}).fetch("/v1/user");
        const clone = new WeakRef(answer.clone());
        await collect();
        expect(clone.deref() !== undefined).toBe(true);
        await expect(answer.json()).resolves.toEqual(user);
        return clone;
    };
    const clone = await cloneOfAnAnswer();
    await expect.poll(() => { gc(); return clone.deref() === undefined; }, { timeout: 2_000 }).toBe(true);
});
