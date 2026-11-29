#!/usr/bin/env node
// Generate docs/mcp-tool-schemas.json from the public MCP tools/list surface.
// The in-memory transport exercises the same protocol conversion a real host
// sees, so this artifact cannot drift from model-visible JSON Schema because a
// private SDK registration field or a different Zod serializer behaves
// differently.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Client, InMemoryTransport } from "@modelcontextprotocol/client";

import { buildServer, registeredToolsFor } from "../src/server.ts";

import { fakeContext } from "./introspect-harness.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const outputPath = path.resolve(here, "..", "..", "docs", "mcp-tool-schemas.json");
const args = new Set(process.argv.slice(2));

const EXPECTED_TOOL_COUNT = 165;

async function listPublicTools() {
    const server = buildServer(fakeContext(), {
        discoveryEnv: { CLOCKIFY_MCP_TOOLS: "full" },
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "mcp-tool-schemas", version: "0.0.0" });
    await client.connect(clientTransport);

    try {
        const tools = (await client.listTools()).tools;
        if (!args.has("--build-cache")) return tools;
        // The client validator reorders schema keys. Cache the converter's
        // original output so warm and cold servers serialize identically.
        const registry = registeredToolsFor(server);
        return tools.map(({ name }) => ({
            name,
            inputSchema: registry.get(name).inputSchema["~standard"].jsonSchema.input({
                target: "draft-2020-12",
            }),
        }));
    } finally {
        await client.close();
        await server.close();
    }
}

function toolSchemas(listed) {
    if (listed.length !== EXPECTED_TOOL_COUNT) {
        throw new Error(
            `tool-schemas generator read ${listed.length} unique tools from tools/list (expected exactly ${EXPECTED_TOOL_COUNT}). ` +
                "buildServer() may have stopped registering tools; refusing to emit a silently incomplete manifest.",
        );
    }

    return listed
        .sort((left, right) => left.name.localeCompare(right.name))
        .map(({ name, inputSchema }) => ({
            name,
            paramCount: Object.keys(inputSchema.properties ?? {}).length,
            required: [...(inputSchema.required ?? [])].sort(),
            inputSchema,
        }));
}

function render(tools) {
    return `${JSON.stringify(
        {
            schemaVersion: 1,
            purpose:
                "Parameter-level JSON Schema for every registered MCP tool, captured from one public tools/list protocol result after enabling all registered handles for inventory. Complements docs/mcp-tool-manifest.json (tool metadata) with the actual model-visible accepted shape, for scripts/check-mcp-schema-parity.mjs.",
            generator: "mcp/scripts/generate-mcp-tool-schemas.mjs",
            toolCount: tools.length,
            tools,
        },
        null,
        2,
    )}\n`;
}

const tools = toolSchemas(await listPublicTools());
if (args.has("--build-cache")) {
    const cache = Object.fromEntries(tools.map(({ name, inputSchema }) => [name, inputSchema]));
    fs.writeFileSync(new URL("../dist/generated/tool-inputs.json", import.meta.url), JSON.stringify(cache));
    console.log(`Built input listings for ${tools.length} tools`);
    process.exit(0);
}
const content = render(tools);

if (args.has("--check")) {
    const current = fs.existsSync(outputPath) ? fs.readFileSync(outputPath, "utf8") : "";
    if (current !== content) {
        console.error("docs/mcp-tool-schemas.json is stale. Run `make mcp-tool-schemas`.");
        process.exit(1);
    }
    console.log("mcp tool schemas are current");
    process.exit(0);
}

if (args.has("--write")) {
    fs.writeFileSync(outputPath, content);
    console.log("wrote docs/mcp-tool-schemas.json");
    process.exit(0);
}

process.stdout.write(content);
