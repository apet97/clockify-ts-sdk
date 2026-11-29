/**
 * SEP-2549 cache hints on the 2026-07-28 revision, asserted on the raw
 * JSON-RPC wire of the remote HTTP surface (the spawned-stdio half lives in
 * stdio-cache-hints.test.ts). Expected values are literals on purpose:
 * importing the server's own hint table would make these tests tautological.
 *
 * Security invariant: `tools/list` must stay `private` because the listed
 * tools vary per caller with the request's x-clockify-tool-categories
 * selection (OAuth scopes gate tools/call, not the listing); the results
 * marked `public` must be byte-identical for every caller.
 */
import type * as FsPromises from "node:fs/promises";

import {
    createMcpHandler,
    type AuthInfo,
    type OAuthTokenVerifier,
} from "@modelcontextprotocol/server";
import { describe, expect, it, vi } from "vitest";

import { loadContext } from "../src/client.js";
import { createClockifyMcpHttpHandler } from "../src/http.js";
import { buildServer } from "../src/server.js";
import { TOOL_CATEGORY_HEADER } from "../src/tools/discovery.js";

// CI runs `npm test` before `npm run build`, so the built App bundle may be
// absent. Serve a fixture for that one file; every other read is real.
const APP_FIXTURE_HTML = "<!doctype html><title>cache-hint fixture</title>";
vi.mock("node:fs/promises", async (importOriginal) => {
    const actual = await importOriginal<typeof FsPromises>();
    return {
        ...actual,
        readFile: ((path: Parameters<typeof actual.readFile>[0], ...rest: unknown[]) =>
            String(path).endsWith("/reports-dashboard.html")
                ? Promise.resolve(APP_FIXTURE_HTML)
                : (actual.readFile as (...args: unknown[]) => Promise<unknown>)(
                      path,
                      ...rest,
                  )) as typeof actual.readFile,
    };
});

const PUBLIC_URL = new URL("https://mcp.example/mcp");
const ISSUER = "https://issuer.example/";
const MODERN = "2026-07-28";
const STATIC_RESOURCE_URIS = [
    "clockify://guide/axioms",
    "clockify://guide/workflows",
    "clockify://guide/safety",
    "clockify://guide/agent-mode",
    "clockify://guide/which-tool",
    "clockify://mcp/doctor",
    "ui://clockify115/reports-dashboard",
] as const;

interface RpcReply {
    status: number;
    cacheControl: string | null;
    body: { result?: Record<string, unknown>; error?: { code: number } };
}

