import { inspect } from "node:util";

import { describe, expect, it } from "vitest";

import { createClockifyClient } from "../create-client.js";
import {
    AddonTokenRestrictionError,
    classifyClockifyError,
    classifyWriteOutcome,
    ClockifyAbortError,
    ClockifyConnectionError,
    mapAddonTokenRestriction,
    promoteApiError,
} from "../errors.js";
import { ClockifyApiTimeoutError } from "../src/errors/index.js";

const WORKSPACE = "SUBMITTED-workspace";
const refused = Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("connect"), { code: "ECONNREFUSED" }) });
const never: typeof fetch = (input) => new Promise((_resolve, reject) => {
    const { signal } = input as Request;
    signal.addEventListener("abort", () => reject(signal.reason as Error));
});

async function failed(fetch: typeof globalThis.fetch): Promise<unknown> {
    const client = createClockifyClient({ apiKey: "k", fetch, maxRetries: 0, timeoutInSeconds: 0.02 });
    return client.tags.update({ workspaceId: WORKSPACE, tagId: "SUBMITTED-tag", name: "SUBMITTED-name" }).then(
        () => { throw new Error("expected a rejection"); },
        (error: unknown) => error,
    );
}

describe("a failed call names its method and path template", () => {
    it.each([
        ["an HTTP error", async () => Response.json({ message: "no", code: 501 }, { status: 400 }), "invalid_request", "possibly-committed"],
        ["a timeout", never, "connection_error", "possibly-committed"],
        ["a refused connection", () => Promise.reject(refused), "connection_error", "definitely-failed"],
        ["an answer that is not JSON", async () => new Response("<html>"), "error", "possibly-committed"],
    ] as const)("%s", async (_label, fetch, code, outcome) => {
        const error = await failed(fetch as typeof globalThis.fetch);

        expect(error).toMatchObject({ request: { method: "PUT", path: "/workspaces/{workspaceId}/tags/{tagId}" } });
        expect(inspect(error)).toContain("/workspaces/{workspaceId}/tags/{tagId}");
        expect(JSON.stringify((error as { request: unknown }).request)).not.toContain("SUBMITTED");
        expect(classifyClockifyError(error)?.code).toBe(code);
        expect(classifyWriteOutcome(error)).toBe(outcome);
    });

    it("keeps the name through promotion and the add-on restriction", async () => {
        const request = { method: "PUT", path: "/workspaces/{workspaceId}/tags/{tagId}" };
        const aborted = promoteApiError(await failed(() => Promise.reject(new DOMException("gone", "AbortError"))));
        expect(aborted).toBeInstanceOf(ClockifyAbortError);
        expect(aborted).toMatchObject({ request });

        const restricted = mapAddonTokenRestriction(
            await failed(async () => Response.json({ message: "API is not accessible" }, { status: 401 })),
            { authScheme: "addonToken" },
        );
        expect(restricted).toBeInstanceOf(AddonTokenRestrictionError);
        expect(restricted).toMatchObject({ request });
    });

    it("adds no field to an error that no call made", () => {
        expect(Object.keys(new ClockifyConnectionError({}))).not.toContain("request");
        expect(Object.keys(new ClockifyApiTimeoutError("late"))).not.toContain("request");
    });
});
