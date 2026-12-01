import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const checker = path.join(root, "scripts", "check-error-registry.mjs");
const contractPath = path.join(root, "docs", "error-registry-contract.json");

function runChecker() {
    return spawnSync(process.execPath, [checker], { cwd: root, encoding: "utf8" });
}

function withMutatedContract(mutate, fn) {
    const original = readFileSync(contractPath, "utf8");
    try {
        const contract = JSON.parse(original);
        mutate(contract);
        writeFileSync(contractPath, JSON.stringify(contract, null, 2) + "\n");
        return fn();
    } finally {
        writeFileSync(contractPath, original);
    }
}

test("the real repo passes with all 16 reachable codes carrying a per-code test reference", () => {
    const result = runChecker();
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /16 with per-code test references/);
});

test("removing a reachable code's testReferences entry reds naming that code", () => {
    const result = withMutatedContract(
        (contract) => {
            delete contract.testReferences.conflict;
        },
        () => runChecker(),
    );
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /reachable code "conflict" has no contract\.testReferences entry/);
});

test("pointing a reference at a file that does not ground the code reds -- a title mention is not enough", () => {
    const result = withMutatedContract(
        (contract) => {
            contract.testReferences.conflict = [
                { file: "mcp/tests/setup-required.test.ts", codeLiteral: "conflict" },
            ];
        },
        () => runChecker(),
    );
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(
        result.stderr,
        /contract\.testReferences\.conflict: "mcp\/tests\/setup-required\.test\.ts" does not contain a grounding assertion/,
    );
});

test("a codeLiteral that does not match its own key reds", () => {
    const result = withMutatedContract(
        (contract) => {
            contract.testReferences.conflict[0].codeLiteral = "not_found";
        },
        () => runChecker(),
    );
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /codeLiteral must equal "conflict"/);
});

test("pointing a reference at a nonexistent file reds", () => {
    const result = withMutatedContract(
        (contract) => {
            contract.testReferences.conflict[0].file = "mcp/tests/does-not-exist.test.ts";
        },
        () => runChecker(),
    );
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /file "mcp\/tests\/does-not-exist\.test\.ts" does not exist/);
});
