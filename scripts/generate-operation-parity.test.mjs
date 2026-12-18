#!/usr/bin/env node
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { namingProblems } from "./lib/operation-parity-contract.mjs";
import { goMcpSource, withoutGoMcpProvenance } from "./lib/operation-parity-provenance.mjs";
import {
    candidateTools,
    methodAliasKeys,
    methodSourceFor,
    rawGroupFor,
    resourceAliases,
    toSnake,
} from "./lib/operation-parity-aliases.mjs";
import { cliLeafByClientPath, scanCliLeafCallSites } from "./lib/operation-parity-cli.mjs";

const naming = () => ({
    inventory: {
        operationCount: 2,
        operations: [
            { operationId: "createTag", method: "POST", path: "/tags", sdkGroup: "tags", sdkMethod: "create" },
            { operationId: "upload", method: "PUT", path: "/files", sdkGroup: null, sdkMethod: null },
        ],
    },
    receipt: {
        ok: true,
        operationCount: 2,
        operations: [
            { operationId: "createTag", httpMethod: "POST", path: "/tags", resource: "tags", methodName: "create" },
            { operationId: "upload", httpMethod: "PUT", path: "/files", resource: "files", methodName: "upload" },
        ],
    },
    classifications: [{ operationId: "upload", generatedGroup: "files", generatedMethod: "upload" }],
});

const namingCases = {
    "everything agrees": [() => {}],
    "a failed codegen run": [({ receipt }) => (receipt.ok = false), "codegen receipt: not ok"],
    "an inventory count that is off": [
        ({ inventory }) => (inventory.operationCount = 3),
        "inventory: operationCount is 3, but there are 2 rows",
    ],
    "a receipt count that is off": [
        ({ receipt }) => (receipt.operationCount = 1),
        "receipt: operationCount is 1, but there are 2 rows",
    ],
    "an operation that is listed twice": [
        ({ inventory }) => (inventory.operationCount = inventory.operations.push(inventory.operations[0])),
        "createTag: duplicate inventory rows",
    ],
    "an operation that is generated twice": [
        ({ receipt }) => (receipt.operationCount = receipt.operations.push(receipt.operations[0])),
        "createTag: duplicate receipt rows",
    ],
    "an operation that is classified twice": [
        ({ classifications }) => classifications.push(classifications[0]),
        "upload: duplicate classification rows",
    ],
    "an operation that is not generated": [
        ({ receipt }) => {
            receipt.operationCount = 1;
            receipt.operations.pop();
        },
        "upload: not in the codegen receipt",
    ],
    "a generated method without an operation": [
        ({ inventory, classifications }) => {
            inventory.operationCount = 1;
            inventory.operations.pop();
            classifications.pop();
        },
        "upload: receipt row without an operation",
    ],
    "a classification without an operation": [
        ({ classifications }) => classifications.push({ ...classifications[0], operationId: "gone" }),
        "gone: classification row without an operation",
    ],
    "a new operation without a classification": [
        ({ classifications }) => classifications.pop(),
        "upload: operationId-derived without a reviewed classification",
        "upload: generated as client.files.upload, must be client.undefined.undefined",
    ],
    "a classified operation that the spec names": [
        ({ inventory }) => Object.assign(inventory.operations[1], { sdkGroup: "files", sdkMethod: "upload" }),
        "upload: the spec names it, but it is classified as operationId-derived",
    ],
    "half a name in the spec": [
        ({ inventory }) => (inventory.operations[1].sdkGroup = "files"),
        "upload: the spec names only a group or only a method",
    ],
    "a generated name that differs from the spec": [
        ({ receipt }) => (receipt.operations[0].methodName = "add"),
        "createTag: generated as client.tags.add, must be client.tags.create",
    ],
    "a generated name that differs from its classification": [
        ({ receipt }) => (receipt.operations[1].resource = "images"),
        "upload: generated as client.images.upload, must be client.files.upload",
    ],
    "another method": [
        ({ receipt }) => (receipt.operations[0].httpMethod = "PUT"),
        "createTag: the receipt has PUT /tags, the spec has POST /tags",
    ],
    "another path": [
        ({ receipt }) => (receipt.operations[0].path = "/tag"),
        "createTag: the receipt has POST /tag, the spec has POST /tags",
    ],
};
for (const [name, [change, ...problems]] of Object.entries(namingCases)) {
    test(`naming: ${name}`, () => {
        const input = naming();
        change(input);
        assert.deepEqual(namingProblems(input), problems);
    });
}

function goMcpFixture(overrides) {
    return JSON.stringify({
        sources: {
            goMcp: {
                path: "../GOCLMCP/docs/tool-catalog.json",
                catalogPresent: true,
                carriedForward: false,
                carriedFromVerifiedAt: "2026-08-10",
                ...overrides,
            },
        },
        unrelated: "content stays untouched",
    });
}

