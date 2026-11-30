import assert from "node:assert/strict";
import cp from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import test from "node:test";

/** Run one probe against a canned response and report everything it did. */
async function probe(t, name, body, { status = 200, redactStatus = 0 } = {}) {
    const args = process.argv;
    const env = process.env;
    const exitCode = process.exitCode;
    t.after(() => {
        process.argv = args;
        process.env = env;
        process.exitCode = exitCode;
        t.mock.restoreAll();
        syncBuiltinESMExports();
    });
    process.env = { ...env, CLOCKIFY_API_KEY: crypto.randomUUID(), CLOCKIFY_WORKSPACE_ID: crypto.randomUUID() };
    process.argv = [...args.slice(0, 2), "projects.list"];
    t.mock.method(globalThis, "fetch", async () => new Response(body, { status }));
    t.mock.method(fs, "mkdirSync", () => {});
    const write = t.mock.method(fs, "writeFileSync", () => {});
    const redact = t.mock.method(cp, "spawnSync", () => ({ status: redactStatus }));
    syncBuiltinESMExports();
    const log = t.mock.method(console, "log", () => {});
    const error = t.mock.method(console, "error", () => {});
    await import("./probe-and-stamp.mjs?case=" + encodeURIComponent(name));
    const text = mock => mock.mock.calls.map(call => call.arguments[0]).join("\n");
    const output = text(log);
    const printed = output.slice(output.indexOf("["));
    return {
        output,
        errors: text(error),
        rows: output.includes("Append these rows") ? JSON.parse(printed) : [],
        exitCode: process.exitCode ?? 0,
        writes: write.mock.callCount(),
        redactions: redact.mock.callCount(),
    };
}

for (const [name, body, redactStatus, stage, captures] of [
    ["invalid JSON", "[", 0, "decode", 0],
    ["wrong list shape", "{}", 0, "shape", 0],
    ["failed redactor", "[]", 1, "redact", 1],
    ["empty valid list", "[]", 0, undefined, 1],
]) {
    test("fixture capture: " + name, async t => {
        const result = await probe(t, name, body, { redactStatus });
        assert.equal(result.writes, captures);
        assert.equal(result.redactions, captures);
        if (stage) {
            assert.equal(result.exitCode, 1);
            assert.doesNotMatch(result.output, /live-success/);
            assert.match(result.errors, new RegExp(stage));
            assert.deepEqual(result.rows, []);
        } else {
            assert.equal(result.exitCode, 0);
            assert.equal(result.rows.length, 1);
            assert.equal(result.rows[0].bucket, "live-success");
            assert.equal(result.rows[0].fixture, "spec/evidence/fixtures/projects.list.json");
        }
    });
}

for (const [status, bucket] of [
    [401, "permission-gated"],
    [403, "permission-gated"],
    [404, "unsupported"],
    [405, "unsupported"],
    [429, "workspace-state-limited"],
    [500, "workspace-state-limited"],
    // Not the expected success status, so not evidence for the fixture either.
    [204, "workspace-state-limited"],
    [206, "workspace-state-limited"],
]) {
    // An array body would match the success shape, and HTML would not decode.
    for (const body of status === 204 ? [null] : ["[]", '{"message":"refused"}', "<html></html>"]) {
        const name = `HTTP ${status} with ${body}`;
        test("fixture kept: " + name, async t => {
            const result = await probe(t, name, body, { status });
            assert.equal(result.writes, 0);
            assert.equal(result.redactions, 0);
            assert.equal(result.exitCode, 0);
            assert.equal(result.errors, "");
            assert.equal(result.rows.length, 1);
            assert.equal(result.rows[0].status, status);
            assert.equal(result.rows[0].bucket, bucket);
            assert.equal("fixture" in result.rows[0], false);
        });
    }
}
