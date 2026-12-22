import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { isDirectInvocation, writeFileAtomic } from "./script-files.mjs";

const scratch = (t) => {
    const directory = mkdtempSync(join(tmpdir(), "script-files-"));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    return directory;
};

test("a script that is started through a link counts as started", (t) => {
    const directory = scratch(t), target = join(directory, "target.mjs"), alias = join(directory, "alias.mjs");
    writeFileSync(target, "export {};\n");
    symlinkSync(target, alias);
    assert.equal(isDirectInvocation(target, target), true);
    assert.equal(isDirectInvocation(alias, target), true);
    assert.equal(isDirectInvocation(join(directory, "missing.mjs"), target), false);
    assert.equal(isDirectInvocation(undefined, target), false);
});

test("a write makes its folder, replaces the old file and leaves nothing beside it", (t) => {
    const folder = join(scratch(t), "new"), file = join(folder, "report.json");
    for (const text of ["one", "two"]) writeFileAtomic(file, text);
    assert.equal(readFileSync(file, "utf8"), "two");
    assert.deepEqual(readdirSync(folder), ["report.json"]);
});
