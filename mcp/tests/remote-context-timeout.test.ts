import { describe, expect, it, vi } from "vitest";

import { createContext, type Context } from "../src/client.js";
import { withIngressRequestId } from "../src/http-context.js";
import { createPostgresContextResolver } from "../src/remote/context.js";
import { PostgresCredentialStore } from "../src/remote/credentials.js";
import { AesGcmKeyring } from "../src/remote/crypto.js";

import { authenticated, key, upstream } from "./http-api-key-admission.helpers.js";

const ISSUER = "https://issuer.example/";
const WORKSPACE_ID = "000000000000000000000001";

/** The context of one request, with the API key of the caller. */
async function apiKeyContext(timeoutInSeconds?: number): Promise<Context> {
    const auth = await authenticated(key(), timeoutInSeconds === undefined ? {} : { timeoutInSeconds });
    return await auth.resolveContext(withIngressRequestId(auth.info, "limit"));
}

/** The context of one request, with the stored credential of an OAuth caller. */
async function oauthContext(clockifyTimeoutSeconds?: number): Promise<Context> {
    vi.spyOn(PostgresCredentialStore.prototype, "load").mockResolvedValue({
        principalId: "principal-id", credentialId: "credential-id", credentialRevision: 1n,
        workspaceId: WORKSPACE_ID, apiKey: "fixture-api-key", region: "global", maxGrant: "read",
    });
    const unused = async (): Promise<never> => { throw new Error("unexpected database use"); };
    const resolve = createPostgresContextResolver({
        pool: { query: unused, connect: unused, end: async () => undefined },
        keyring: AesGcmKeyring.fromDocument({ version: 1, activeKeyId: "test", keys: { test: Buffer.alloc(32, 7).toString("base64") } }),
        issuer: ISSUER, fetch: (input, init) => globalThis.fetch(input, init),
        ...(clockifyTimeoutSeconds === undefined ? {} : { clockifyTimeoutSeconds }),
    });
    return await resolve(withIngressRequestId({
        token: "verified", clientId: "client-1", scopes: ["clockify:read"], expiresAt: Math.floor(Date.now() / 1_000) + 7_200,
        resource: new URL("https://mcp.example/mcp"), extra: { clockifyPrincipal: { issuer: ISSUER, subject: "principal-subject" } },
    }, "limit"));
}

describe("remote Clockify request deadline", () => {
    it("aborts a stalled SDK fetch at the configured deadline", async () => {
        const observedSignals: AbortSignal[] = [];
        const dispatch = vi.fn<typeof fetch>(async (input, init) => {
            const observedSignal =
                init?.signal ?? (input instanceof Request ? input.signal : undefined);
            if (observedSignal) observedSignals.push(observedSignal);
            return await new Promise<Response>((_resolve, reject) => {
                const fail = (): void => {
                    const reason = observedSignal?.reason;
                    reject(reason instanceof Error ? reason : new Error("request aborted"));
                };
                if (observedSignal?.aborted) fail();
                else observedSignal?.addEventListener("abort", fail, { once: true });
            });
        });
        const context = createContext({
            apiKey: "fixture-key",
            workspaceId: "000000000000000000000000",
            routing: { profile: "global" },
            fetch: dispatch,
            timeoutInSeconds: 0.01,
        });

        await expect(context.client.users.getCurrentUser()).rejects.toThrow();
        expect(dispatch).toHaveBeenCalled();
        expect(observedSignals.length).toBeGreaterThan(0);
        expect(observedSignals.every((signal) => signal.aborted)).toBe(true);
    });

    describe.each([["API-key", apiKeyContext], ["OAuth", oauthContext]])("of a write in %s mode", (_mode, contextOf) => {
        it.each([[undefined, 30_000], [60, 60_000], [5, 5_000]])("with the setting %s", async (setting, cut) => {
            vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
            const cuts: number[] = [];
            upstream.mockImplementation(async (input, init) => {
                const request = new Request(input, init);
                if (request.method === "GET") return Response.json({});
                const started = Date.now();
                return await new Promise<Response>((resolve, reject) => {
                    const answer = setTimeout(() => resolve(Response.json({})), 3_600_000);
                    request.signal.addEventListener("abort", () => {
                        clearTimeout(answer);
                        cuts.push(Date.now() - started);
                        reject(request.signal.reason as Error);
                    }, { once: true });
                });
            });
            const { client } = await contextOf(setting);
            const ended: unknown[] = [];
            client.tags.create({ workspaceId: WORKSPACE_ID, body: { name: "Field work" } })
                .then((value) => ended.push({ value }), (error: unknown) => ended.push({ error }));
            for (let step = 0; step < 100 && ended.length === 0; step++) {
                for (let turn = 0; turn < 50; turn++) await new Promise((resolve) => setImmediate(resolve));
                if (ended.length === 0) await vi.advanceTimersToNextTimerAsync();
            }
            expect(ended).toEqual([{ error: expect.objectContaining({ name: "ClockifyApiTimeoutError" }) }]);
            expect(cuts).toEqual([cut]);
        });
    });
});
