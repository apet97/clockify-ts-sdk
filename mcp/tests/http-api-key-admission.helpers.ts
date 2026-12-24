import { randomBytes } from "node:crypto";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { apiKeyStrategy, type ApiKeyOptions } from "../src/http-auth.js";
import { createClockifyMcpHttpHandler, type RemoteLogger } from "../src/http.js";

export const key = () => randomBytes(32).toString("hex");
export const workspace = () => randomBytes(12).toString("hex");
export const upstream = vi.fn<typeof fetch>();
const version = "2026-07-28";

export interface RpcReply {
    result: {
        cacheScope: string;
        tools: Array<{ name: string }>;
        structuredContent: {
            ok: boolean;
            data: { confirm_token: string; matches: [{ entryPoint: string; tool: string }] };
            error: { message: string };
        };
    };
}

export function request(credential: string, ws: string, method = "tools/list", params = {}) {
    return new Request("http://localhost/mcp", {
        method: "POST",
        headers: {
            host: "localhost", "x-api-key": credential, "x-clockify-workspace-id": ws,
            "content-type": "application/json", accept: "application/json, text/event-stream",
            "mcp-protocol-version": version, "mcp-method": method,
            ...("name" in params ? { "mcp-name": String(params.name) } : {}),
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: {
            _meta: { "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientCapabilities": {} },
            ...params,
        } }),
    });
}

export function service(options: Partial<ApiKeyOptions> & { maxConcurrentMcpRequests?: number } = {}, logger: RemoteLogger = vi.fn()) {
    const handler = createClockifyMcpHttpHandler({
        mode: "api-key", hostAllowlist: ["localhost"], logger, ...options,
    });
    handler.setReady(true);
    return handler;
}

beforeEach(() => {
    upstream.mockReset().mockImplementation(async () => Response.json({}));
    vi.stubGlobal("fetch", upstream);
});
afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

export function previewClient(handler: ReturnType<typeof service>) {
    return async (caller: string, ws: string, tagId: string, token?: string) => {
        const response = await handler.fetch(request(caller, ws, "tools/call", {
            name: "clockify_tools_write", arguments: { tool: "clockify_tags_delete", arguments: {
                tagId, ...(token ? { confirm_token: token } : { dry_run: true }),
            } },
        }));
        expect(response.status).toBe(200);
        return ((await response.json()) as RpcReply).result.structuredContent;
    };
}

export async function authenticated(caller: string, options: Partial<ApiKeyOptions> = {}) {
    const strategy = apiKeyStrategy({ mode: "api-key", ...options });
    const admission = await strategy.prepare(request(caller, workspace()));
    if ("response" in admission) throw new Error("unexpected rejection");
    const result = await admission.authenticate();
    if (result instanceof Response) throw new Error("unexpected rejection");
    return result;
}

export function previewQuotas(pressure: "workspaces" | "entries" | "bytes"): void {
    describe.each([pressure])("preview quotas under %s pressure", limit => {
        const ws = workspace();
        const caller = key();
        const victim = key();
        const holders = Array.from({ length: limit === "workspaces" ? 17 : 16 }, () => ({
            caller: limit === "workspaces" ? caller : key(),
            ws: limit === "workspaces" ? workspace() : ws,
        }));
        const id = limit === "bytes" ? "x".repeat(262_050) : workspace();
        const quota = limit === "bytes" ? 2 : 64;
        let handler: ReturnType<typeof service>;
        let write: ReturnType<typeof previewClient>;
        let oldest: string;
        let issued = 0;
        beforeAll(() => {
            vi.stubGlobal("fetch", async () => Response.json({}));
            handler = service();
            write = previewClient(handler);
        });
        afterAll(async () => { await handler.close(); vi.unstubAllGlobals(); });

        for (const holder of holders) {
            beforeAll(async () => {
                for (let i = 0; i < quota; i++) {
                    const result = await write(holder.caller, holder.ws, id);
                    if (result.ok) {
                        issued++;
                        oldest ??= result.data.confirm_token;
                    } else {
                        expect(limit).toBe("workspaces");
                        expect(result.error.message).toContain("at capacity");
                    }
                }
            });
        }

        it("admits a light key and preserves its scoped one-use preview during further writes", async () => {
            expect(issued).toBe(limit === "workspaces" ? 64 : 16 * quota);
            const preview = await write(victim, ws, id);
            expect(preview.ok).toBe(true);
            if (limit !== "workspaces") {
                const first = holders[0]!;
                const evicted = await write(first.caller, first.ws, id, oldest);
                expect(evicted.error.message).toMatch(/not issued.*expired/);
            }
            for (const holder of holders) await write(holder.caller, holder.ws, id);
            const token = preview.data.confirm_token;
            expect((await write(victim, workspace(), id, token)).error.message).toContain("not issued");
            expect((await write(victim, ws, id, token)).ok).toBe(true);
            expect((await write(victim, ws, id, token)).error.message).toContain("already used");
        });
    });
}
