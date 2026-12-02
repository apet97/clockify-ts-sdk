#!/usr/bin/env node
import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test, { describe } from "node:test";

import { runProcess } from "./lib/run-process.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const FIXTURE_INPUTS = ["package.json", "tsconfig.base.json", "spec", "scripts", "mcp/package.json", "mcp/tsconfig.json", "mcp/src", "mcp/scripts"];

function runChecker(cwd = root) {
    return runProcess(process.execPath, ["scripts/check-mcp-schema-parity.mjs"], { cwd });
}

async function inFixture(fn) {
    const fixture = await mkdtemp(path.join(tmpdir(), "mcp-schema-parity-"));
    try {
        await Promise.all(FIXTURE_INPUTS.map((input) => cp(path.join(root, input), path.join(fixture, input), { recursive: true })));
        await symlink(path.join(root, "node_modules"), path.join(fixture, "node_modules"), "dir");
        return await fn(fixture);
    } finally {
        await rm(fixture, { recursive: true, force: true });
    }
}

describe("MCP schema parity check", { concurrency: true }, () => {
    test("MCP schema parity check passes against the real repo", async () => {
        const result = await runChecker();
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
        assert.match(result.stdout, /MCP schema parity check passed/);
    });

    test("MCP schema parity check passes against an unedited fixture copy, so a red in an edited copy comes from its edit", () => inFixture(async (fixture) => {
        const result = await runChecker(fixture);
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
        assert.match(result.stdout, /MCP schema parity check passed/);
    }));

    test("MCP schema parity check reds when a new z.preprocess coercion helper is added without a license", () => inFixture(async (fixture) => {
        const argShapesPath = path.join(fixture, "mcp", "src", "arg-shapes.ts");
        const clientsPath = path.join(fixture, "mcp", "src", "tools", "clients.ts");
        const originalArgShapes = await readFile(argShapesPath, "utf8");
        const originalClients = await readFile(clientsPath, "utf8");

        const needle = "export function zStringList<S extends z.ZodType = z.ZodArray<z.ZodString>>(";
        assert.ok(originalArgShapes.includes(needle));
        const newHelper = [
            "export function zBooleanLike<S extends z.ZodType = z.ZodBoolean>(schema?: S): z.ZodType<z.output<S>> {",
            "    const inner = (schema ?? z.boolean()) as S;",
            "    return z.preprocess((value) => value, inner);",
            "}",
            "",
            needle,
        ].join("\n");
        const mutatedArgShapes = originalArgShapes.replace(needle, newHelper);
        assert.notEqual(mutatedArgShapes, originalArgShapes);

        const mutatedClients = originalClients
            .replace(
                'import { zNumberLike } from "../arg-shapes.js";',
                'import { zBooleanLike, zNumberLike } from "../arg-shapes.js";',
            )
            .replace("archived: z.boolean().optional(),", "archived: zBooleanLike(z.boolean()).optional(),");
        assert.notEqual(mutatedClients, originalClients);

        await writeFile(argShapesPath, mutatedArgShapes);
        await writeFile(clientsPath, mutatedClients);
        const result = await runChecker(fixture);
        assert.notEqual(result.status, 0, `${result.stdout}\n${result.stderr}`);
        assert.match(result.stdout + result.stderr, /zBooleanLike, but no widened-type license covers it/);
    }));

    test("MCP schema parity check reds (rot) when a licensed helper's definition is deleted", () => inFixture(async (fixture) => {
        const argShapesPath = path.join(fixture, "mcp", "src", "arg-shapes.ts");
        const original = await readFile(argShapesPath, "utf8");
        const match = /export function zNumberLike[\s\S]*?\n\}\n/.exec(original);
        assert.ok(match, "zNumberLike definition must be present to mutate");
        const mutated = original.replace(match[0], "");
        assert.notEqual(mutated, original);

        await writeFile(argShapesPath, mutated);
        const result = await runChecker(fixture);
        assert.notEqual(result.status, 0, `${result.stdout}\n${result.stderr}`);
        assert.match(result.stdout + result.stderr, /claims zNumberLike is exported .* but it is not -- delete the entry or fix the anchor \(rot\)/);
    }));

    test("MCP schema parity check reds when spec/surface/mcp-tool-schemas.json is stale", () => inFixture(async (fixture) => {
        const schemasPath = path.join(fixture, "spec", "surface", "mcp-tool-schemas.json");
        const original = await readFile(schemasPath, "utf8");
        const mutated = original.replace('"toolCount":', '"toolCount_STALE_MARKER":');
        assert.notEqual(mutated, original);
        await writeFile(schemasPath, mutated);
        const result = await runChecker(fixture);
        assert.notEqual(result.status, 0, `${result.stdout}\n${result.stderr}`);
        assert.match(result.stdout + result.stderr, /spec\/surface\/mcp-tool-schemas\.json is stale/);
    }));

    test("MCP schema parity check reds when an MCP tool gains an unlicensed extra param", () => inFixture(async (fixture) => {
        const schemasPath = path.join(fixture, "spec", "surface", "mcp-tool-schemas.json");
        const original = await readFile(schemasPath, "utf8");
        const schemas = JSON.parse(original);
        const tagsList = schemas.tools.find((tool) => tool.name === "clockify_tags_list");
        assert.ok(tagsList, "clockify_tags_list must exist in spec/surface/mcp-tool-schemas.json");
        tagsList.inputSchema.properties.debugFlag = { type: "boolean" };
        const mutated = `${JSON.stringify(schemas, null, 2)}\n`;
        assert.notEqual(mutated, original);

        await writeFile(schemasPath, mutated);
        const result = await runChecker(fixture);
        assert.notEqual(result.status, 0, `${result.stdout}\n${result.stderr}`);
        assert.match(
            result.stdout + result.stderr,
            /getWorkspacesWorkspaceIdTags -> clockify_tags_list: MCP param "debugFlag" is not in the SDK .* has no extra-param license/,
        );
    }));

    test("MCP schema parity check reds (rot) when an extra-param license's param no longer diverges on any member", () => inFixture(async (fixture) => {
        const licensesPath = path.join(fixture, "spec", "surface", "surface-divergence-licenses.json");
        const original = await readFile(licensesPath, "utf8");
        const licenses = JSON.parse(original);
        const groupsEntry = licenses.entries.find(
            (entry) => entry.kind === "extra-param" && entry.operationIds?.includes("filterWorkspaceUsers"),
        );
        assert.ok(groupsEntry, "filterWorkspaceUsers extra-param entry must exist");
        groupsEntry.extraParams.push("thisParamWasNeverReal");
        const mutated = `${JSON.stringify(licenses, null, 2)}\n`;
        assert.notEqual(mutated, original);

        await writeFile(licensesPath, mutated);
        const result = await runChecker(fixture);
        assert.notEqual(result.status, 0, `${result.stdout}\n${result.stderr}`);
        assert.match(
            result.stdout + result.stderr,
            /licenses param "thisParamWasNeverReal", but no member operation still measures it as divergent \(rot/,
        );
    }));
});
