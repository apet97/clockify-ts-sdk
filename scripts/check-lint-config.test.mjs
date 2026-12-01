#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import tseslint from "typescript-eslint";

import { lintConfigProblems, loadLintConfigs, rationales } from "./lib/lint-config.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const preset = tseslint.configs.strictTypeChecked;

for (const [packageName, file] of [["cli", "src/failure.ts"], ["mcp", "src/client.ts"], ["wrapper", "money.ts"]]) {
    test(`${packageName} lint finds an import cycle between TypeScript sources`, () => {
        const lint = spawnSync(
            process.execPath,
            [path.join(root, "node_modules/eslint/bin/eslint.js"), "--stdin", "--stdin-filename", file, "--format", "json"],
            // The input replaces the file on disk, so the parser must not reuse a program built from the disk.
            {
                cwd: path.join(root, packageName),
                input: 'import "./index.js";\n',
                encoding: "utf8",
                env: { ...process.env, TSESTREE_SINGLE_RUN: "false" },
            },
        );
        const [{ messages }] = JSON.parse(lint.stdout);
        assert.deepEqual(messages.filter(({ ruleId }) => ruleId === "import-x/no-cycle").map(({ line }) => line), [1]);
    });
}

test("the rationale of a rule is the comment above it, also above the block that holds it", () => {
    const rule = "@typescript-eslint/no-unnecessary-condition";
    const inBlock = `    {\n        // captureStackTrace\n        files: ["errors.ts"],\n        rules: {\n            "${rule}": "off",`;
    assert.match(rationales(inBlock, rule)[0], /captureStackTrace/);
    assert.match(rationales(`// one reason\n"first/rule": "off",\n"${rule}": "off",`, rule)[0], /one reason/);
    assert.deepEqual(rationales(`// other\n"first/rule": "error",\n"${rule}": "off",`, rule), [""]);
    assert.deepEqual(rationales(`// other\nconst rules = {\n    "${rule}": "off",\n};`, rule), [""]);
    assert.deepEqual(rationales("", rule), []);
});

// Every case changes the real configs in memory, so a config that stops to look as the check expects fails here.
const { disableAllowlist } = JSON.parse(readFileSync(path.join(root, "docs/lint-config-contract.json"), "utf8"));
const problemsAfter = async (change) => {
    const configs = (await loadLintConfigs(root)).map((config) => ({ ...config, blocks: [...config.blocks] }));
    const [wrapper] = configs;
    const allowlist = structuredClone(disableAllowlist);
    change({ wrapper, allowlist });
    return lintConfigProblems(configs, allowlist, preset);
};
const off = { rules: { "@typescript-eslint/no-explicit-any": "off" } };
const condition = "@typescript-eslint/no-unnecessary-condition";
const imports = "@typescript-eslint/consistent-type-imports";
const cases = {
    "nothing changed": [() => {}],
    "a config without strictTypeChecked": [
        ({ wrapper }) => wrapper.blocks.splice(wrapper.blocks.indexOf(preset[0]), preset.length),
        "wrapper: does not spread tseslint.configs.strictTypeChecked",
    ],
    "a config with a part of strictTypeChecked": [
        ({ wrapper }) => wrapper.blocks.splice(wrapper.blocks.indexOf(preset[0]) + preset.length - 1, 1),
        "wrapper: does not spread tseslint.configs.strictTypeChecked",
    ],
    "a rule off everywhere": [
        ({ wrapper }) => wrapper.blocks.push(off),
        "wrapper: @typescript-eslint/no-explicit-any (global) is off and not in the allowlist",
    ],
    "a rule off with the number 0": [
        ({ wrapper }) => wrapper.blocks.push({ rules: { "@typescript-eslint/no-explicit-any": [0, {}] } }),
        "wrapper: @typescript-eslint/no-explicit-any (global) is off and not in the allowlist",
    ],
    "a rule off in one file": [
        ({ wrapper }) => wrapper.blocks.push({ ...off, files: ["money.ts"] }),
        "wrapper: @typescript-eslint/no-explicit-any (money.ts) is off and not in the allowlist",
    ],
    "a rule off in the tests": [({ wrapper }) => wrapper.blocks.push({ ...off, files: ["tests/**/*.ts"] })],
    "a rule off in the tests and in a source": [
        ({ wrapper }) => wrapper.blocks.push({ ...off, files: ["tests/**/*.ts", "money.ts"] }),
        "wrapper: @typescript-eslint/no-explicit-any (money.ts,tests/**/*.ts) is off and not in the allowlist",
    ],
    "a rule of the allowlist off in another scope": [
        ({ wrapper }) => wrapper.blocks.push({ files: ["money.ts"], rules: { [condition]: "off" } }),
        `wrapper: ${condition} (money.ts) is off and not in the allowlist`,
    ],
    "a rule that only warns": [
        ({ wrapper }) => wrapper.blocks.push({ rules: { "no-debugger": ["warn"] } }),
        "wrapper: no-debugger is a warning, make it an error or turn it off",
    ],
    "a rule that only warns in the tests": [
        ({ wrapper }) => wrapper.blocks.push({ files: ["tests/**/*.ts"], rules: { "no-debugger": 1 } }),
        "wrapper: no-debugger is a warning, make it an error or turn it off",
    ],
    "no enforced type imports": [
        ({ wrapper }) => {
            wrapper.blocks = wrapper.blocks.map((block) =>
                block.rules?.[imports] ? { ...block, rules: { ...block.rules, [imports]: "warn" } } : block,
            );
        },
        "wrapper: consistent-type-imports must be an error",
        `wrapper: ${imports} is a warning, make it an error or turn it off`,
    ],
    "a reason without its comment": [
        ({ wrapper }) => {
            wrapper.source = wrapper.source.replaceAll("captureStackTrace", "");
        },
        `wrapper: no comment above ${condition} mentions "captureStackTrace"`,
    ],
    "an entry that no config needs": [
        ({ allowlist }) => allowlist.push({ rule: "no-debugger", packages: ["cli"], rationale: "x" }),
        "cli: no-debugger is in the allowlist and not off",
    ],
};
for (const [name, [change, ...problems]] of Object.entries(cases)) {
    test(`lint config: ${name}`, async () => assert.deepEqual(await problemsAfter(change), problems));
}
