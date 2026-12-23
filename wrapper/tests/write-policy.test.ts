import { describe, expect, it, vi } from "vitest";

import { createClockifyClient } from "../create-client.js";
import { classifyWriteOutcome } from "../errors.js";
import { callOperation, operations, type OperationName } from "../operations.js";
import { ClockifyApiError } from "../src/errors/index.js";
import type { WriteRequest } from "../write-guard.js";
import { runWrite } from "../write-outcome.js";

import { inputFor } from "./operation-samples.js";

/** A client whose write policy and transport record what reaches them. */
function spied(policy: (write: WriteRequest) => void | Promise<void> = () => undefined, options: { maxRetries?: number; retryMutationMethods?: boolean } = {}) {
    const seen: WriteRequest[] = [];
    const sent: string[] = [];
    const answers: Response[] = [];
    const client = createClockifyClient({
        apiKey: "k",
        maxRetries: 0,
        ...options,
        writePolicy: async (write) => {
            seen.push(write);
            await policy(write);
        },
        fetch: async (input, init) => {
            const request = new Request(input, init);
            sent.push(`${request.method} ${new URL(request.url).pathname}`);
            return answers.shift() ?? Response.json({});
        },
    });
    return { client, seen, sent, answers };
}

const all = [...operations().values()];

describe("the write-policy stage", () => {
    it("has writes and reads to cover", () => {
        expect(all.filter(({ effect }) => effect !== "read").length).toBeGreaterThan(100);
        expect(all.filter(({ effect }) => effect === "read").length).toBeGreaterThan(50);
    });

    it.each(all.filter(({ effect }) => effect !== "read").map((operation) => [operation.name, operation] as const))(
        "passes the write %s to the policy with its operation id, once, before it is sent", async (name, operation) => {
            const { client, seen, sent } = spied((write) => {
                expect(sent).toEqual([]);
                expect(write.kind).toBe("operation");
            });
            await callOperation(client, name as OperationName, inputFor(operation, false));
            expect(seen.map((write) => write.kind === "operation" && write.operationId)).toEqual([operation.operationId]);
            expect(sent).toHaveLength(1);
        });

    it.each(all.filter(({ effect }) => effect === "read").map((operation) => [operation.name, operation] as const))(
        "does not pass the read %s to the policy", async (name, operation) => {
            const { client, seen, sent } = spied();
            await callOperation(client, name as OperationName, inputFor(operation, false));
            expect(seen).toEqual([]);
            expect(sent).toHaveLength(1);
        });

    it("gives the policy the path IDs, the query and the body of a client call", async () => {
        const { client, seen } = spied();
        await client.approvals.submitWithType({ workspaceId: "w1", approvalRequestId: "a1", approvalType: "TIMESHEET", body: { period: "WEEKLY" } } as never);
        expect(seen).toEqual([{
            kind: "operation", operationId: operations().get("approvals.submitWithType")!.operationId,
            pathParams: { workspaceId: "w1", approvalRequestId: "a1" }, queryParams: expect.any(Object) as unknown, body: expect.any(Object) as unknown,
        }]);
    });

    it("passes a raw write to the policy with its method, its path below the base URL, its query and its body", async () => {
        const { client, seen, sent } = spied();
        await client.fetch("/workspaces/w1/tags?a=1&b=2&b=3", { method: "post", body: '{"name":"x"}' }, { queryParams: { c: "4" } });
        expect(seen).toEqual([{ kind: "raw", method: "POST", path: "/workspaces/w1/tags", queryParams: { a: "1", b: ["2", "3"], c: "4" }, body: '{"name":"x"}' }]);
        expect(sent).toEqual(["POST /api/v1/workspaces/w1/tags"]);
    });

    it("does not pass a raw read to the policy", async () => {
        const { client, seen, sent } = spied();
        await client.fetch("/workspaces/w1/tags");
        expect(seen).toEqual([]);
        expect(sent).toHaveLength(1);
    });

    it.each([
        ["a client call", (client: ReturnType<typeof spied>["client"]) => client.tags.create({ workspaceId: "w1", name: "x" })],
        ["a raw write", (client: ReturnType<typeof spied>["client"]) => client.fetch("/workspaces/w1/tags", { method: "POST", body: "{}" })],
    ])("refuses %s with the error the policy throws, and sends nothing", async (_name, write) => {
        const refusal = new Error("refused by the policy");
        const { client, sent } = spied(() => { throw refusal; });
        await expect(write(client)).rejects.toBe(refusal);
        expect(sent).toEqual([]);
        // A refused write never left the SDK.
        expect(classifyWriteOutcome(refusal)).toBe("definitely-failed");
    });

    it("makes a write refused when the policy passes on the error reply to its own read", async () => {
        const reply = new ClockifyApiError({ statusCode: 503, body: { message: "Service unavailable." } });
        const { client, sent } = spied(() => { throw reply; });
        const outcome = await runWrite(() => client.tags.create({ workspaceId: "w1", name: "x" }));
        expect(outcome).toMatchObject({ status: "refused", reason: { kind: "not-sent" }, statusCode: 0 });
        expect(sent).toEqual([]);
    });

    it.each([
        ["the refusal comes first", true],
        ["the sent call fails first", false],
    ])("does not call a sent write unsent when its abort reason is also a policy's refusal (%s)", async (_name, refusedFirst) => {
        // One object, owned by the caller: the policy of one call throws it, and it aborts another call that was sent.
        const shared = new Error("stop everything");
        const refuse = async () => {
            const { client, sent } = spied(() => { throw shared; });
            await expect(client.tags.create({ workspaceId: "w1", name: "x" })).rejects.toBe(shared);
            expect(sent).toEqual([]);
        };
        if (refusedFirst) await refuse();
        const controller = new AbortController();
        const sent: string[] = [];
        const client = createClockifyClient({
            apiKey: "k",
            maxRetries: 0,
            fetch: (input, init) => new Promise<Response>((_resolve, reject) => {
                const request = new Request(input, init);
                sent.push(request.method);
                request.signal.addEventListener("abort", () => reject(request.signal.reason as Error));
                controller.abort(shared);
            }),
        });
        await expect(client.tags.create({ workspaceId: "w1", name: "x" }, { abortSignal: controller.signal })).rejects.toBe(shared);
        expect(sent).toEqual(["POST"]);
        if (!refusedFirst) await refuse();
        expect(classifyWriteOutcome(shared)).not.toBe("definitely-failed");
    });

    it("does not call a sent write unsent when a policy's refusal aborts the pause before its repeat", async () => {
        const shared = new Error("stop everything");
        const refusing = spied(() => { throw shared; });
        await expect(refusing.client.tags.create({ workspaceId: "w1", name: "x" })).rejects.toBe(shared);
        expect(classifyWriteOutcome(shared)).toBe("definitely-failed");
        vi.useFakeTimers();
        try {
            const { client, sent, answers } = spied(undefined, { maxRetries: 1, retryMutationMethods: true });
            answers.push(new Response(null, { status: 503 }));
            const controller = new AbortController();
            const updated = client.tags.update({ workspaceId: "w1", tagId: "t1", name: "x" }, { abortSignal: controller.signal });
            const rejected = expect(updated).rejects.toBe(shared);
            await vi.advanceTimersByTimeAsync(1);
            expect(sent).toHaveLength(1);
            controller.abort(shared);
            await rejected;
            expect(sent).toHaveLength(1);
            expect(classifyWriteOutcome(shared)).toBe("possibly-committed");
        } finally {
            vi.useRealTimers();
        }
    });

    it.each([
        ["a client call", (client: ReturnType<typeof spied>["client"], abortSignal: AbortSignal) =>
            client.tags.create({ workspaceId: "w1", name: "x" }, { abortSignal })],
        ["a raw write", (client: ReturnType<typeof spied>["client"], signal: AbortSignal) =>
            client.fetch("/workspaces/w1/tags", { method: "POST", body: "{}", signal })],
    ])("ends %s as soon as its signal aborts, while the policy still reads", async (_name, write) => {
        let finish = () => {};
        const { client, sent } = spied(() => new Promise<void>((resolve) => { finish = resolve; }));
        const controller = new AbortController();
        const reason = new Error("deadline of the whole operation");
        let ended: unknown;
        const call = Promise.resolve(write(client, controller.signal)).catch((error: unknown) => { ended = error; });
        await new Promise((resolve) => setTimeout(resolve));
        controller.abort(reason);
        await new Promise((resolve) => setTimeout(resolve));
        expect(ended).toBe(reason);
        finish();
        await call;
        await new Promise((resolve) => setTimeout(resolve));
        expect(sent).toEqual([]);
        // The reason belongs to the caller and can also abort a call that was sent.
        expect(classifyWriteOutcome(reason)).not.toBe("definitely-failed");
    });

    it("runs after the call's own path check, so a call the client refuses never reaches the policy", async () => {
        const { client, seen, sent } = spied();
        await expect(client.tags.delete({ workspaceId: "w1", tagId: "" })).rejects.toBeInstanceOf(TypeError);
        expect(seen).toEqual([]);
        expect(sent).toEqual([]);
    });

    it("does not run again when the SDK repeats the request", async () => {
        vi.useFakeTimers();
        try {
            const { client, seen, sent, answers } = spied(undefined, { maxRetries: 1, retryMutationMethods: true });
            answers.push(new Response(null, { status: 503 }));
            // Repeating a tag update is recorded as harmless for an API key, so the SDK sends it again.
            const updated = client.tags.update({ workspaceId: "w1", tagId: "t1", name: "x" });
            await vi.runAllTimersAsync();
            await updated;
            expect(sent).toHaveLength(2);
            expect(seen).toHaveLength(1);
        } finally {
            vi.useRealTimers();
        }
    });
});
