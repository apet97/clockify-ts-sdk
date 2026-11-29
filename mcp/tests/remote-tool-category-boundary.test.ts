/**
 * Stateless tool-category selection is a context-window optimization only.
 * It must never make a tool callable that authorization would deny, and a
 * tool it filters out must not run.
 */
import type { AuthInfo } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Context } from "../src/client.js";
import { createClockifyMcpHttpHandler } from "../src/http.js";
import { requiredScopeForRisk } from "../src/remote/scopes.js";
import { ToolAuthorizationError } from "../src/tool-authorization.js";
import { TOOL_CATEGORY_HEADER } from "../src/tools/discovery.js";

const PUBLIC_URL = new URL("https://mcp.example/mcp");
const ISSUER = "https://issuer.example/";
const META = {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientCapabilities": {},
};

const services: Array<ReturnType<typeof createClockifyMcpHttpHandler>> = [];
afterEach(async () => {
    await Promise.all(services.splice(0).map((service) => service.close()));
});

function makeService(scopes: readonly string[]) {
    const tagsList = vi.fn(async () => [{ id: "tag-1", name: "Tag" }]);
    const tagsDelete = vi.fn(async () => ({}));
    const authorizeTool = vi.fn(({ risk }: { risk: Parameters<typeof requiredScopeForRisk>[0] }) => {
        const required = requiredScopeForRisk(risk);
        if (!scopes.includes(required)) {
            throw new ToolAuthorizationError(`this tool requires the ${required} scope`);
        }
    });
    const context = {
        workspaceId: "ws-boundary",
        client: { tags: { list: tagsList, delete: tagsDelete, get: vi.fn() } },
        authorizeTool,
    } as unknown as Context;
    const service = createClockifyMcpHttpHandler({
        verifier: {
            async verifyAccessToken(): Promise<AuthInfo> {
                return {
                    token: "",
                    clientId: "client-1",
                    scopes: [...scopes],
                    expiresAt: Math.floor(Date.now() / 1000) + 300,
                    resource: PUBLIC_URL,
                    extra: { clockifyPrincipal: { issuer: ISSUER, subject: "subject-1" } },
                };
            },
        },
        resolveContext: async () => context,
        publicUrl: PUBLIC_URL,
        hostAllowlist: ["mcp.example"],
        oauthMetadata: {
            issuer: ISSUER,
            authorization_endpoint: `${ISSUER}authorize`,
            token_endpoint: `${ISSUER}token`,
            response_types_supported: ["code"],
        },
        trustedIssuer: ISSUER,
        logger: () => {},
    });
    service.setReady(true);
    services.push(service);
    return { service, tagsList, tagsDelete, authorizeTool };
}

async function callTool(
    service: ReturnType<typeof createClockifyMcpHttpHandler>,
    name: string,
    args: Record<string, unknown>,
    categories?: string,
) {
    const response = await service.fetch(
        new Request(PUBLIC_URL, {
            method: "POST",
            headers: {
                host: "mcp.example",
                authorization: "Bearer token",
                accept: "application/json, text/event-stream",
                "content-type": "application/json",
                "mcp-protocol-version": "2026-07-28",
                "mcp-method": "tools/call",
                "mcp-name": name,
                ...(categories === undefined ? {} : { [TOOL_CATEGORY_HEADER]: categories }),
            },
            body: JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "tools/call",
                params: { name, arguments: args, _meta: META },
            }),
        }),
    );
    expect(response.status).toBe(200);
    return (await response.json()) as {
        result?: { isError?: boolean; structuredContent?: { error?: { code?: string } } };
        error?: { message?: string };
    };
}

describe("stateless tool categories vs authorization", () => {
    it("does not run a tool the request's category selection filtered out", async () => {
        const { service, tagsList, authorizeTool } = makeService(["clockify:read"]);

        const filtered = await callTool(service, "clockify_tags_list", {}, "billing");

        const refused =
            filtered.error !== undefined || filtered.result?.isError === true;
        expect(refused, JSON.stringify(filtered)).toBe(true);
        expect(JSON.stringify(filtered)).toMatch(/disabled/u);
        expect(tagsList).not.toHaveBeenCalled();
        expect(authorizeTool).not.toHaveBeenCalled();

        const selected = await callTool(service, "clockify_tags_list", {}, "projects");
        expect(selected.result?.isError, JSON.stringify(selected)).not.toBe(true);
        expect(tagsList).toHaveBeenCalledTimes(1);
    });

    it.each([
        ["selected by category", "projects"],
        ["selected by resource group", "tags"],
        ["on the default lean surface via executor", undefined],
        ["with every category", "all"],
    ])(
        "still denies a destructive tool to a read-only caller when %s",
        async (_label, categories) => {
            const { service, tagsDelete, authorizeTool } = makeService(["clockify:read"]);

            const denied = await callTool(
                service,
                categories === undefined ? "clockify_tools_write" : "clockify_tags_delete",
                categories === undefined ? {tool:"clockify_tags_delete",arguments:{tagId:"tag-1",dry_run:true}} : { tagId: "tag-1", dry_run: true },
                categories,
            );

            expect(denied.result?.isError, JSON.stringify(denied)).toBe(true);
            expect(denied.result?.structuredContent?.error?.code).toBe("auth_or_permission");
            expect(authorizeTool.mock.calls).toEqual([[{toolName:"clockify_tags_delete",risk:"destructive"}]]);
            expect(tagsDelete).not.toHaveBeenCalled();
        },
    );
});
