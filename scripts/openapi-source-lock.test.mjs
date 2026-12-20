import assert from "node:assert/strict";
import { test } from "node:test";

import { validateOpenApiSourceLockShape } from "./lib/openapi-source-lock.mjs";

const VALID_LOCK = Object.freeze({
    repositoryUrl: "https://github.com/example-org/example-openapi",
    commit: "0".repeat(40),
    sourcePath: "openapi/clockify.yaml",
    sourceBytes: 12345,
    sourceSha256: "1".repeat(64),
    composerPath: "tools/gen-openapi.rb",
    composerSha256: "2".repeat(64),
    approvedBy: "Jane Reviewer",
    approvedAt: "2026-07-26T00:00:00Z",
});

function withField(overrides) {
    const clone = { ...VALID_LOCK, ...overrides };
    for (const key of Object.keys(overrides)) {
        if (overrides[key] === undefined) delete clone[key];
    }
    return clone;
}

// Each row: what the test rejects, the field override, and the error prefix it must produce.
const REJECTIONS = [
    ["an absolute composerPath", { composerPath: "/etc/passwd" }, "composerPath"],
    ["a non-HTTPS-GitHub repository URL", { repositoryUrl: "git@github.com:example-org/example-openapi.git" }, "repositoryUrl"],
    ["a local-path repository URL", { repositoryUrl: "/Users/15x/Downloads/WORKING/addons-me/GOCLMCP" }, "repositoryUrl"],
    ["the branch name main as a commit", { commit: "main" }, "commit"],
    ["a short SHA as a commit", { commit: "0123abcd" }, "commit"],
    ["a tag-shaped commit", { commit: "v1.2.3" }, "commit"],
    ["an absolute source path", { sourcePath: "/etc/passwd" }, "sourcePath"],
    ["a parent-traversal source path", { sourcePath: "../../etc/passwd" }, "sourcePath"],
    ["a zero byte count", { sourceBytes: 0 }, "sourceBytes"],
    ["a negative byte count", { sourceBytes: -12 }, "sourceBytes"],
    ["a non-integer byte count", { sourceBytes: 12.5 }, "sourceBytes"],
    ["a placeholder commit value", { commit: "TODO-fill-in-real-commit-sha-please-40chars" }, "commit"],
    ["a placeholder approvedBy value", { approvedBy: "CHANGEME" }, "approvedBy"],
    ["a placeholder-bracketed source path", { sourcePath: "<paste-real-path-here>" }, "sourcePath"],
    ["supplying both composer pin forms at once", { composerVersion: "1.0.0" }, "composer"],
    ["supplying neither composer form", { composerSha256: undefined }, "composer"],
    ["an unparseable approvedAt", { approvedAt: "not-a-date" }, "approvedAt"],
    ["a wrong-length source SHA-256", { sourceSha256: "abcd" }, "sourceSha256"],
    ["a non-hex source SHA-256", { sourceSha256: "z".repeat(64) }, "sourceSha256"],
];
for (const [label, overrides, prefix] of REJECTIONS) {
    test(`rejects ${label}`, () => {
        const errors = validateOpenApiSourceLockShape(withField(overrides));
        assert.ok(
            errors.some((message) => message.startsWith(`${prefix}:`)),
            `expected ${prefix} error, got: ${JSON.stringify(errors)}`,
        );
    });
}

for (const [label, field] of [["composerPath", "composerPath"], ["repository URL", "repositoryUrl"]]) {
    test(`rejects a missing ${label}`, () => {
        const errors = validateOpenApiSourceLockShape(withField({ [field]: undefined }));
        assert.ok(
            errors.includes(`missing required field: ${field}`),
            `expected missing-field error, got: ${JSON.stringify(errors)}`,
        );
    });
}

test("accepts a well-formed shape (composerSha256 form)", () => {
    assert.deepEqual(validateOpenApiSourceLockShape(VALID_LOCK), []);
});

test("accepts a well-formed shape (composerVersion form)", () => {
    const candidate = withField({
        composerSha256: undefined,
        composerVersion: "1.4.0",
    });
    assert.deepEqual(validateOpenApiSourceLockShape(candidate), []);
});

test("rejects an unknown field", () => {
    const candidate = { ...VALID_LOCK, extraField: "unexpected" };
    const errors = validateOpenApiSourceLockShape(candidate);
    assert.ok(
        errors.includes("unknown field: extraField"),
        `expected unknown-field error, got: ${JSON.stringify(errors)}`,
    );
});

test("rejects a non-object candidate", () => {
    assert.deepEqual(validateOpenApiSourceLockShape("not-an-object"), ["lock must be a JSON object"]);
    assert.deepEqual(validateOpenApiSourceLockShape(null), ["lock must be a JSON object"]);
    assert.deepEqual(validateOpenApiSourceLockShape([1, 2, 3]), ["lock must be a JSON object"]);
});

