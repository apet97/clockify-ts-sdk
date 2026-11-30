/**
 * Retry soundness across BOTH retry layers of a real `createClockifyClient`:
 * the generated loop (`executeRequest`, emitted by
 * scripts/sdk-codegen/emitter.mjs) and composed-fetch's `runWithRetries`.
 *
 * - F1 (formal/sdk SdkRequestLifecycle `BlockedRedirectIsTerminal`): a blocked
 *   redirect is a security stop. It is never re-sent -- not by the generated
 *   loop's transport-retry branch, and not when the per-attempt timeout fires
 *   while composed-fetch is still awaiting an `onError` hook for the 3xx.
 * - F2 (`WriteOutcomeSound`): an opted-in PUT/DELETE whose earlier attempt had
 *   an ambiguous outcome (5xx / transport failure after dispatch) is never
 *   classified "definitely-failed", even when the final attempt got a 4xx.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { ClockifyApiError, classifyWriteOutcome, createClockifyClient, mapAddonTokenRestriction, promoteApiError } from "../index.js";

const WORKSPACE = "000000000000000000000001";
const TAG = "000000000000000000000002";

function json(status: number, body: unknown = {}): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
    });
}

function redirect(status = 302): Response {
    return new Response(null, { status, headers: { Location: "https://evil.example/steal" } });
}

/** A fetch that answers each dispatch with the next scripted reply. */
function scripted(...replies: Array<Response | Error>) {
    const fetchImpl = vi.fn(async (_input: Parameters<typeof fetch>[0], _init?: RequestInit) => {
        const reply = replies.shift();
        if (reply === undefined) throw new Error("unexpected extra dispatch");
        if (reply instanceof Error) throw reply;
        return reply;
    });
    return fetchImpl;
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
    return await promise.then(
        () => {
            throw new Error("expected a rejection");
        },
        (reason: unknown) => reason,
    );
}

afterEach(() => {
    vi.useRealTimers();
});

describe("F1: a blocked redirect is terminal in the generated retry loop", () => {
    it("dispatches a GET answered 302 exactly once and throws RedirectNotAllowedError unwrapped", async () => {
        vi.useFakeTimers();
        const fetchImpl = scripted(redirect(302), json(200), json(200));
        const client = createClockifyClient({ apiKey: "k", fetch: fetchImpl as typeof fetch });

        const settled = rejection(client.tags.get({ workspaceId: WORKSPACE, tagId: TAG }));
        await vi.runAllTimersAsync();
        const error = await settled;

        expect(fetchImpl).toHaveBeenCalledTimes(1);
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).name).toBe("RedirectNotAllowedError");
        expect((error as { status?: number }).status).toBe(302);
    });

    it("never re-sends an opted-in DELETE answered with a 3xx", async () => {
        vi.useFakeTimers();
        const fetchImpl = scripted(redirect(307), new Response(null, { status: 204 }), new Response(null, { status: 204 }));
        const client = createClockifyClient({ apiKey: "k", fetch: fetchImpl as typeof fetch });

        const settled = rejection(
            client.tags.delete(
                { workspaceId: WORKSPACE, tagId: TAG },
                { retryMutationMethods: true },
            ),
        );
        await vi.runAllTimersAsync();
        const error = await settled;

        expect(fetchImpl).toHaveBeenCalledTimes(1);
        expect((error as Error).name).toBe("RedirectNotAllowedError");
    });

    it("does not retry the passthrough fetch on a blocked redirect either", async () => {
        vi.useFakeTimers();
        const fetchImpl = scripted(redirect(301), json(200), json(200));
        const client = createClockifyClient({ apiKey: "k", fetch: fetchImpl as typeof fetch });

        const settled = rejection(client.fetch(`workspaces/${WORKSPACE}/tags`));
        await vi.runAllTimersAsync();
        const error = await settled;

        expect(fetchImpl).toHaveBeenCalledTimes(1);
        expect((error as Error).name).toBe("RedirectNotAllowedError");
    });

    it.each([
        ["single-shot composed path", {}],
        ["composed retry path", { retryPolicy: { maxRetries: 1 }, maxRetries: 1 }],
    ])(
        "does not re-send when timeoutInSeconds fires while an async onError hook runs after the 3xx (%s)",
        async (_label, extra) => {
            // fix-F1-residual: the 302 is seen, composed-fetch awaits the
            // onError hook, and the per-attempt timeout wins meanwhile. The
            // generated loop must still treat the attempt as a blocked redirect.
            vi.useFakeTimers();
            const fetchImpl = scripted(redirect(302), json(200), json(200));
            const onError = vi.fn(
                () => new Promise<void>((resolve) => setTimeout(resolve, 5_000)),
            );
            const client = createClockifyClient({
                apiKey: "k",
                fetch: fetchImpl as typeof fetch,
                hooks: { onError },
                ...extra,
            });

            const settled = rejection(
                client.tags.get(
                    { workspaceId: WORKSPACE, tagId: TAG },
                    { timeoutInSeconds: 1, maxRetries: 2 },
                ),
            );
            await vi.runAllTimersAsync();
            const error = await settled;

            expect(onError).toHaveBeenCalled();
            expect(fetchImpl).toHaveBeenCalledTimes(1);
            expect((error as Error).name).toBe("RedirectNotAllowedError");
        },
    );
});

