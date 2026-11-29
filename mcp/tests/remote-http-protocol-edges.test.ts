/**
 * 2026-07-28 request-routing edges on the remote HTTP surface. The pipeline
 * forwards Mcp-Method, Mcp-Name, and MCP-Protocol-Version verbatim to the
 * SDK handler (MCP_HANDLER_HEADERS in http-mcp-post.ts), which owns the
 * header/body agreement checks. These pin that every disagreement is
 * rejected before dispatch -- no tool, prompt, or resource handler runs --
 * and that the stateless surface does not advertise list-change
 * notifications it can never deliver.
 */
import type { AuthInfo, OAuthTokenVerifier } from "@modelcontextprotocol/server";
import { describe, expect, it, vi } from "vitest";

import { loadContext } from "../src/client.js";
import { createClockifyMcpHttpHandler, type AuthenticatedContextResolver } from "../src/http.js";

const PUBLIC_URL = new URL("https://mcp.example/mcp");
const ISSUER = "https://issuer.example/";
const MODERN_META = {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientCapabilities": {},
};

function makeService(resolveContext: AuthenticatedContextResolver = async () => loadContext({})) {
    const verifier: OAuthTokenVerifier = {
        async verifyAccessToken(): Promise<AuthInfo> {
            return {
                token: "",
                clientId: "client-1",
                scopes: ["clockify:read"],
                expiresAt: Math.floor(Date.now() / 1000) + 300,
                resource: PUBLIC_URL,
                extra: { clockifyPrincipal: { issuer: ISSUER, subject: "private-subject" } },
            };
        },
    };
    const service = createClockifyMcpHttpHandler({
        verifier,
        resolveContext,
        publicUrl: PUBLIC_URL,
        hostAllowlist: ["mcp.example"],
        oauthMetadata: {
            issuer: ISSUER,
            authorization_endpoint: "https://issuer.example/authorize",
            token_endpoint: "https://issuer.example/token",
            response_types_supported: ["code"],
        },
        trustedIssuer: ISSUER,
        logger: () => {},
    });
    service.setReady(true);
    return service;
}

function post(body: unknown, headerOverrides: Record<string, string | undefined>): Request {
    const headers = new Headers({
        host: "mcp.example",
        authorization: "Bearer bearer-secret-value",
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "mcp-protocol-version": "2026-07-28",
    });
    for (const [name, value] of Object.entries(headerOverrides)) {
        if (value === undefined) headers.delete(name);
        else headers.set(name, value);
    }
    return new Request(PUBLIC_URL, { method: "POST", headers, body: JSON.stringify(body) });
}

const toolCall = {
    jsonrpc: "2.0",
    id: 11,
    method: "tools/call",
    params: { name: "clockify_tools_guide", arguments: {}, _meta: MODERN_META },
};
const resourceRead = {
    jsonrpc: "2.0",
    id: 11,
    method: "resources/read",
    params: { uri: "clockify://guide/axioms", _meta: MODERN_META },
};
const promptGet = {
    jsonrpc: "2.0",
    id: 11,
    method: "prompts/get",
    params: { name: "clockify-getting-started", _meta: MODERN_META },
};