test("withoutGoMcpProvenance treats catalogPresent/carriedForward as environment noise", () => {
    const committed = goMcpFixture({ catalogPresent: true, carriedForward: false });
    const ciComputed = goMcpFixture({ catalogPresent: false, carriedForward: true });
    assert.equal(withoutGoMcpProvenance(committed), withoutGoMcpProvenance(ciComputed));
});

test("withoutGoMcpProvenance still catches a hand-forged carriedFromVerifiedAt", () => {
    const committed = goMcpFixture({ carriedFromVerifiedAt: "2026-08-10" });
    const forged = goMcpFixture({ carriedFromVerifiedAt: "2020-01-01" });
    assert.notEqual(withoutGoMcpProvenance(committed), withoutGoMcpProvenance(forged));
});

test("withoutGoMcpProvenance passes through non-goMcp content and malformed JSON unchanged", () => {
    assert.equal(withoutGoMcpProvenance(""), "");
    assert.equal(withoutGoMcpProvenance("not json"), "not json");
    const noGoMcp = JSON.stringify({ sources: {} });
    assert.equal(withoutGoMcpProvenance(noGoMcp), `${JSON.stringify({ sources: {} }, null, 2)}\n`);
});

test("checking on a later day preserves the verified date but still checks the sibling catalog", () => {
    const pin = { verifiedAt: "2026-08-10", byOperation: { createTag: "clockify_create_tag" } };
    const catalog = { tools: [{ name: "clockify_create_tag" }] };
    const today = "2026-08-17";
    const source = goMcpSource(pin, catalog, false, today);
    assert.equal(source.verifiedAt, "2026-08-10");
    assert.equal(source.lookup("createTag", ["clockify_create_tag"]), "clockify_create_tag");
    assert.equal(source.lookup("createTag", ["alternative"]), null);
    assert.equal(goMcpSource(pin, catalog, true, today).verifiedAt, today);
    const changed = goMcpSource(pin, { tools: [] }, false, today);
    assert.equal(changed.lookup("createTag", ["clockify_create_tag"]), null);
    assert.throws(() => changed.lookup("createTag", [], "clockify_create_tag"), /Missing Go tool/);
    for (const write of [true, false]) {
        const saved = goMcpSource(pin, undefined, write, today);
        assert.equal(saved.verifiedAt, "2026-08-10");
        assert.equal(saved.lookup("createTag", []), "clockify_create_tag");
        assert.equal(saved.lookup("unverified", ["clockify_create_tag"]), null);
        assert.equal(saved.lookup("toString", []), null);
    }
    for (const verifiedAt of ["2026-09-01", "2026-02-31", "", null]) {
        assert.throws(() => goMcpSource({ ...pin, verifiedAt }, catalog, false, today), /verification date/);
    }
});

test("the checked-in parity report matches its independent dated Go selection", () => {
    const read = name => JSON.parse(readFileSync(new URL("../spec/surface/" + name + ".json", import.meta.url), "utf8"));
    const { sources, operations } = read("operation-parity");
    const record = read("go-mcp-verification");
    assert.equal(sources.goMcp.carriedFromVerifiedAt, record.verifiedAt);
    assert.deepEqual(record.byOperation, Object.fromEntries(operations.filter(op => op.goMcp).map(op => [op.operationId, op.goMcp])));
});

function realInventoryOperations() {
    const doc = JSON.parse(
        readFileSync(new URL("../spec/surface/openapi-operations.json", import.meta.url), "utf8"),
    );
    return doc.operations ?? [];
}

function realManifestToolNames() {
    const doc = JSON.parse(
        readFileSync(new URL("../spec/surface/mcp-tool-manifest.json", import.meta.url), "utf8"),
    );
    return new Set((doc.tools ?? []).map((tool) => tool.name).filter(Boolean));
}

test("every resourceAliases key is reachable from a real operation's SDK group", () => {
    const rawGroups = new Set(realInventoryOperations().map((op) => rawGroupFor(op)));
    for (const key of resourceAliases.keys()) {
        assert.ok(
            rawGroups.has(key),
            `resourceAliases key ${JSON.stringify(key)} matches no real operation's SDK group -- dead alias`,
        );
    }
});

test("every methodAliases key is reachable from a real operation's SDK method", () => {
    const methodSnakes = new Set(
        realInventoryOperations().map((op) => toSnake(methodSourceFor(op))),
    );
    for (const key of methodAliasKeys) {
        assert.ok(
            methodSnakes.has(key),
            `methodAliases key ${JSON.stringify(key)} matches no real operation's SDK method -- dead alias`,
        );
    }
});