describe("F2: classifyWriteOutcome remembers an ambiguous earlier attempt", () => {
    it("generated loop: DELETE 502 then 404 with retryMutationMethods is possibly-committed", async () => {
        vi.useFakeTimers();
        const fetchImpl = scripted(json(502), json(404, { message: "Tag not found", code: 404 }));
        const client = createClockifyClient({ apiKey: "k", fetch: fetchImpl as typeof fetch });

        const settled = rejection(
            client.tags.delete(
                { workspaceId: WORKSPACE, tagId: TAG },
                { retryMutationMethods: true },
            ),
        );
        await vi.runAllTimersAsync();
        const error = await settled;

        expect(fetchImpl).toHaveBeenCalledTimes(2);
        expect((error as { statusCode?: number }).statusCode).toBe(404);
        expect(classifyWriteOutcome(error)).toBe("possibly-committed");
        // Promotion to a typed subclass keeps the memory.
        expect(classifyWriteOutcome(promoteApiError(error))).toBe("possibly-committed");
    });

    it("generated loop: a network failure after dispatch, then 404, is possibly-committed", async () => {
        vi.useFakeTimers();
        const fetchImpl = scripted(
            new TypeError("fetch failed: connection reset"),
            json(404, { message: "Tag not found", code: 404 }),
        );
        const client = createClockifyClient({ apiKey: "k", fetch: fetchImpl as typeof fetch });

        const settled = rejection(
            client.tags.delete(
                { workspaceId: WORKSPACE, tagId: TAG },
                { retryMutationMethods: true },
            ),
        );
        await vi.runAllTimersAsync();
        const error = await settled;

        expect(fetchImpl).toHaveBeenCalledTimes(2);
        expect(classifyWriteOutcome(error)).toBe("possibly-committed");
    });

    it("composed retry layer: DELETE 502 then 404 via retryPolicy.retryableMethods is possibly-committed", async () => {
        vi.useFakeTimers();
        const fetchImpl = scripted(json(502), json(404, { message: "Tag not found", code: 404 }));
        const client = createClockifyClient({
            apiKey: "k",
            fetch: fetchImpl as typeof fetch,
            retryPolicy: { maxRetries: 1, retryableMethods: ["GET", "DELETE"] },
        });

        const settled = rejection(client.tags.delete({ workspaceId: WORKSPACE, tagId: TAG }));
        await vi.runAllTimersAsync();
        const error = await settled;

        expect(fetchImpl).toHaveBeenCalledTimes(2);
        expect((error as { statusCode?: number }).statusCode).toBe(404);
        expect(classifyWriteOutcome(error)).toBe("possibly-committed");
    });

    it("composed retry layer: a network failure then 404 is possibly-committed", async () => {
        vi.useFakeTimers();
        const fetchImpl = scripted(
            new TypeError("fetch failed: socket hang up"),
            json(404, { message: "Tag not found", code: 404 }),
        );
        const client = createClockifyClient({
            apiKey: "k",
            fetch: fetchImpl as typeof fetch,
            retryPolicy: { maxRetries: 1, retryableMethods: ["GET", "DELETE"] },
        });

        const settled = rejection(client.tags.delete({ workspaceId: WORKSPACE, tagId: TAG }));
        await vi.runAllTimersAsync();
        const error = await settled;

        expect(fetchImpl).toHaveBeenCalledTimes(2);
        expect(classifyWriteOutcome(error)).toBe("possibly-committed");
    });

    it("keeps a single-attempt 404 definitely-failed", async () => {
        const fetchImpl = scripted(json(404, { message: "Tag not found", code: 404 }));
        const client = createClockifyClient({ apiKey: "k", fetch: fetchImpl as typeof fetch });

        const error = await rejection(
            client.tags.delete({ workspaceId: WORKSPACE, tagId: TAG }, { retryMutationMethods: true }),
        );

        expect(fetchImpl).toHaveBeenCalledTimes(1);
        expect(classifyWriteOutcome(error)).toBe("definitely-failed");
    });

    it("keeps a GET retried 502 then 404 definitely-failed (reads are not writes)", async () => {
        vi.useFakeTimers();
        const fetchImpl = scripted(json(502), json(404, { message: "Tag not found", code: 404 }));
        const client = createClockifyClient({ apiKey: "k", fetch: fetchImpl as typeof fetch });

        const settled = rejection(client.tags.get({ workspaceId: WORKSPACE, tagId: TAG }));
        await vi.runAllTimersAsync();
        const error = await settled;

        expect(fetchImpl).toHaveBeenCalledTimes(2);
        expect(classifyWriteOutcome(error)).toBe("definitely-failed");
    });
});

it.each([false, true])("preserves the DELETE outcome through add-on mapping (retry %s)", async (retry) => {
    vi.useFakeTimers();
    const denied = json(401, { message: "API is not accessible for add-ons" });
    const fetchImpl = retry ? scripted(json(503), denied) : scripted(denied);
    const client = createClockifyClient({ addonToken: crypto.randomUUID(), fetch: fetchImpl });
    const settled = rejection(client.tags.delete({ workspaceId: WORKSPACE, tagId: TAG }, { retryMutationMethods: true }));
    await vi.runAllTimersAsync();
    const mapped = mapAddonTokenRestriction(await settled, { authScheme: "addonToken" });
    expect(mapped).toMatchObject({ name: "AddonTokenRestrictionError", statusCode: 401 });
    expect(fetchImpl).toHaveBeenCalledTimes(retry ? 2 : 1);
    expect(classifyWriteOutcome(mapped)).toBe(retry ? "possibly-committed" : "definitely-failed");
});

it("classifies an error built from a retried raw DELETE response", async () => {
    const fetch = scripted(new Response(null, { status: 502, headers: { "Retry-After": "0" } }), json(404));
    const client = createClockifyClient({ apiKey: crypto.randomUUID(), fetch, retryMutationMethods: true });
    const response = await client.fetch("/example", { method: "DELETE" });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(classifyWriteOutcome(new ClockifyApiError({ statusCode: response.status, rawResponse: response })))
        .toBe("possibly-committed");
});
