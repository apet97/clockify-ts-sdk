import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
    buildVerifiedSdkArtifact,
    captureCampaignInputSnapshot,
    runChildWithGracefulTermination,
    sameArtifact,
    sameHashes,
    sanitizedOutput,
    validateTrackedBaseline,
    writeByteSnapshot,
} from "./run-live-evidence-campaign.mjs";
import { terminateProcessTree } from "./orchestrator.mjs";

async function whenReady(marker, run) {
    let settled = false;
    run.then(() => (settled = true), () => (settled = true));
    while (!settled && !fs.existsSync(marker)) await new Promise((resolve) => setImmediate(resolve));
}

test("byte snapshots contain only the supplied immutable bytes", () => {
    const destination = fs.mkdtempSync(path.join(os.tmpdir(), "live-campaign-snapshot-"));
    const source = Buffer.from("first");
    try {
        writeByteSnapshot(destination, new Map([["nested/input.txt", source]]));
        source.fill("x");

        assert.equal(fs.readFileSync(path.join(destination, "nested/input.txt"), "utf8"), "first");
        assert.deepEqual(fs.readdirSync(destination), ["nested"]);
    } finally {
        fs.rmSync(destination, { recursive: true, force: true });
    }
});

test("byte snapshots reject traversal and non-byte inputs", () => {
    const destination = fs.mkdtempSync(path.join(os.tmpdir(), "live-campaign-snapshot-"));
    try {
        assert.throws(
            () => writeByteSnapshot(destination, new Map([["../escape", Buffer.from("x")]])),
            (error) => error?.code === "live_campaign_snapshot_input_invalid",
        );
        assert.throws(
            () => writeByteSnapshot(destination, new Map([["input", "not bytes"]])),
            (error) => error?.code === "live_campaign_snapshot_input_invalid",
        );
    } finally {
        fs.rmSync(destination, { recursive: true, force: true });
    }
});

test("snapshot equality binds both input hashes and SDK artifact identity", () => {
    const inputs = { fingerprint: "a", hashes: { one: "1", two: "2" } };
    const artifact = { root: "wrapper/dist", sha256: "b", fileCount: 2 };

    assert.equal(sameHashes(inputs, structuredClone(inputs)), true);
    assert.equal(sameHashes(inputs, { ...inputs, fingerprint: "changed" }), false);
    assert.equal(sameArtifact(artifact, structuredClone(artifact)), true);
    assert.equal(sameArtifact(artifact, { ...artifact, fileCount: 3 }), false);
});

test("SDK build rejects campaign inputs that change during the build", () => {
    const sourceRoot = fs.mkdtempSync(path.join(os.tmpdir(), "live-campaign-inputs-"));
    const inputPath = path.join(sourceRoot, "input.txt");
    fs.writeFileSync(inputPath, "before");
    try {
        assert.throws(
            () =>
                buildVerifiedSdkArtifact({
                    captureInputs: () =>
                        captureCampaignInputSnapshot(sourceRoot, ["input.txt"]),
                    build: () => fs.writeFileSync(inputPath, "after"),
                    hashArtifact: () => ({
                        root: "wrapper/dist",
                        sha256: "a".repeat(64),
                        fileCount: 1,
                    }),
                }),
            (error) => error?.code === "live_campaign_inputs_changed_during_build",
        );
    } finally {
        fs.rmSync(sourceRoot, { recursive: true, force: true });
    }
});

test("worker timeout requests graceful cleanup before exit", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const destination = fs.mkdtempSync(path.join(os.tmpdir(), "live-campaign-worker-"));
    const ready = path.join(destination, "ready");
    const cleanupMarker = path.join(destination, "cleanup-ran");
    const run = runChildWithGracefulTermination(
        process.execPath,
        [
            "-e",
            `const fs = require("node:fs");
process.on("SIGTERM", () => {
  fs.writeFileSync(process.argv[2], "cleanup");
  setTimeout(() => process.exit(17), 20);
});
fs.writeFileSync(process.argv[1], "ready");
setInterval(() => {}, 1_000);`,
            ready,
            cleanupMarker,
        ],
        {
            timeoutMs: 200,
            cleanupGraceMs: 1_000,
            maxBufferBytes: 1_024,
            forwardSignals: false,
        },
    );
    try {
        await whenReady(ready, run);
        t.mock.timers.tick(200);
        const result = await run;

        assert.equal(result.timedOut, true);
        assert.equal(result.forced, false);
        assert.equal(result.status, 17);
        assert.equal(fs.readFileSync(cleanupMarker, "utf8"), "cleanup");
    } finally {
        t.mock.timers.tick(1_200);
        await run;
        fs.rmSync(destination, { recursive: true, force: true });
    }
});

test("worker receives a bounded hard kill only after ignoring the cleanup grace window", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const destination = fs.mkdtempSync(path.join(os.tmpdir(), "live-campaign-worker-"));
    const ready = path.join(destination, "ready");
    const signals = [];
    const run = runChildWithGracefulTermination(
        process.execPath,
        [
            "-e",
            `process.on("SIGTERM", () => {});
require("node:fs").writeFileSync(process.argv[1], "ready");
setInterval(() => {}, 1_000);`,
            ready,
        ],
        {
            timeoutMs: 200,
            cleanupGraceMs: 100,
            maxBufferBytes: 1_024,
            forwardSignals: false,
            terminate: (child, signal) => {
                signals.push(signal);
                return terminateProcessTree(child, signal);
            },
        },
    );
    try {
        await whenReady(ready, run);
        t.mock.timers.tick(200);
        assert.deepEqual(signals, ["SIGTERM"]);
        t.mock.timers.tick(99);
        assert.deepEqual(signals, ["SIGTERM"]);
        t.mock.timers.tick(1);
        assert.deepEqual(signals, ["SIGTERM", "SIGKILL"]);
        const result = await run;

        assert.equal(result.timedOut, true);
        assert.equal(result.forced, true);
        assert.equal(result.signal, "SIGKILL");
    } finally {
        t.mock.timers.tick(300);
        await run;
        fs.rmSync(destination, { recursive: true, force: true });
    }
});

