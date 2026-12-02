import assert from "node:assert/strict";
import { test } from "node:test";

import { evaluatePackage } from "./run.mjs";
import { PublishedArtifactError } from "../lib/published-artifact.mjs";

const SDK_PKG = {
    id: "sdk",
    registrySpec: "@apet97/clockify115-sdk@latest",
    candidateRoot: "/fake/wrapper",
};

function fakeArtifact() {
    return { packageDir: "/fake/unpacked/package", unpackedDir: "/fake/unpacked" };
}

test("evaluatePackage: matching surface + patch bump -> not blocked", async () => {
    const surface = { version: "5.0.1", subpaths: { ".": ["a", "b"] } };
    const result = await evaluatePackage(SDK_PKG, {
        ensureBuilt: () => {},
        fetchPublishedArtifact: async () => fakeArtifact(),
        linkNodeModules: () => {},
        extract: async (root) => (root === "/fake/unpacked/package" ? surface : { ...surface, version: "5.0.2" }),
    });
    assert.equal(result.ok, true);
    assert.equal(result.blocked, false);
    assert.equal(result.bumpClass, "patch");
});

test("evaluatePackage red-first: a breaking removal at patch bump is BLOCKED", async () => {
    const published = { version: "5.0.1", subpaths: { ".": ["a", "b"], "./gone": ["x"] } };
    const candidate = { version: "5.0.2", subpaths: { ".": ["a", "b"] } };
    const result = await evaluatePackage(SDK_PKG, {
        ensureBuilt: () => {},
        fetchPublishedArtifact: async () => fakeArtifact(),
        linkNodeModules: () => {},
        extract: async (root) => (root === "/fake/unpacked/package" ? published : candidate),
    });
    assert.equal(result.ok, true);
    assert.equal(result.blocked, true);
    assert.equal(result.bumpClass, "patch");
    assert.equal(result.violations.length, 1);
    assert.match(result.violations[0], /removes \[\.\/gone\]/);
    assert.match(result.violations[0], /requires a major bump/);
});

test("evaluatePackage: the SAME breaking removal at major bump is NOT blocked", async () => {
    const published = { version: "5.0.1", subpaths: { ".": ["a", "b"], "./gone": ["x"] } };
    const candidate = { version: "6.0.0", subpaths: { ".": ["a", "b"] } };
    const result = await evaluatePackage(SDK_PKG, {
        ensureBuilt: () => {},
        fetchPublishedArtifact: async () => fakeArtifact(),
        linkNodeModules: () => {},
        extract: async (root) => (root === "/fake/unpacked/package" ? published : candidate),
    });
    assert.equal(result.blocked, false);
    assert.equal(result.bumpClass, "major");
});

const unusedExtract = async () => {
    throw new Error("extract() should not have been called in this test");
};

test("evaluatePackage: registry-unreachable fails closed with an explicit message, does not throw", async () => {
    const result = await evaluatePackage(SDK_PKG, {
        ensureBuilt: () => {},
        extract: unusedExtract,
        fetchPublishedArtifact: async () => {
            throw new PublishedArtifactError("published-artifact: registry unreachable (simulated).", {
                code: "registry-unreachable",
            });
        },
    });
    assert.equal(result.ok, false);
    assert.match(result.fetchError, /registry unreachable/);
});

test("evaluatePackage: a non-PublishedArtifactError still throws (only the documented fail-closed shape is swallowed)", async () => {
    await assert.rejects(
        evaluatePackage(SDK_PKG, {
            ensureBuilt: () => {},
            extract: unusedExtract,
            fetchPublishedArtifact: async () => {
                throw new TypeError("something unrelated broke");
            },
        }),
        /something unrelated broke/,
    );
});

test("evaluatePackage: an extraction failure propagates (cleanup's own finally does not swallow it)", async () => {
    const result = evaluatePackage(SDK_PKG, {
        ensureBuilt: () => {},
        fetchPublishedArtifact: async () => fakeArtifact(),
        linkNodeModules: () => {},
        extract: async () => {
            throw new Error("extraction boom");
        },
    });
    await assert.rejects(result, /extraction boom/);
});

test("evaluatePackage: a package npm has never published is a first release with nothing to compare", async () => {
    const result = await evaluatePackage(SDK_PKG, {
        ensureBuilt: () => {},
        extract: unusedExtract,
        fetchPublishedArtifact: async () => {
            throw new PublishedArtifactError("published-artifact: no published package.", { code: "not-published" });
        },
    });
    assert.deepEqual(result, { id: "sdk", ok: true, firstRelease: true, violations: [] });
});
