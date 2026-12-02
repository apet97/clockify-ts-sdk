import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { checkErrorRegistry } from "./check-error-registry.mjs";

const readReal = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

function check(changeCodes = () => {}, changeText = (_file, text) => text) {
    const { codes } = JSON.parse(readReal("spec/surface/error-codes.json"));
    changeCodes(codes);
    return checkErrorRegistry(codes, (file) => changeText(file, readReal(file)));
}
const find = (codes, name) => codes.find(({ code }) => code === name);

test("the real registry passes", () => {
    assert.deepEqual(check(), []);
});

for (const [name, change, expected] of [
    ["a code is removed", (codes) => codes.splice(0, 1), "the registry must have invalid_request once"],
    ["a code is repeated", (codes) => codes.push(codes[0]), "the registry must have invalid_request once"],
    ["a code is added", (codes) => codes.push({ ...codes[0], code: "new_code" }), "the registry has the unknown code new_code"],
    ["a field is missing", (codes) => delete codes[0].recovery, "invalid_request: recovery is missing or invalid"],
    ["a code has no surface", (codes) => { codes[0].surfaces = []; }, "invalid_request: surfaces is missing or invalid"],
    ["a reachable code becomes unreachable", (codes) => { find(codes, "conflict").reachable = false; }, "conflict: a reachable code needs a test and an unreachable one has none"],
    ["an unreachable code becomes reachable", (codes) => { find(codes, "dead_route").reachable = true; }, "dead_route: a reachable code needs a test and an unreachable one has none"],
]) {
    test(`fails when ${name}`, () => assert.deepEqual(check(change), [expected]));
}

test("fails when the test of a code only mentions it", () => {
    const failures = check(undefined, (file, text) => (file === "mcp/tests/tasks-tool.test.ts" ? 'test("returns conflict", () => {}); // "conflict"' : text));
    assert.deepEqual(failures, ["conflict: mcp/tests/tasks-tool.test.ts does not assert it"]);
});

test("fails when no classifier returns a code without an HTTP status", () => {
    const failures = check(undefined, (file, text) => (file === "mcp/src/result.ts" ? text.replace('code = "setup_required"', "") : text));
    assert.deepEqual(failures, ["setup_required: no classifier returns it"]);
});

test("fails when the SDK has no copy of a code", () => {
    const failures = check(undefined, (file, text) => (file === "wrapper/error-codes.ts" ? text.replace('"code": "conflict"', "") : text));
    assert.deepEqual(failures, ["conflict: wrapper/error-codes.ts has no copy (run make error-docs)"]);
});
