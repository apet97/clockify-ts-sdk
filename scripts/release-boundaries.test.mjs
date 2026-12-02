import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
    classifyAttestation,
    classifyRegistryIntegrity,
    commandDiagnostics,
    ReleaseBoundaryError,
    publishRelease,
    resolvePublishAuth,
    verifyAttestation,
} from "./lib/release-boundaries.mjs";
import {
    ReleaseStateError,
    initializeStateFile,
    readState,
    updateStateFile,
} from "./lib/release-state.mjs";

const FIXED_TIME = "2026-08-03T10:00:00.000Z";
const LOCAL = "sha512-local";
const REMOTE = "sha512-remote";

function metadata() {
    return {
        workflow: "release",
        runId: "123",
        runAttempt: "1",
        eventName: "push",
        refName: "clockify115-sdk-v0.15.0",
        sourceSha: "abc123",
        packageName: "@apet97/clockify115-sdk",
        version: "0.15.0",
    };
}

function result(status, stdout = "", stderr = "", overrides = {}) {
    return { status, signal: null, error: undefined, stdout, stderr, ...overrides };
}

function receiptFixture({ published = false, smoked = false } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "clockify-release-boundaries-test-"));
    const filePath = path.join(root, "receipt.json");
    initializeStateFile(filePath, metadata(), { clock: () => FIXED_TIME });
    updateStateFile(filePath, "set-artifact", { path: "/tmp/package.tgz", integrity: LOCAL }, { clock: () => FIXED_TIME });
    if (published) {
        updateStateFile(
            filePath,
            "publish",
            { mode: "published_now", remoteIntegrity: LOCAL },
            { clock: () => FIXED_TIME },
        );
    }
    if (smoked) updateStateFile(filePath, "registry-smoke", { status: "passed" }, { clock: () => FIXED_TIME });
    return { root, filePath };
}

function queuedRunner(outcomes, calls) {
    return (args) => {
        calls.push(args);
        const outcome = outcomes.shift();
        assert.ok(outcome, `unexpected command ${JSON.stringify(args)}`);
        return outcome;
    };
}

function cleanup(fixture) {
    fs.rmSync(fixture.root, { recursive: true, force: true });
}

test("registry integrity classification distinguishes match, empty, 404, network, and mismatch", () => {
    assert.equal(classifyRegistryIntegrity(result(0, LOCAL)).kind, "present");
    assert.equal(classifyRegistryIntegrity(result(0, "\n")).kind, "empty");
    assert.equal(classifyRegistryIntegrity(result(1, "", "npm ERR! code E404")).kind, "not_found");
    assert.equal(classifyRegistryIntegrity(result(1, "", "ECONNRESET")).kind, "query_error");
    assert.equal(classifyRegistryIntegrity(result(0, REMOTE)).kind, "present");
    assert.equal(classifyRegistryIntegrity(result(0, "not-integrity")).kind, "malformed");
});

test("an existing matching package records exact remote integrity without publishing", () => {
    const fixture = receiptFixture();
    const calls = [];
    try {
        const state = publishRelease(
            {
                filePath: fixture.filePath,
                packageName: metadata().packageName,
                version: metadata().version,
                tarball: "/tmp/package.tgz",
                localIntegrity: LOCAL,
            },
            { run: queuedRunner([result(0, LOCAL)], calls), clock: () => FIXED_TIME },
        );
        assert.equal(state.publication.mode, "already_present_matching");
        assert.equal(state.publication.remoteIntegrity, LOCAL);
        assert.equal(calls.length, 1);
    } finally {
        cleanup(fixture);
    }
});