function makeService() {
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
        resolveContext: async () => loadContext({}),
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

function modernBody(id: number, method: string, params: Record<string, unknown>): unknown {
    return {
        jsonrpc: "2.0",
        id,
        method,
        params: {
            ...params,
            _meta: {
                "io.modelcontextprotocol/protocolVersion": MODERN,
                "io.modelcontextprotocol/clientCapabilities": {},
            },
        },
    };
}

function post(body: unknown, headers: Record<string, string>): Request {
    return new Request(PUBLIC_URL, {
        method: "POST",
        headers: {
            host: "mcp.example",
            authorization: "Bearer bearer-secret-value",
            accept: "application/json, text/event-stream",
            "content-type": "application/json",
            ...headers,
        },
        body: JSON.stringify(body),
    });
}

async function readReply(response: Response): Promise<RpcReply> {
    const contentType = response.headers.get("content-type") ?? "";
    const text = await response.text();
    const payload = contentType.startsWith("text/event-stream")
        ? (text.split("\n").find((line) => line.startsWith("data: ")) ?? "data: {}").slice(6)
        : text;
    return {
        status: response.status,
        cacheControl: response.headers.get("cache-control"),
        body: JSON.parse(payload) as RpcReply["body"],
    };
}

async function modern(
    service: { fetch(request: Request): Promise<Response> },
    method: string,
    params: Record<string, unknown> = {},
    extraHeaders: Record<string, string> = {},
): Promise<RpcReply> {
    const headers: Record<string, string> = {
        "mcp-protocol-version": MODERN,
        "mcp-method": method,
        ...extraHeaders,
    };
    if (method === "resources/read") headers["mcp-name"] = String(params.uri);
    return readReply(await service.fetch(post(modernBody(1, method, params), headers)));
}

function cacheFields(reply: RpcReply): { ttlMs: unknown; cacheScope: unknown } {
    expect(reply.status).toBe(200);
    expect(reply.body.error).toBeUndefined();
    const result = reply.body.result ?? {};
    return { ttlMs: result.ttlMs, cacheScope: result.cacheScope };
}

describe("2026-07-28 cache hints over remote HTTP", () => {
    it("marks server/discover public for five minutes", async () => {
        const service = makeService();
        const reply = await modern(service, "server/discover");
        expect(cacheFields(reply)).toEqual({ ttlMs: 300_000, cacheScope: "public" });
        expect(reply.body.result?.supportedVersions).toContain(MODERN);
        // The MCP-level hint is for MCP clients; the authenticated HTTP
        // response itself is still never stored by HTTP intermediaries.
        expect(reply.cacheControl).toBe("no-store");
        await service.close();
    });

    it("marks tools/list private, never public, for every caller shape", async () => {
        const service = makeService();
        for (const headers of [{}, { [TOOL_CATEGORY_HEADER]: "billing" }, { [TOOL_CATEGORY_HEADER]: "all" }]) {
            const reply = await modern(service, "tools/list", {}, headers);
            expect(cacheFields(reply)).toEqual({ ttlMs: TOOL_CATEGORY_HEADER in headers ? 0 : 300_000, cacheScope: "private" });
            expect(reply.cacheControl).toBe("no-store");
        }
        await service.close();
    });

    it.each([
        ["prompts/list", "prompts"],
        ["resources/list", "resources"],
        ["resources/templates/list", "resourceTemplates"],
    ])("marks %s public for five minutes", async (method, listKey) => {
        const service = makeService();
        const reply = await modern(service, method);
        expect(cacheFields(reply)).toEqual({ ttlMs: 300_000, cacheScope: "public" });
        expect(reply.body.result?.[listKey]).toEqual(expect.any(Array));
        expect(reply.cacheControl).toBe("no-store");
        await service.close();
    });

    it("lists exactly the static resources that carry a public read hint", async () => {
        const service = makeService();
        const listed = (await modern(service, "resources/list")).body.result?.resources as
            | Array<{ uri: string }>
            | undefined;
        // A new resource must be classified here (static -> public hint,
        // tenant data -> the private default) before this test passes again.
        expect(listed?.map((resource) => resource.uri).sort()).toEqual(
            [...STATIC_RESOURCE_URIS].sort(),
        );
        await service.close();
    });

    it.each(STATIC_RESOURCE_URIS)("marks resources/read %s public for five minutes", async (uri) => {
        const service = makeService();
        const reply = await modern(service, "resources/read", { uri });
        expect(cacheFields(reply)).toEqual({ ttlMs: 300_000, cacheScope: "public" });
        const contents = reply.body.result?.contents as Array<{ uri: string; text: string }>;
        expect(contents[0]?.uri).toBe(uri);
        expect(contents[0]?.text.length).toBeGreaterThan(0);
        await service.close();
    });

    it("serves identical public results to callers with different tool-category selections", async () => {
        const service = makeService();
        for (const method of [
            "server/discover",
            "prompts/list",
            "resources/list",
            "resources/templates/list",
        ]) {
            const unfiltered = await modern(service, method);
            const billing = await modern(service, method, {}, { [TOOL_CATEGORY_HEADER]: "billing" });
            expect(billing.body.result, method).toEqual(unfiltered.body.result);
        }
        const billingTools = await modern(service, "tools/list", {}, { [TOOL_CATEGORY_HEADER]: "billing" });
        const allTools = await modern(service, "tools/list", {}, { [TOOL_CATEGORY_HEADER]: "all" });
        // The premise of the private scope: per-caller tool lists really differ.
        const names = (reply: RpcReply) =>
            (reply.body.result?.tools as Array<{ name: string }>).map((tool) => tool.name);
        expect(names(billingTools).length).toBeLessThan(names(allTools).length);
        expect(cacheFields(billingTools).cacheScope).toBe("private");
        expect(cacheFields(allTools).cacheScope).toBe("private");
        await service.close();
    });

    it.each(["2025-06-18", "2025-11-25"])(
        "keeps %s responses free of 2026 cache fields",
        async (version) => {
            const service = makeService();
            const legacyHeaders = { "mcp-protocol-version": version };
            const initialize = await readReply(
                await service.fetch(
                    post(
                        {
                            jsonrpc: "2.0",
                            id: 1,
                            method: "initialize",
                            params: {
                                protocolVersion: version,
                                capabilities: {},
                                clientInfo: { name: "legacy-fixture", version: "1" },
                            },
                        },
                        {},
                    ),
                ),
            );
            expect(initialize.body.result).toMatchObject({ protocolVersion: version });
            for (const [method, params] of [
                ["tools/list", {}],
                ["prompts/list", {}],
                ["resources/list", {}],
                ["resources/templates/list", {}],
                ["resources/read", { uri: "clockify://guide/axioms" }],
                ["resources/read", { uri: "ui://clockify115/reports-dashboard" }],
            ] as const) {
                const reply = await readReply(
                    await service.fetch(
                        post({ jsonrpc: "2.0", id: 2, method, params }, legacyHeaders),
                    ),
                );
                expect(reply.status, method).toBe(200);
                expect(reply.body.error, method).toBeUndefined();
                for (const field of ["ttlMs", "cacheScope", "resultType"]) {
                    expect(reply.body.result, `${method} ${field}`).not.toHaveProperty(field);
                }
            }
            await service.close();
        },
    );
});

describe("2026-07-28 resources/read default for unhinted resources", () => {
    it("emits the conservative uncached private default for a resource with no hint", async () => {
        // No tenant-data resource exists today. Prove that one added later
        // without an explicit cacheHint inherits ttlMs 0 / private rather
        // than any public hint.
        const handler = createMcpHandler(
            () => {
                const server = buildServer(loadContext({}), { statelessToolGroups: "all" });
                server.registerResource(
                    "tenant-probe",
                    "clockify://test/tenant-data",
                    { mimeType: "text/plain" },
                    async (uri) => ({ contents: [{ uri: uri.href, text: "tenant data" }] }),
                );
                return server;
            },
            { legacy: "stateless", responseMode: "json", onerror: () => {} },
        );
        try {
            const tenant = await modern(handler, "resources/read", {
                uri: "clockify://test/tenant-data",
            });
            expect(cacheFields(tenant)).toEqual({ ttlMs: 0, cacheScope: "private" });

            const guide = await modern(handler, "resources/read", {
                uri: "clockify://guide/axioms",
            });
            expect(cacheFields(guide)).toEqual({ ttlMs: 300_000, cacheScope: "public" });
        } finally {
            await handler.close();
        }
    });
});
