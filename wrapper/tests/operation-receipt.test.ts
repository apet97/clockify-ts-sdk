import { describe, expect, it } from "vitest";

import { createClockifyClient } from "../create-client.js";
import { classifyWriteOutcome, RateLimitError } from "../errors.js";
import { entityId, toOperationErrorReceipt, toOperationReceipt } from "../operation-receipt.js";
import type { RawResponse } from "../src/core/index.js";
import type { ResponseAwarePromise } from "../with-response.js";

function responsePromise<T>(
    data: T,
    init?: { status?: number; headers?: Record<string, string> },
): ResponseAwarePromise<T> {
    const rawResponse = new Response(JSON.stringify(data), {
        status: init?.status ?? 200,
        ...(init?.headers !== undefined ? { headers: init.headers } : {}),
    }) as unknown as RawResponse;
    const promise = Object.assign(Promise.resolve(data), {
        withRawResponse: async () => ({ data, rawResponse }),
    });
    return promise as ResponseAwarePromise<T>;
}

describe("operation-receipt", () => {
    it("turns a raw-response promise into a structured receipt", async () => {
        const receipt = await toOperationReceipt(
            responsePromise(
                { id: "tag-1" },
                {
                    status: 201,
                    headers: {
                        "x-request-id": "req-123",
                        "x-ratelimit-limit": "100",
                        "x-ratelimit-remaining": "99",
                    },
                },
            ),
            {
                action: "tag.create",
                changed: true,
                warnings: ["sandbox-only"],
                next: ["Store the returned id for cleanup."],
            },
        );

        expect(receipt).toMatchObject({
            ok: true,
            action: "tag.create",
            data: { id: "tag-1" },
            status: 201,
            requestId: "req-123",
            changed: true,
            warnings: ["sandbox-only"],
            next: ["Store the returned id for cleanup."],
        });
        expect(receipt.rateLimit?.limit).toBe(100);
        expect(receipt.rateLimit?.remaining).toBe(99);
    });

    it.each([{}, { id: " " }, { id: 7 }])("rejects an unusable create receipt before checking changes (%j)", async (data) => {
        const client = createClockifyClient({ apiKey: "k", fetch: async () => Response.json(data, { status: 201 }) });
        const promise = client.tags.create({ name: "tag", workspaceId: "w" });
        const error: unknown = await toOperationReceipt(promise, { action: "tags.create" }).catch((cause: unknown) => cause);
        expect(error).toMatchObject({ statusCode: 201, rawResponse: { status: 201 } });
        expect(toOperationErrorReceipt("tags.create", error, [], { write: true })).toMatchObject({
            ok: false, replaySafe: false, retryable: false,
        });
    });

    it("checks a caller-declared create and leaves other responses alone", async () => {
        const promise = responsePromise({}, { status: 201 });
        await expect(toOperationReceipt(promise, { action: "custom", expectsId: true })).rejects.toThrow(/no ID/);
        await expect(toOperationReceipt(promise, { action: "custom" })).resolves.toMatchObject({ ok: true });
    });

    it("supports changed as a function of the raw response", async () => {
        const receipt = await toOperationReceipt(responsePromise({ reused: true }), {
            action: "work-package.ensure",
            changed: (result) => result.status >= 200 && result.status < 300 && !result.data.reused,
        });

        expect(receipt.changed).toBe(false);
        expect(receipt.rateLimit).toBeUndefined();
    });

    it("classifies SDK errors into recovery-oriented receipts", () => {
        const receipt = toOperationErrorReceipt(
            "tag.create",
            new RateLimitError({ statusCode: 429, message: "Too many requests" }),
        );

        expect(receipt.ok).toBe(false);
        expect(receipt.action).toBe("tag.create");
        expect(receipt.code).toBe("rate_limited");
        expect(receipt.status).toBe(429);
        expect(receipt.retryable).toBe(true);
        expect(receipt.recovery.length).toBeGreaterThan(0);
    });

    it("falls back for non-SDK errors and keeps caller recovery", () => {
        const receipt = toOperationErrorReceipt("tags.list", new Error("network down"), [
            "Check CLOCKIFY_API_KEY and network connectivity.",
        ]);

        expect(receipt.code).toBe("unknown");
        expect(receipt.message).toBe("network down");
        expect(receipt.retryable).toBe(false);
        expect(receipt.recovery).toEqual(["Check CLOCKIFY_API_KEY and network connectivity."]);
    });
});

