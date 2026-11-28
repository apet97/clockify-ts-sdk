/**
 * The stateless category taxonomy in src/tools/discovery.ts is a runtime
 * mirror of `domainGroups` in docs/mcp-tools.json, and the search tools that
 * rank over it bound their query length.
 */
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import { MAX_SEARCH_QUERY_LENGTH } from "../src/agent-docs/search.js";
import type { Context } from "../src/client.js";
import { buildServer, registeredToolsFor } from "../src/server.js";
import {
    ALWAYS_ADVERTISED_TOOLS,
    parseToolCategories,
    toolTaxonomyFor,
} from "../src/tools/discovery.js";

import { connectServer } from "./harness.js";

const CONTEXT = { workspaceId: "ws-categories", client: {} } as unknown as Context;

interface DomainGroup {
    resourceGroup: string;
    count: number;
}

const DOCS = JSON.parse(
    readFileSync(new URL("../../docs/mcp-tools.json", import.meta.url), "utf8"),
) as { domainGroups: DomainGroup[] };

function domainToolNames(): string[] {
    return [...registeredToolsFor(buildServer(CONTEXT)).keys()].filter(
        (name) => !ALWAYS_ADVERTISED_TOOLS.includes(name),
    );
}

describe("tool category taxonomy", () => {
    it("classifies every domain tool into exactly one documented resource group", () => {
        const counts = new Map<string, number>();
        for (const name of domainToolNames()) {
            const taxonomy = toolTaxonomyFor(name);
            expect(taxonomy, name).toBeDefined();
            counts.set(taxonomy!.group, (counts.get(taxonomy!.group) ?? 0) + 1);
        }
        expect(Object.fromEntries([...counts].sort())).toEqual(
            Object.fromEntries(
                DOCS.domainGroups
                    .map((group) => [group.resourceGroup, group.count] as const)
                    .sort(),
            ),
        );
    });

    // A name that is also a category (for example "projects") selects the
    // whole category, which always contains the group of the same name.
    it("selects every documented resource group by its own name", () => {
        for (const { resourceGroup } of DOCS.domainGroups) {
            const selection = parseToolCategories(resourceGroup);
            expect(selection, resourceGroup).toBeInstanceOf(Set);
            expect(selection as ReadonlySet<string>, resourceGroup).toContain(resourceGroup);
        }
    });

    it("leaves workflow tools unclassified so filtering never hides them", () => {
        for (const name of ALWAYS_ADVERTISED_TOOLS) {
            expect(toolTaxonomyFor(name), name).toBeUndefined();
        }
    });
});

describe("search query bounds", () => {
    let close = async () => {};
    afterEach(async () => close());

    it.each([
        ["clockify_docs_search", "query"],
        ["clockify_operation_guide", "task"],
        ["clockify_operation_guide", "operation"],
        ["clockify_operation_guide", "tool"],
    ])("rejects an over-long %s %s before ranking", async (tool, field) => {
        const connection = await connectServer(CONTEXT);
        close = connection.close;
        const { tools } = await connection.client.listTools();
        const schema = tools.find((candidate) => candidate.name === tool)?.inputSchema as {
            properties: Record<string, { maxLength?: number }>;
        };
        expect(schema.properties[field]?.maxLength).toBe(MAX_SEARCH_QUERY_LENGTH);

        const accepted = await connection.client.callTool({
            name: tool,
            arguments: { [field]: "invoice ".repeat(62) },
        });
        expect(accepted.isError, tool).not.toBe(true);
        const rejected = await connection.client.callTool({
            name: tool,
            arguments: { [field]: "x".repeat(MAX_SEARCH_QUERY_LENGTH + 1) },
        });
        expect(rejected.isError).toBe(true);
        expect(JSON.stringify(rejected.content)).toMatch(/Input validation error/u);
    });

    it("bounds clockify_tools_search too", async () => {
        const connection = await connectServer(CONTEXT);
        close = connection.close;
        const handle = registeredToolsFor(
            buildServer(CONTEXT, { discoveryEnv: { CLOCKIFY_MCP_DISCOVERY: "1" } }),
        ).get("clockify_tools_search");
        const parsed = await handle?.inputSchema?.["~standard"].validate({
            query: "x".repeat(MAX_SEARCH_QUERY_LENGTH + 1),
        });
        expect(parsed?.issues?.length).toBeGreaterThan(0);
        const ok = await handle?.inputSchema?.["~standard"].validate({ query: "start a timer" });
        expect(ok?.issues).toBeUndefined();
    });
});
