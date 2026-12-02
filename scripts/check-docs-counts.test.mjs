import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.join(root, "scripts", "check-docs-counts.mjs");

function stale(text, from, to) {
    const next = text.replaceAll(from, to);
    assert.notEqual(
        next,
        text,
        `fixture string ${JSON.stringify(from)} no longer appears in the corpus. ` +
            "The surface count moved; update this fixture to the current value.",
    );
    return next;
}

async function createFixture() {
    const fixtureRoot = await mkdtemp(path.join(os.tmpdir(), "clockify-doc-counts-"));
    const contract = JSON.parse(await readFile(path.join(root, "scripts", "contracts", "docs-counts-contract.json"), "utf8"));
    const files = new Set([
        "scripts/contracts/docs-counts-contract.json",
        "spec/surface/openapi-operations.json",
        "spec/surface/operation-parity.json",
        "spec/surface/mcp-tools.json",
        "spec/surface/product-surface.json",
        "spec/surface/cli-commands.json",
        "spec/surface/sdk-public-api.json",
        "spec/corrected/clockify.corrected.openapi.yaml",
        ...(contract.derivedClaims ?? []).map((entry) => entry.path),
    ]);
    for (const relative of files) {
        const source = path.join(root, relative);
        const target = path.join(fixtureRoot, relative);
        await mkdir(path.dirname(target), { recursive: true });
        await cp(source, target);
    }
    for (const entry of contract.derivedClaims ?? []) {
        for (const claim of entry.claims ?? []) {
            if (typeof claim.sourceDir !== "string") continue;
            await cp(path.join(root, claim.sourceDir), path.join(fixtureRoot, claim.sourceDir), { recursive: true });
        }
    }
    return fixtureRoot;
}

async function runFixture(fixtureRoot) {
    return new Promise((resolve) => {
        execFile("node", [script, "--root", fixtureRoot], { cwd: fixtureRoot }, (error, stdout, stderr) => {
            resolve({ code: error?.code ?? 0, stdout, stderr });
        });
    });
}

async function withFixture(mutator) {
    const fixtureRoot = await createFixture();
    try {
        await mutator(fixtureRoot);
        return await runFixture(fixtureRoot);
    } finally {
        await rm(fixtureRoot, { recursive: true, force: true });
    }
}

test("docs-counts accepts the current derived active claims", async () => {
    const result = await withFixture(async () => {});
    assert.equal(result.code, 0, result.stderr);
});

test("docs-counts rejects a stale README operation count", async () => {
    const result = await withFixture(async (fixtureRoot) => {
        const file = path.join(fixtureRoot, "docs/README.md");
        const text = await readFile(file, "utf8");
        await writeFile(file, stale(text, "All 175 operations", "All 174 operations"));
    });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /derived current claim/);
});

test("docs-counts rejects a stale README tool count", async () => {
    const result = await withFixture(async (fixtureRoot) => {
        const file = path.join(fixtureRoot, "README.md");
        const text = await readFile(file, "utf8");
        await writeFile(
            file,
            stale(text, "165 MCP tools", "146 MCP tools"),
        );
    });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /derived current claim/);
});

test("docs-counts rejects a stale mcp/README tool count", async () => {
    const result = await withFixture(async (fixtureRoot) => {
        const file = path.join(fixtureRoot, "mcp/README.md");
        const text = await readFile(file, "utf8");
        await writeFile(file, stale(text, "165 tools:", "146 tools:"));
    });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /derived current claim/);
});

test("docs-counts rejects a stale wrapper/README operation count", async () => {
    const result = await withFixture(async (fixtureRoot) => {
        const file = path.join(fixtureRoot, "wrapper/README.md");
        const text = await readFile(file, "utf8");
        await writeFile(file, stale(text, "all 175 operations", "all 174 operations"));
    });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /derived current claim/);
});