describe("entityId", () => {
    it("returns a string id and nothing else", () => {
        expect(entityId({ id: "abc" })).toBe("abc");
        expect(entityId({ id: 42 })).toBeUndefined();
        expect(entityId({})).toBeUndefined();
        expect(entityId(null)).toBeUndefined();
        expect(entityId("abc")).toBeUndefined();
    });
});

describe("toOperationErrorReceipt for a write", () => {
    const READ_BACK = /read back .* by marker.*do not send it again/i;

    async function createTag(reply: () => Response): Promise<{ posts: number; error: unknown }> {
        let posts = 0;
        const client = createClockifyClient({
            apiKey: crypto.randomUUID(),
            fetch: async () => {
                posts++;
                return reply();
            },
        });
        const error = await client.tags
            .create({ workspaceId: crypto.randomUUID(), name: "example" })
            .then(() => undefined, (cause: unknown) => cause);
        return { posts, error };
    }

    it("sends one POST when the caller follows replaySafe after a lost response", async () => {
        const lost = () => {
            throw new TypeError("response lost");
        };
        const { posts, error } = await createTag(lost);
        const receipt = toOperationErrorReceipt("tags.create", error, [], { write: true });
        const repeat = receipt.replaySafe ? (await createTag(lost)).posts : 0;

        expect(posts + repeat).toBe(1);
        expect(receipt).toMatchObject({ retryable: false, replaySafe: false });
        expect(receipt.recovery).toEqual([expect.stringMatching(READ_BACK)]);
    });

    it.each([
        ["a refused write (400)", 400, false],
        ["a proxy refusal (429)", 429, false],
        ["an ambiguous 503", 503, false],
        ["an unreadable success", 201, false],
    ] as const)("derives replaySafe from classifyWriteOutcome for %s", async (_label, status, safe) => {
        const { error } = await createTag(() => status === 201
            ? new Response(new ReadableStream({ start: (c) => c.error(new TypeError("cut")) }), { status })
            : Response.json({ message: "refused" }, { status }));
        const receipt = toOperationErrorReceipt("tags.create", error, [], { write: true });

        expect(receipt.replaySafe).toBe(safe);
        expect(receipt.replaySafe).toBe(classifyWriteOutcome(error) === "definitely-failed");
        expect(READ_BACK.test(receipt.recovery.join(" "))).toBe(!safe);
    });

    it.each(["Too many requests!", "Too many requests"])("never permits replay after Clockify's 429 (%s)", async (message) => {
        const { error } = await createTag(() => Response.json({ message }, { status: 429 }));
        const receipt = toOperationErrorReceipt("tags.create", error, [], { write: true });

        expect(receipt).toMatchObject({ status: 429, retryable: false, replaySafe: false });
        expect(receipt.recovery).toEqual([expect.stringMatching(READ_BACK)]);
    });

    it("keeps the caller's recovery lines behind the read-back instruction", () => {
        const receipt = toOperationErrorReceipt("tags.create", new Error("lost"), ["Look for the tag by name."], { write: true });

        expect(receipt.recovery).toEqual([expect.stringMatching(READ_BACK), "Look for the tag by name."]);
    });

    it("leaves a receipt without the write context unchanged", () => {
        const receipt = toOperationErrorReceipt("tags.list", new TypeError("lost"));

        expect(receipt).not.toHaveProperty("replaySafe");
        expect(receipt.recovery).toEqual(["Inspect the error and retry only when the operation is idempotent."]);
    });
});