test("empty successful registry output fails closed without synthesizing local integrity", () => {
    const fixture = receiptFixture();
    try {
        assert.throws(
            () => publishRelease(
                {
                    filePath: fixture.filePath,
                    packageName: metadata().packageName,
                    version: metadata().version,
                    tarball: "/tmp/package.tgz",
                    localIntegrity: LOCAL,
                },
                { run: queuedRunner([result(0, "")], []), clock: () => FIXED_TIME },
            ),
            (error) => error instanceof ReleaseBoundaryError && error.code === "registry_integrity_invalid",
        );
        const state = readState(fixture.filePath);
        assert.equal(state.publication.mode, "failed");
        assert.equal(state.publication.remoteIntegrity, "");
    } finally {
        cleanup(fixture);
    }
});

test("diagnostics keep the end of npm's output, where the registry error is", () => {
    const notices = Array.from({ length: 200 }, (_, index) => `npm notice 1.2kB dist/file-${index}.js`).join("\n");
    const { stderr } = commandDiagnostics({ status: 1, stderr: `${notices}\nnpm error code E403\nnpm error token=abc123` });
    assert.equal(stderr.length, 2_000);
    assert.match(stderr, /npm error code E403 npm error token=\[redacted\]$/);
});

test("a registry network error fails closed before publication", () => {
    const fixture = receiptFixture();
    try {
        assert.throws(
            () => publishRelease(
                {
                    filePath: fixture.filePath,
                    packageName: metadata().packageName,
                    version: metadata().version,
                    tarball: "/tmp/package.tgz",
                    localIntegrity: LOCAL,
                },
                { run: queuedRunner([result(1, "", "ECONNRESET")], []), clock: () => FIXED_TIME },
            ),
            (error) => error instanceof ReleaseBoundaryError && error.code === "registry_query_failed",
        );
        assert.equal(readState(fixture.filePath).publication.mode, "failed");
    } finally {
        cleanup(fixture);
    }
});

test("publish success is recorded before delayed registry propagation and then verified", () => {
    const fixture = receiptFixture();
    const calls = [];
    const sleeps = [];
    try {
        const state = publishRelease(
            {
                filePath: fixture.filePath,
                packageName: metadata().packageName,
                version: metadata().version,
                tarball: "/tmp/package.tgz",
                localIntegrity: LOCAL,
            },
            {
                run: queuedRunner(
                    [
                        result(1, "", "E404 Not Found"),
                        result(0, "published"),
                        result(1, "", "E404 Not Found"),
                        result(0, LOCAL),
                    ],
                    calls,
                ),
                sleep: (milliseconds) => sleeps.push(milliseconds),
                clock: () => FIXED_TIME,
            },
        );
        assert.equal(state.publication.mode, "published_now");
        assert.equal(state.publication.remoteIntegrity, LOCAL);
        assert.equal(calls[1][0], "publish");
        assert.deepEqual(sleeps, [2_000]);
    } finally {
        cleanup(fixture);
    }
});

test("a version that appears on the registry after several minutes counts as published", () => {
    const fixture = receiptFixture();
    const calls = [];
    const sleeps = [];
    const pendingPolls = Array.from({ length: 25 }, () => result(1, "", "E404 Not Found"));
    try {
        const state = publishRelease(
            {
                filePath: fixture.filePath,
                packageName: metadata().packageName,
                version: metadata().version,
                tarball: "/tmp/package.tgz",
                localIntegrity: LOCAL,
            },
            {
                run: queuedRunner([result(1, "", "E404 Not Found"), result(0, "published"), ...pendingPolls, result(0, LOCAL)], calls),
                sleep: (milliseconds) => sleeps.push(milliseconds),
                clock: () => FIXED_TIME,
            },
        );
        assert.equal(state.publication.mode, "published_now");
        assert.equal(state.publication.remoteIntegrity, LOCAL);
        assert.equal(calls.filter((args) => args[0] === "publish").length, 1);
        const waitedMs = sleeps.reduce((total, milliseconds) => total + milliseconds, 0);
        assert.ok(waitedMs >= 5 * 60_000, `expected more than five minutes of polling, waited ${waitedMs}ms`);
        assert.ok(Math.max(...sleeps) <= 15_000, `expected each wait capped at 15s, got ${Math.max(...sleeps)}ms`);
    } finally {
        cleanup(fixture);
    }
});

