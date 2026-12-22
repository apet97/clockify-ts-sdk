import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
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

});

describe("a listed input schema and the server it describes", () => {
    const listed = async (client: Client, name: string) =>
        new AjvJsonSchemaValidator().getValidator(
            (await client.listTools()).tools.find((tool) => tool.name === name)!.inputSchema as Parameters<AjvJsonSchemaValidator["getValidator"]>[0],
        );
    const refusal = async (client: Client, name: string, args: Record<string, unknown>) => {
        const result = await client.callTool({ name, arguments: args });
        const error = (result.structuredContent as { error?: { code: string; message: string } } | undefined)?.error;
        return result.isError && error?.code === "invalid_request" && error.message.startsWith("Input validation error") ? error.message : undefined;
    };
    const hook = { name: "QA hook", url: "https://example.test/events", dry_run: true };
    const specimens: Array<[name: string, args: Record<string, unknown>, field: string, accepted: boolean]> = [
        ["clockify_setup_webhook", { ...hook, event: "NEW_TIMER_STARTED" }, "event", true],
        ["clockify_setup_webhook", { ...hook, webhook_event: "NEW_TIMER_STARTED" }, "webhook_event", true],
        ["clockify_setup_webhook", { ...hook, event: "NO_SUCH_EVENT" }, "event", false],
        ["clockify_setup_webhook", { ...hook, webhook_event: "NO_SUCH_EVENT" }, "webhook_event", false],
        ["clockify_approvals_list", { page: 1 }, "page", true],
        ["clockify_approvals_list", { page: Number.MAX_SAFE_INTEGER }, "page", true],
        ["clockify_approvals_list", { page: 0 }, "page", false],
        ["clockify_approvals_list", { page: 2.5 }, "page", false],
        // Clockify answers page 0 with the first page, which is page 1: a walk from 0 would read it twice.
        ["clockify_entity_changes_list", { changeType: "created", types: ["TAGS"], page: 1 }, "page", true],
        ["clockify_entity_changes_list", { changeType: "created", types: ["TAGS"], page: 0 }, "page", false],
    ];

    it.each(specimens)("%s %j: the listing and the server agree", async (name, args, field, accepted) => {
        const client = await connect();
        expect((await listed(client, name))(args).valid).toBe(accepted);
        const refused = await refusal(client, name, args);
        expect(refused === undefined).toBe(accepted);
        if (!accepted) expect(refused).toContain(field);
    });

    it("leave out the safe-integer bound, which the server enforces with an invalid-input error naming the field", async () => {
        const client = await connect();
        const args = { page: Number.MAX_SAFE_INTEGER + 1 };
        expect((await listed(client, "clockify_approvals_list"))(args).valid).toBe(true);
        expect(await refusal(client, "clockify_approvals_list", args)).toContain("page");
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