test("every resourceAliases target produces a candidate tool name that exists in the real manifest", () => {
    const ops = realInventoryOperations();
    const tools = realManifestToolNames();
    for (const [key, target] of resourceAliases) {
        const matching = ops.filter((op) => rawGroupFor(op) === key);
        const hit = matching.some((op) => candidateTools(op).some((name) => tools.has(name)));
        assert.ok(
            hit,
            `resourceAliases ${JSON.stringify(key)} -> ${JSON.stringify(target)} produces no candidate ` +
                "tool name present in spec/surface/mcp-tool-manifest.json",
        );
    }
});

test("every methodAliases key produces a candidate tool name that exists in the real manifest", () => {
    const ops = realInventoryOperations();
    const tools = realManifestToolNames();
    for (const key of methodAliasKeys) {
        const matching = ops.filter((op) => toSnake(methodSourceFor(op)) === key);
        const hit = matching.some((op) => candidateTools(op).some((name) => tools.has(name)));
        assert.ok(
            hit,
            `methodAliases key ${JSON.stringify(key)} produces no candidate tool name present in ` +
                "spec/surface/mcp-tool-manifest.json",
        );
    }
});

test("cliLeafByClientPath: the FIRST leaf in array order wins when multiple leaves call the same client path", () => {
    const byClientPath = cliLeafByClientPath([
        { path: "tags update", calls: ["client.tags.get", "client.tags.update"] },
        { path: "tags delete", calls: ["client.tags.get", "client.tags.update", "client.tags.delete"] },
    ]);
    assert.equal(byClientPath.get("client.tags.get"), "tags update");
    assert.equal(byClientPath.get("client.tags.update"), "tags update");
    assert.equal(byClientPath.get("client.tags.delete"), "tags delete");
    assert.equal(byClientPath.get("client.tags.list"), undefined);
});

test("cliLeafByClientPath: an empty rows array produces an empty map", () => {
    assert.equal(cliLeafByClientPath([]).size, 0);
});

test("scanCliLeafCallSites: parses subprocess JSON stdout into rows", () => {
    const rows = scanCliLeafCallSites({
        root: "/unused",
        spawnImpl: () => ({
            status: 0,
            stdout: JSON.stringify([{ path: "tags list", calls: ["client.tags.list"] }]),
            stderr: "",
        }),
    });
    assert.deepEqual(rows, [{ path: "tags list", calls: ["client.tags.list"] }]);
});

test("scanCliLeafCallSites: throws with the subprocess's stderr when introspection fails", () => {
    assert.throws(
        () =>
            scanCliLeafCallSites({
                root: "/unused",
                spawnImpl: () => ({ status: 1, stdout: "", stderr: "boom" }),
            }),
        /introspection failed: boom/,
    );
});

test("REAL cli/src/commands/*.ts: every leaf makes a client call or carries a cliLeafExclusions entry", () => {
    const root = new URL("..", import.meta.url).pathname;
    const rows = scanCliLeafCallSites({ root });
    const overrides = JSON.parse(
        readFileSync(new URL("../spec/surface/operation-parity-overrides.json", import.meta.url), "utf8"),
    );
    const exclusions = new Set((overrides.cliLeafExclusions ?? []).map((entry) => entry.path));
    for (const row of rows) {
        if (row.calls.length === 0) {
            assert.ok(
                exclusions.has(row.path),
                `CLI leaf ${JSON.stringify(row.path)} makes no client.<resource>.<method> call and has ` +
                    "no cliLeafExclusions entry",
            );
        }
    }
});

test("REAL spec/surface/operation-parity.json: every non-null cli field names a leaf that really calls that operation's sdk clientPath", () => {
    const root = new URL("..", import.meta.url).pathname;
    const rows = scanCliLeafCallSites({ root });
    const callsByLeaf = new Map(rows.map((row) => [row.path, new Set(row.calls)]));
    const parity = JSON.parse(
        readFileSync(new URL("../spec/surface/operation-parity.json", import.meta.url), "utf8"),
    );
    let checked = 0;
    for (const op of parity.operations) {
        if (!op.cli) continue;
        checked += 1;
        const calls = callsByLeaf.get(op.cli);
        assert.ok(calls, `spec/surface/operation-parity.json cites CLI leaf ${JSON.stringify(op.cli)} which does not exist`);
        assert.ok(
            calls.has(op.sdk),
            `spec/surface/operation-parity.json says CLI leaf ${JSON.stringify(op.cli)} covers ` +
                `${op.operationId} (${op.sdk}), but that leaf's real calls are ${JSON.stringify([...calls])}`,
        );
    }
    assert.ok(checked > 0, "expected at least one operation with a non-null cli field");
});