test("the default propagation backoff actually waits between attempts", () => {
    const fixture = receiptFixture();
    try {
        const startedAt = process.hrtime.bigint();
        publishRelease(
            {
                filePath: fixture.filePath,
                packageName: metadata().packageName,
                version: metadata().version,
                tarball: "/tmp/package.tgz",
                localIntegrity: LOCAL,
            },
            {
                run: queuedRunner([
                    result(1, "", "E404 Not Found"),
                    result(0, "published"),
                    result(1, "", "E404 Not Found"),
                    result(0, LOCAL),
                ], []),
                clock: () => FIXED_TIME,
                maxAttempts: 2,
                delayMs: 40,
            },
        );
        const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
        assert.ok(elapsedMs >= 35, `expected the backoff to block, waited ${elapsedMs}ms`);
    } finally {
        cleanup(fixture);
    }
});

test("publish success plus propagation timeout preserves pending publication evidence", () => {
    const fixture = receiptFixture();
    const calls = [];
    try {
        assert.throws(
            () => publishRelease(
                {
                    filePath: fixture.filePath,
                    packageName: metadata().packageName,
                    version: metadata().version,
                    tarball: "/tmp/package.tgz",
                    localIntegrity: LOCAL,
                },
                {
                    run: queuedRunner(
                        [
                            result(1, "", "E404 Not Found"),
                            result(0, "published"),
                            result(1, "", "E404 Not Found"),
                            result(1, "", "E404 Not Found"),
                            result(1, "", "E404 Not Found"),
                        ],
                        calls,
                    ),
                    maxAttempts: 3,
                    sleep: () => {},
                    clock: () => FIXED_TIME,
                },
            ),
            (error) => error instanceof ReleaseBoundaryError && error.code === "registry_propagation_timeout",
        );
        const state = readState(fixture.filePath);
        assert.equal(state.publication.mode, "published_pending_registry");
        assert.equal(state.finalStatus, "failed");
        assert.equal(calls.filter((args) => args[0] === "publish").length, 1);
    } finally {
        cleanup(fixture);
    }
});

test("a post-publish poll that returns a DIFFERENT integrity is terminal, not published_now (REL-3 pin)", () => {
    const fixture = receiptFixture();
    try {
        assert.throws(
            () => publishRelease(
                {
                    filePath: fixture.filePath,
                    packageName: metadata().packageName,
                    version: metadata().version,
                    tarball: "/tmp/package.tgz",
                    localIntegrity: LOCAL,
                },
                {
                    run: queuedRunner(
                        [
                            result(1, "", "E404 Not Found"),
                            result(0, "published"),
                            result(0, REMOTE),
                        ],
                        [],
                    ),
                    sleep: () => {},
                    clock: () => FIXED_TIME,
                },
            ),
            (error) => error instanceof ReleaseStateError && error.code === "integrity_mismatch",
        );
        const state = readState(fixture.filePath);
        assert.equal(state.publication.mode, "mismatch");
        assert.equal(state.publication.remoteIntegrity, REMOTE);
        assert.equal(state.finalStatus, "integrity_mismatch");
    } finally {
        cleanup(fixture);
    }
});

test("remote integrity mismatch is recorded as a terminal mismatch", () => {
    const fixture = receiptFixture();
    try {
        assert.throws(
            () => publishRelease(
                {
                    filePath: fixture.filePath,
                    packageName: metadata().packageName,
                    version: metadata().version,
                    tarball: "/tmp/package.tgz",
                    localIntegrity: LOCAL,
                },
                { run: queuedRunner([result(0, REMOTE)], []), clock: () => FIXED_TIME },
            ),
            (error) => error instanceof ReleaseStateError && error.code === "integrity_mismatch",
        );
        const state = readState(fixture.filePath);
        assert.equal(state.publication.mode, "mismatch");
        assert.equal(state.publication.remoteIntegrity, REMOTE);
        assert.equal(state.finalStatus, "integrity_mismatch");
    } finally {
        cleanup(fixture);
    }
});