describe("2026-07-28 routing-header agreement on remote HTTP", () => {
    it("accepts a request whose headers agree with its body", async () => {
        const service = makeService();
        const response = await service.fetch(
            post(toolCall, { "mcp-method": "tools/call", "mcp-name": "clockify_tools_guide" }),
        );
        expect(response.status).toBe(200);
        const body = (await response.json()) as {
            id: number;
            result: { content: unknown[]; isError?: boolean };
        };
        expect(body.id).toBe(11);
        expect(body.result.content.length).toBeGreaterThan(0);
        expect(body.result.isError).not.toBe(true);
        await service.close();
    });

    it.each([
        ["Mcp-Method names another method", toolCall, { "mcp-method": "tools/list", "mcp-name": "clockify_tools_guide" }],
        ["Mcp-Method is absent", toolCall, { "mcp-name": "clockify_tools_guide" }],
        ["Mcp-Method differs only in case", toolCall, { "mcp-method": "TOOLS/CALL", "mcp-name": "clockify_tools_guide" }],
        ["Mcp-Name names another tool", toolCall, { "mcp-method": "tools/call", "mcp-name": "clockify_status" }],
        ["Mcp-Name is absent on tools/call", toolCall, { "mcp-method": "tools/call" }],
        ["Mcp-Name names another resource", resourceRead, { "mcp-method": "resources/read", "mcp-name": "clockify://guide/safety" }],
        ["Mcp-Name is absent on resources/read", resourceRead, { "mcp-method": "resources/read" }],
        ["Mcp-Name names another prompt", promptGet, { "mcp-method": "prompts/get", "mcp-name": "nope" }],
        ["MCP-Protocol-Version is absent", toolCall, { "mcp-protocol-version": undefined, "mcp-method": "tools/call", "mcp-name": "clockify_tools_guide" }],
        ["MCP-Protocol-Version names a 2025 revision", toolCall, { "mcp-protocol-version": "2025-11-25", "mcp-method": "tools/call", "mcp-name": "clockify_tools_guide" }],
    ] as const)("rejects with -32020 before dispatch when %s", async (_label, body, headers) => {
        const resolveContext = vi.fn<AuthenticatedContextResolver>(async () => loadContext({}));
        const service = makeService(resolveContext);
        const response = await service.fetch(post(body, headers));
        expect(response.status).toBe(400);
        await expect(response.json()).resolves.toMatchObject({
            id: 11,
            error: { code: -32020 },
        });
        // Rejected at the SDK's classification ladder: no per-request
        // context (and so no Clockify client) was ever resolved.
        expect(resolveContext).not.toHaveBeenCalled();
        await service.close();
    });

    it("rejects a modern header with no per-request _meta envelope as invalid params", async () => {
        const service = makeService();
        const response = await service.fetch(
            post(
                {
                    jsonrpc: "2.0",
                    id: 11,
                    method: "tools/call",
                    params: { name: "clockify_tools_guide", arguments: {} },
                },
                { "mcp-method": "tools/call", "mcp-name": "clockify_tools_guide" },
            ),
        );
        expect(response.status).toBe(400);
        await expect(response.json()).resolves.toMatchObject({ error: { code: -32602 } });
        await service.close();
    });

    it("rejects 2026-07-28 requests inside a JSON-RPC batch", async () => {
        const service = makeService();
        const response = await service.fetch(
            post([toolCall], { "mcp-method": "tools/call", "mcp-name": "clockify_tools_guide" }),
        );
        expect(response.status).toBe(400);
        await expect(response.json()).resolves.toMatchObject({ error: { code: -32600 } });
        await service.close();
    });
});

describe("stateless remote capability advertisement", () => {
    it("advertises listChanged: false on server/discover, matching the refused listen stream", async () => {
        const service = makeService();
        const response = await service.fetch(
            post(
                { jsonrpc: "2.0", id: 1, method: "server/discover", params: { _meta: MODERN_META } },
                { "mcp-method": "server/discover" },
            ),
        );
        const body = (await response.json()) as { result: { capabilities: unknown } };
        expect(body.result.capabilities).toEqual({
            tools: { listChanged: false },
            resources: { listChanged: false },
            prompts: { listChanged: false },
        });
        await service.close();
    });

    it("advertises listChanged: false on legacy stateless initialize", async () => {
        const service = makeService();
        const response = await service.fetch(
            post(
                {
                    jsonrpc: "2.0",
                    id: 1,
                    method: "initialize",
                    params: {
                        protocolVersion: "2025-11-25",
                        capabilities: {},
                        clientInfo: { name: "legacy-fixture", version: "1" },
                    },
                },
                { "mcp-protocol-version": undefined },
            ),
        );
        const text = await response.text();
        const payload = response.headers.get("content-type")?.startsWith("text/event-stream")
            ? (text.split("\n").find((line) => line.startsWith("data: ")) ?? "").slice(6)
            : text;
        const body = JSON.parse(payload) as { result: { capabilities: Record<string, unknown> } };
        expect(body.result.capabilities).toMatchObject({
            tools: { listChanged: false },
            resources: { listChanged: false },
            prompts: { listChanged: false },
        });
        await service.close();
    });
});