test("worker termination sends graceful and hard signals through the shared terminator", async () => {
    const signals = [];
    const result = await runChildWithGracefulTermination(
        process.execPath,
        [
            "-e",
            `process.on("SIGTERM", () => {});
setInterval(() => {}, 1_000);`,
        ],
        {
            timeoutMs: 200,
            cleanupGraceMs: 100,
            maxBufferBytes: 1_024,
            forwardSignals: false,
            terminate: (child, signal) => {
                signals.push(signal);
                return signal === "SIGKILL" ? child.kill(signal) : true;
            },
        },
    );

    assert.deepEqual(signals, ["SIGTERM", "SIGKILL"]);
    assert.equal(result.forced, true);
});

test("launcher output redacts every occurrence of workspace and credential values", () => {
    const output = sanitizedOutput("key key workspace key", ["key", "workspace"]);
    assert.equal(output, "[REDACTED] [REDACTED] [REDACTED] [REDACTED]");
    assert.equal(output.includes("key"), false);
    assert.equal(output.includes("workspace"), false);
});

test("launcher main path uses the shared cleanup grace constant", () => {
    const source = fs.readFileSync(
        new URL("./run-live-evidence-campaign.mjs", import.meta.url),
        "utf8",
    );
    assert.match(source, /cleanupGraceMs: LIVE_CAMPAIGN_CLEANUP_GRACE_MS/);
    assert.doesNotMatch(source, /cleanupGraceMs: CLEANUP_GRACE_MS/);
});

test("validateTrackedBaseline accepts a prior tracked manifest across a source-lock and inventory advance", () => {
    const priorManifest = {
        schemaVersion: 1,
        canonicalCommit: "a".repeat(40),
        canonicalOpenApiSha256: "b".repeat(64),
        redactionVersion: 1,
        generatedAt: "2026-09-05T12:06:17.429Z",
        operations: [
            {
                operationKey: "GET /user",
                operationId: "getCurrentUser",
                status: "live-success",
                proofKind: "read-only",
                observedHttpClass: "2xx",
                requestShapeSha256: "c".repeat(64),
                responseShapeSha256: "d".repeat(64),
                evidenceId: "probe-abcdef12-001",
                verifiedAt: "2026-09-05T12:04:00.000Z",
            },
        ],
    };
    const priorManifestBytes = Buffer.from(JSON.stringify(priorManifest));
    const advancedLockBytes = Buffer.from(
        JSON.stringify({
            commit: "e".repeat(40),
            sourceSha256: "f".repeat(64),
        }),
    );
    const advancedOperationsBytes = Buffer.from(
        JSON.stringify({
            operations: [
                { method: "GET", path: "/user", operationId: "getCurrentUser" },
                {
                    method: "DELETE",
                    path: "/workspaces/{workspaceId}/users/{userId}",
                    operationId: "removeMember",
                },
            ],
        }),
    );
    const readGitBytes = (_commit, relativePath) => {
        if (relativePath === "spec/evidence/live-evidence-manifest.json") return priorManifestBytes;
        if (relativePath === "spec/surface/openapi-source-lock.json") return advancedLockBytes;
        if (relativePath === "spec/surface/openapi-operations.json") return advancedOperationsBytes;
        throw new Error(`unexpected git path: ${relativePath}`);
    };

    assert.doesNotThrow(() =>
        validateTrackedBaseline("1".repeat(40), priorManifestBytes, readGitBytes),
    );
    assert.throws(
        () => validateTrackedBaseline("1".repeat(40), Buffer.from("{}"), readGitBytes),
        (error) => error?.code === "live_previous_manifest_not_tracked",
    );
});

test("generate-live-evidence-manifest covers every canonical operation including deprecated documented-only endpoints", () => {
    const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
    const operations = JSON.parse(
        fs.readFileSync(path.join(root, "spec/surface/openapi-operations.json"), "utf8"),
    ).operations;
    const generatorSource = fs.readFileSync(
        path.join(root, "scripts/live/generate-live-evidence-manifest.mjs"),
        "utf8",
    );
    const missing = operations
        .map((op) => `${op.method} ${op.path}`)
        .filter((operationKey) => !generatorSource.includes(`"${operationKey}"`));
    assert.deepEqual(missing, []);
});

test("the campaign snapshot holds every module the worker imports", () => {
    const root = path.resolve(import.meta.dirname, "..", "..");
    const contract = JSON.parse(
        fs.readFileSync(path.join(root, "spec/evidence/live-evidence-currentness-contract.json"), "utf8"),
    );
    const inputs = new Set(contract.campaignInputs);
    const pending = ["scripts/live/generate-live-evidence-manifest.mjs"];
    const imported = new Set();
    while (pending.length > 0) {
        const file = pending.pop();
        if (imported.has(file)) continue;
        imported.add(file);
        const source = fs.readFileSync(path.join(root, file), "utf8");
        for (const [, specifier] of source.matchAll(/(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g)) {
            const target = path.relative(root, path.resolve(root, path.dirname(file), specifier));
            if (!target.startsWith("wrapper/dist/")) pending.push(target);
        }
    }
    assert.deepEqual([...imported].filter((file) => !inputs.has(file)), []);
});