test("attestation classification distinguishes present, absent, and malformed responses", () => {
    assert.equal(classifyAttestation(result(0, "null")).kind, "absent");
    assert.equal(classifyAttestation(result(0, "{}")).kind, "absent");
    assert.equal(classifyAttestation(result(0, "[]")).kind, "absent");
    assert.equal(classifyAttestation(result(0, '{"provenance":true}')).kind, "present");
    assert.equal(classifyAttestation(result(0, "not-json")).kind, "malformed");
    assert.equal(classifyAttestation(result(1, "", "EAI_AGAIN")).kind, "query_error");
});

test("missing attestation after smoke fails and persists a failed receipt", () => {
    const fixture = receiptFixture({ published: true, smoked: true });
    try {
        assert.throws(
            () => verifyAttestation(
                { filePath: fixture.filePath, packageName: metadata().packageName, version: metadata().version },
                { run: () => result(0, "null"), clock: () => FIXED_TIME },
            ),
            (error) => error instanceof ReleaseStateError && error.code === "attestation_missing",
        );
        const state = readState(fixture.filePath);
        assert.equal(state.verification.attestation, "absent");
        assert.equal(state.finalStatus, "failed");
    } finally {
        cleanup(fixture);
    }
});

test("corrupt attestation output fails without claiming absence", () => {
    const fixture = receiptFixture({ published: true });
    try {
        assert.throws(
            () => verifyAttestation(
                { filePath: fixture.filePath, packageName: metadata().packageName, version: metadata().version },
                { run: () => result(0, "not-json"), clock: () => FIXED_TIME },
            ),
            (error) => error instanceof ReleaseBoundaryError && error.code === "attestation_malformed",
        );
        const state = readState(fixture.filePath);
        assert.equal(state.verification.attestation, "not_checked");
        assert.equal(state.finalStatus, "failed");
    } finally {
        cleanup(fixture);
    }
});

const OIDC_ENV = {
    ACTIONS_ID_TOKEN_REQUEST_URL: "https://token.actions.example/id",
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-token",
};

test("a non-empty NODE_AUTH_TOKEN keeps the classic token publish path", () => {
    assert.deepEqual(resolvePublishAuth({ env: { NODE_AUTH_TOKEN: "npm_x" }, npmVersion: "10.9.2" }), {
        mode: "token",
    });
});

test("an empty NODE_AUTH_TOKEN with an OIDC id-token and npm >= 11.5.1 is trusted publishing", () => {
    for (const npmVersion of ["11.5.1", "11.20.0\n", "12.0.0"]) {
        assert.deepEqual(resolvePublishAuth({ env: { NODE_AUTH_TOKEN: "", ...OIDC_ENV }, npmVersion }), {
            mode: "oidc",
        });
    }
    assert.equal(resolvePublishAuth({ env: { ...OIDC_ENV }, npmVersion: "11.5.1" }).mode, "oidc");
});

test("tokenless publish without an OIDC id-token fails closed before any registry write", () => {
    assert.throws(
        () => resolvePublishAuth({ env: { NODE_AUTH_TOKEN: "  " }, npmVersion: "11.20.0" }),
        (error) => error instanceof ReleaseBoundaryError && error.code === "publish_auth_unavailable",
    );
});

test("tokenless publish on an npm without trusted publishing fails closed", () => {
    for (const npmVersion of ["10.9.2", "11.5.0", "", undefined, "not-a-version"]) {
        assert.throws(
            () => resolvePublishAuth({ env: { NODE_AUTH_TOKEN: "", ...OIDC_ENV }, npmVersion }),
            (error) => error instanceof ReleaseBoundaryError && error.code === "publish_auth_npm_too_old",
        );
    }
});
