import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { createClockifyEmulator } from "../testkit/emulator.mjs";
import { ALLOWLIST, runMockExamples } from "./run-mock-examples.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.join(root, "scripts", "run-mock-examples.mjs");

test("ALLOWLIST is non-empty and every entry points at a file that exists", async () => {
    assert.ok(ALLOWLIST.length > 0, "ALLOWLIST must not be empty");
    const { existsSync } = await import("node:fs");
    for (const entry of ALLOWLIST) {
        assert.ok(existsSync(path.join(root, entry.file)), `${entry.file} must exist`);
        const needles = [...(entry.expectedStdoutIncludes ?? []), ...(entry.expectedStderrIncludes ?? [])];
        assert.ok(needles.length > 0, `${entry.id} needs at least one mandatory assertion`);
    }
});

test("runMockExamples() passes every ALLOWLIST entry against a real mock server", async () => {
    const { ok, results } = await runMockExamples();
    assert.equal(ok, true, JSON.stringify(results.filter((r) => !r.ok), null, 2));
    assert.equal(results.length, ALLOWLIST.length);
});

test("runMockExamples() completes well within its per-child hang guard, proving no deadlock", async () => {
    const start = performance.now();
    const { ok } = await runMockExamples();
    const elapsedMs = performance.now() - start;
    assert.equal(ok, true);
    assert.ok(
        elapsedMs < 10_000,
        `runMockExamples() took ${elapsedMs.toFixed(0)}ms; a spawnSync-style deadlock would run past the ` +
            "20s per-child timeout instead of completing quickly against a local mock server",
    );
});

test("CLI invocation (node scripts/run-mock-examples.mjs) exits 0 and reports every example", () => {
    const result = spawnSync(process.execPath, [script], { cwd: root, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    for (const entry of ALLOWLIST) {
        assert.match(result.stdout, new RegExp(`ok: ${entry.id}`));
    }
    assert.match(result.stdout, new RegExp(`${ALLOWLIST.length}/${ALLOWLIST.length} mock-safe examples passed\\.`));
});

test("nightly-export.ts exports the day before in the time zone of the account", async (t) => {
    const timeZone = "America/New_York";
    const { dayIn, startOfDayIn } = await import("@apet97/clockify115-sdk/dates");
    const now = new Date();
    const hour = 3_600_000;
    const rate = { amount: 0, currency: "USD" };
    const entry = (day, description) => {
        const start = Date.parse(startOfDayIn(day, timeZone)) + 20 * hour;
        const timeInterval = { start: new Date(start).toISOString(), end: new Date(start + hour).toISOString() };
        return { description, timeInterval, hourlyRate: rate, costRate: rate };
    };
    const today = Date.parse(dayIn(now, timeZone));
    const [yesterday, before] = [1, 2].map((days) => new Date(today - days * 24 * hour).toISOString().slice(0, 10));
    const twin = createClockifyEmulator({
        now: now.toISOString(),
        timeZone,
        seed: { entries: [entry(yesterday, "evening of yesterday"), entry(before, "evening before")] },
    });
    t.after(() => twin.close());
    const { stdout, stderr } = await promisify(execFile)(
        process.execPath,
        ["--import", "tsx", "wrapper/examples/nightly-export.ts"],
        {
            cwd: root,
            env: {
                ...process.env,
                CLOCKIFY_API_KEY: "offline",
                CLOCKIFY_BASE_URL: await twin.listen(),
                CLOCKIFY_WORKSPACE_ID: twin.workspaceId,
            },
        },
    );
    const exported = stdout.trim().split("\n").map((line) => JSON.parse(line).description);
    assert.ok(exported.includes("evening of yesterday"), stdout);
    assert.ok(!exported.includes("evening before"), stdout);
    assert.match(stderr, new RegExp(`entries of ${yesterday}`));
});
