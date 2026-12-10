import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { describe, expect, it } from "vitest";

import { compactListedSchema } from "../src/listed-schema.js";

import { connectEach, envelope } from "./harness.js";

const connectTo = connectEach({ discoveryEnv: { CLOCKIFY_MCP_TOOLS: "full" } });

function connect(): Promise<Client> {
    return connectTo({ workspaceId: "ws-1", client: {} as never });
}

type Schema = Record<string, unknown>;
const isSchema = (value: unknown): value is Schema =>
    typeof value === "object" && value !== null && !Array.isArray(value);
const isEmpty = (value: unknown) => isSchema(value) && Object.keys(value).length === 0;

/** Keywords that say nothing a reader of the schema can use. */
function noise(schema: unknown, path: string, found: string[] = []): string[] {
    if (!isSchema(schema)) return found;
    if ("$schema" in schema) found.push(path + ".$schema");
    if (schema.minimum === -Number.MAX_SAFE_INTEGER) found.push(path + ".minimum");
    if (schema.maximum === Number.MAX_SAFE_INTEGER) found.push(path + ".maximum");
    if (isEmpty(schema.additionalProperties)) found.push(path + ".additionalProperties");
    for (const [name, child] of Object.entries(isSchema(schema.properties) ? schema.properties : {})) {
        noise(child, path + ".properties." + name, found);
    }
    for (const key of ["items", "additionalProperties", "not"]) noise(schema[key], path + "." + key, found);
    for (const key of ["anyOf", "oneOf", "allOf", "prefixItems"]) {
        const list = schema[key];
        if (Array.isArray(list)) list.forEach((child, index) => noise(child, `${path}.${key}.${index}`, found));
    }
    return found;
}

describe("listed input schemas", () => {
    it("carry no keyword that leaves the accepted shape unchanged", async () => {
        const client = await connect();
        const { tools } = await client.listTools();
        expect(tools.length).toBeGreaterThan(100);
        const found = tools.flatMap((tool) => noise(tool.inputSchema, tool.name));
        expect(found).toEqual([]);
    });

    it("give the same compact schema in a search match", async () => {
        const client = await connect();
        const res = await client.callTool({
            name: "clockify_tools_search",
            arguments: { query: "clockify_reports_summary", limit: 1 },
        });
        const { matches } = envelope(res).data as { matches: Array<{ inputSchema: unknown }> };
        expect(matches).toHaveLength(1);
        expect(noise(matches[0]!.inputSchema, "match")).toEqual([]);
    });

    it("list the webhook event names once while both argument names stay accepted", async () => {
        const client = await connect();
        const { tools } = await client.listTools();
        const schema = tools.find((tool) => tool.name === "clockify_setup_webhook")!.inputSchema;
        expect(Object.keys(schema.properties ?? {})).toEqual(
            expect.arrayContaining(["event", "webhook_event"]),
        );
        expect(JSON.stringify(schema).split("NEW_TIMER_STARTED")).toHaveLength(2);
    });
});

describe("compactListedSchema", () => {
    it("keeps an argument whose name is a schema keyword", () => {
        const schema = {
            $schema: "https://json-schema.org/draft/2020-12/schema",
            type: "object",
            properties: {
                items: {},
                properties: { type: "object", properties: {}, additionalProperties: {} },
                count: { type: "integer", minimum: -Number.MAX_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER },
                page: { type: "integer", minimum: 1, maximum: 200 },
                tags: { type: "array", items: {} },
                value: { anyOf: [{ type: "array", items: {} }, { type: "string" }] },
            },
            required: ["items"],
            additionalProperties: false,
        };
        expect(compactListedSchema(schema)).toEqual({
            type: "object",
            properties: {
                items: {},
                properties: { type: "object", properties: {} },
                count: { type: "integer" },
                page: { type: "integer", minimum: 1, maximum: 200 },
                tags: { type: "array", items: {} },
                value: { anyOf: [{ type: "array", items: {} }, { type: "string" }] },
            },
            required: ["items"],
            additionalProperties: false,
        });
    });
});
