import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, expect, it } from "vitest";
import { parse } from "yaml";

import { createContext } from "../src/client.js";
import { exactOperations } from "../src/exact/catalog.js";
import { buildServer } from "../src/server.js";

const spec = parse(readFileSync(new URL("../../spec/corrected/clockify.corrected.openapi.yaml", import.meta.url), "utf8"));
function containsSigningField(node: unknown, visited = new Set<unknown>()): boolean {
    if (!node || typeof node !== "object" || visited.has(node)) return false;
    visited.add(node);
    if ("$ref" in node && typeof node.$ref === "string") {
        return containsSigningField(node.$ref.slice(2).split("/").reduce((v, k) => v[k], spec), visited);
    }
    if ("properties" in node && node.properties && Object.hasOwn(node.properties, "authToken")) return true;
    return Object.entries(node).some(([key, child]) => key !== "example" && key !== "examples" && containsSigningField(child, visited));
}
const ops = [...exactOperations().values()].filter(op =>
    Object.entries(spec.paths[op.path][op.method.toLowerCase()].responses).some(([code, res]) =>
        code.startsWith("2") && containsSigningField(res)));
const marker = randomUUID();
const dto = { id: randomUUID(), name: "hook", authToken: marker };
const clean = { ...dto, authToken: "***redacted***" };
let data: unknown;
let media = "application/json";
// Since b408d36f an exact webhook update's preview reads the current webhook to build the whole PUT body.
const current = { ...dto, url: "https://example.com/events", webhookEvent: "NEW_PROJECT", triggerSourceType: "PROJECT_ID", triggerSource: [] };
let previewing = false;
const ctx = createContext({ apiKey: randomUUID(), workspaceId: randomUUID(),
    fetch: async (input: string | URL | Request, init?: RequestInit) => {
        const request = new Request(input, init);
        if (previewing && request.method === "GET" && /\/webhooks\/[^/]+$/.test(new URL(request.url).pathname))
            return Response.json(current);
        return new Response(JSON.stringify(data), { headers: { "content-type": media } });
    } });
const server = buildServer(ctx, { discoveryEnv: { CLOCKIFY_MCP_TOOLS: "full,group:api" } });
const client = new Client({ name: "redaction", version: "1" });
beforeAll(async () => {
    const [left, right] = InMemoryTransport.createLinkedPair();
    await server.connect(right);
    await client.connect(left);
});
afterAll(async () => { await client.close(); await server.close(); });

it("covers single, collection and mutation response contracts", () => {
    expect(ops.length).toBeGreaterThanOrEqual(6);
    expect(new Set(ops.map(op => op.method))).toEqual(new Set(["GET", "POST", "PUT", "PATCH"]));
});
it.each(ops)("MCP-35 protects both result projections of $operationId", async op => {
    const props = op.schema.properties ?? {};
    const path = typeof props.path === "object" ? Object.fromEntries(Object.keys(props.path.properties ?? {}).map(k => [k, randomUUID()])) : undefined;
    const args = { ...(path && { path }), ...("body" in props && { body: {
        name: "hook", triggerSource: [], triggerSourceType: "PROJECT_ID", url: "https://example.com/events", webhookEvent: "NEW_PROJECT",
    } }) };
    for (const [wireData, expected] of [[dto, clean], [[dto], [clean]],
        [{ webhooks: [dto], workspaceWebhookCount: 1 }, { webhooks: [clean], workspaceWebhookCount: 1 }]]) {
        data = wireData;
        for (media of ["application/json", "text/plain"]) {
            let controls = {};
            if (op.risk !== "read") {
                previewing = true;
                const preview = await client.callTool({ name: op.name, arguments: { ...args, dry_run: true } })
                    .finally(() => { previewing = false; });
                controls = { confirm_token: (preview.structuredContent as { data: { confirm_token: string } }).data.confirm_token };
            }
            const r = await client.callTool({ name: op.name, arguments: { ...args, ...controls } });
            expect(r.structuredContent).toMatchObject({ ok: true, data: expected });
            expect(JSON.stringify(r)).not.toContain(marker);
            expect(r.content).toHaveLength(1);
            const block = r.content[0];
            if (block?.type !== "text") throw new Error("missing webhook receipt");
            expect(JSON.parse(block.text)).toEqual(r.structuredContent);
        }
    }
});

it("returns delivery log bodies, which carry event data and no signing field, as the API sent them", async () => {
    const op = [...exactOperations().values()].find(candidate => candidate.operationId === "getWebhookLogs");
    data = [{ requestBody: marker, responseBody: marker, statusCode: 200 }];
    media = "application/json";
    const r = await client.callTool({ name: op!.name, arguments: { path: { webhookId: randomUUID() }, body: {} } });
    expect(r.structuredContent).toMatchObject({ ok: true, data });
});
