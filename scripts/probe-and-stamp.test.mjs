import assert from "node:assert/strict";
import cp from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import test from "node:test";

for (const [name, body, redactStatus, stage] of [
    ["invalid JSON", "[", 0, "decode"],
    ["wrong list shape", "{}", 0, "shape"],
    ["failed redactor", "[]", 1, "redact"],
    ["empty valid list", "[]", 0, undefined],
]) {
    test("fixture capture: " + name, async t => {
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
        t.mock.method(globalThis, "fetch", async () => new Response(body));
        t.mock.method(fs, "mkdirSync", () => {});
        const write = t.mock.method(fs, "writeFileSync", () => {});
        const redact = t.mock.method(cp, "spawnSync", () => ({ status: redactStatus }));
        syncBuiltinESMExports();
        const log = t.mock.method(console, "log", () => {});
        const error = t.mock.method(console, "error", () => {});
        await import("./probe-and-stamp.mjs?case=" + encodeURIComponent(name));
        const output = log.mock.calls.map(call => call.arguments[0]).join("\n");
        if (stage) {
            assert.equal(process.exitCode, 1);
            assert.doesNotMatch(output, /live-success/);
            assert.match(error.mock.calls.map(call => call.arguments[0]).join("\n"), new RegExp(stage));
        } else {
            assert.equal(process.exitCode ?? 0, 0);
            assert.match(output, /live-success/);
        }
        const expectedWrites = stage === "decode" || stage === "shape" ? 0 : 1;
        assert.equal(write.mock.callCount(), expectedWrites);
        assert.equal(redact.mock.callCount(), expectedWrites);
    });
}
