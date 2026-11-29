// One tools/list per SDK client. The inventory is the oracle and is never sent
// to the lean client. Each search query is the tool's human-facing task title.
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { describe, expect, it, vi } from "vitest";

import { loadContext } from "../src/client.js";
import { createClockifyMcpHttpHandler } from "../src/http.js";
import { buildServer, registeredToolsFor } from "../src/server.js";
import { CONFIRMATION_META_KEY, RISK_META_KEY } from "../src/tool-risk.js";
import { toolTaxonomyFor } from "../src/tools/discovery.js";

async function connectTransport(client: Client, transport: Transport) {
    const send = vi.spyOn(transport, "send");
    await client.connect(transport);
    return () =>
        send.mock.calls.filter(([msg]) => "method" in msg && msg.method === "tools/list").length;
}

async function connect(kind: string) {
    const client = new Client({ name: "one-list-client", version: "1" });
    if (kind === "stdio") {
        const listCount = await connectTransport(
            client,
            new StdioClientTransport({
                command: process.execPath,
                args: ["--import", "tsx", fileURLToPath(new URL("../src/index.ts", import.meta.url))],
                env: { PATH: process.env.PATH ?? "", CLOCKIFY_API_KEY: "", CLOCKIFY_WORKSPACE_ID: "" },
                stderr: "ignore",
            }),
        );
        return { client, listCount, authorize: undefined, close: () => client.close() };
    }
    const url = new URL("https://mcp.example/mcp"),
        issuer = "https://issuer.example/";
    const authorize = vi.fn();
    const service = createClockifyMcpHttpHandler({
        publicUrl: url,
        hostAllowlist: [url.host],
        trustedIssuer: issuer,
        logger: () => {},
        resolveContext: async () => {
            const context = loadContext({});
            context.authorizeTool = authorize;
            return context;
        },
        oauthMetadata: {
            issuer,
            authorization_endpoint: issuer + "authorize",
            token_endpoint: issuer + "token",
            response_types_supported: ["code"],
        },
        verifier: {
            verifyAccessToken: async () => ({
                token: "",
                clientId: "acceptance",
                scopes: ["clockify:read"],
                expiresAt: Date.now() / 1000 + 300,
                resource: url,
                extra: { clockifyPrincipal: { issuer, subject: "fixture" } },
            }),
        },
    });
    service.setReady(true);
    const listCount = await connectTransport(
        client,
        new StreamableHTTPClientTransport(url, {
            requestInit: { headers: { host: url.host, authorization: "Bearer " + randomUUID() } },
            fetch: (input, init) => service.fetch(new Request(input, init)),
        }),
    );
    return {
        client,
        listCount,
        authorize,
        close: async () => {
            await client.close();
            await service.close();
        },
    };
}

type Schema = {
    $defs?: Record<string, Schema>;
    $ref?: string;
    type?: string;
    enum?: unknown[];
    const?: unknown;
    format?: string;
    minimum?: number;
    minItems?: number;
    required?: string[];
    properties?: Record<string, Schema>;
    items?: Schema;
    anyOf?: Schema[];
    oneOf?: Schema[];
};
function example(schema: Schema, field = "", defs = schema.$defs): unknown {
    if (schema.$ref) {
        const key = schema.$ref.match(/^#\/\$defs\/([^/]+)$/)?.[1];
        if (!key || !defs?.[key]) throw new Error("Unresolved input schema reference: " + schema.$ref);
        return example(defs[key], field, defs);
    }
    if (schema.const !== undefined) return schema.const;
    if (schema.enum) return schema.enum[0];
    const union = schema.anyOf ?? schema.oneOf;
    if (union) return example(union[0]!, field, defs);
    if (schema.type === "object")
        return Object.fromEntries(
            (schema.required ?? []).map((key) => [key, example(schema.properties![key]!, key, defs)]),
        );
    if (schema.type === "array")
        return Array.from({ length: schema.minItems ?? 1 }, () => example(schema.items!, "", defs));
    if (schema.type === "integer" || schema.type === "number") return Math.max(1, schema.minimum ?? 0);
    if (schema.type === "boolean") return false;
    if (schema.format === "uri" || schema.format === "url") return "https://callback.example/test";
    if (schema.format === "email") return "person@example.com";
    if (schema.format === "date-time") return "2026-06-01T09:00:00Z";
    if (/date|^start$|^end$|^from$|^to$/i.test(field)) return "2026-06-01T09:00:00Z";
    if (field === "currency") return "USD";
    return "fixture";
}

describe.each(["stdio", "http"])("one-list %s client", (kind) => {
    it("discovers the exact schema and reaches every domain handler without transport changes", async () => {
        const session = await connect(kind);
        const oracle = buildServer(loadContext({}), { statelessToolGroups: "all" });
        try {
            const listed = (await session.client.listTools()).tools.map((tool) => tool.name);
            expect(listed).toHaveLength(25);
            for (const [name, handle] of registeredToolsFor(oracle)) {
                if (!toolTaxonomyFor(name)) continue;
                const search = await session.client.callTool({
                    name: "clockify_tools_search",
                    arguments: { query: handle.title, limit: 3 },
                });
                const { data } = search.structuredContent as {
                    data: { matches: Array<{ tool: string; entryPoint: string; inputSchema: Schema }> };
                };
                const match = data.matches.find((item) => item.tool === name);
                expect(match, name).toMatchObject({
                    tool: name,
                    inputSchema: oracle.toolInputSchemaJson(name),
                    risk: handle._meta?.[RISK_META_KEY],
                    confirmation: handle._meta?.[CONFIRMATION_META_KEY],
                });
                expect(listed).toContain(match!.entryPoint);
                const args = example(match!.inputSchema) as Record<string, unknown>;
                if (handle._meta?.[CONFIRMATION_META_KEY] === "preview_token") args.dry_run = true;
                session.authorize?.mockClear();
                const response = await session.client.callTool({
                    name: match!.entryPoint,
                    arguments: { tool: name, arguments: args },
                });
                expect(
                    response.structuredContent,
                    name + " " + JSON.stringify(response.content).slice(0, 240),
                ).toMatchObject({ action: name });
                if (session.authorize)
                    expect(session.authorize.mock.calls, name).toEqual([
                        [{ toolName: name, risk: handle._meta?.[RISK_META_KEY] }],
                    ]);
            }
            expect(session.listCount()).toBe(1);
        } finally {
            await session.close();
            await oracle.close();
        }
    }, 90_000);
});
