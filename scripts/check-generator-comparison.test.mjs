import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./check-generator-comparison.mjs", import.meta.url));

test("fails and names make sdk-codegen when there is no generated client", (t) => {
    const root = mkdtempSync(path.join(tmpdir(), "generator-comparison-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(path.join(root, "scripts"));
    const copy = path.join(root, "scripts", path.basename(script));
    copyFileSync(script, copy);
    const result = spawnSync(process.execPath, [copy], { encoding: "utf8" });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /no generated client at wrapper\/src\/api\/resources; run `make sdk-codegen`/);
});
